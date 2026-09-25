'use strict';

/**
 * @fileoverview Keeps the secret values the AUT profile names out of everything Agent 05 reads, sends, discovers and
 * writes. The approved test cases may still carry a value typed before upstream redaction existed; the application may
 * show the signed-in account; a model may echo a value back. Each path is closed here, by placeholder — a value is
 * never logged or reported, only the name of the secret it belongs to.
 */

import {
  KnownSecret, profileSecrets, redactValue, secretsIn,
} from '../../../core/aut/knownSecrets';
import { ResolvedAutProfile } from '../../../core/aut/AutProfile';
import { MissingItem } from '../../../core/readiness/readinessTypes';
import { ChatMessage } from '../types';
import { PageElement, PageMap } from '../discovery/pageMap';
import { FeatureGenerationResult } from '../sub-agents/shared/featureContext';

/**
 * The secrets of a project, each with the placeholder that replaces it ({{validEmail}}, {{APP_PROFILE_PASSWORD}}).
 * @param {ResolvedAutProfile} profile
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {KnownSecret[]}
 */
export function agentSecrets(profile: ResolvedAutProfile, env: NodeJS.ProcessEnv = process.env): KnownSecret[] {
  return profileSecrets(profile, env);
}

/**
 * The environment variable each secret placeholder name is bound to: a declared credential under its own name
 * (validEmail → its variable), every other listed secret under its variable name. A placeholder a redaction wrote into
 * a step is therefore always a runtime binding, never an unresolved gap or a fixture value.
 * @param {ResolvedAutProfile} profile
 * @returns {Record<string, string>}
 */
export function secretBindingsOf(profile: ResolvedAutProfile): Record<string, string> {
  const bindings: Record<string, string> = { ...(profile.auth.credentialEnvVars || {}) };
  const bound = new Set(Object.values(bindings));
  (profile.secretsEnvVars || []).filter((name) => !bound.has(name)).forEach((name) => { bindings[name] = name; });
  return bindings;
}

/**
 * Replaces secret values in the messages sent to the model, so neither the model nor the prompt trace receives one.
 * @param {ChatMessage[]} messages
 * @param {KnownSecret[]} secrets
 * @returns {ChatMessage[]}
 */
export function redactMessages(messages: ChatMessage[], secrets: KnownSecret[]): ChatMessage[] {
  return messages.map((message) => ({ ...message, content: redactValue(message.content, secrets).value }));
}

const holdsSecret = (value: unknown, secrets: KnownSecret[]): boolean => secretsIn(JSON.stringify(value ?? ''), secrets).length > 0;

/** An element whose locator or name carries a secret value; an `env` locator holds only a variable name. */
function leaksSecret(element: PageElement, secrets: KnownSecret[]): boolean {
  return element.strategy !== 'env' && holdsSecret(element, secrets);
}

/** What sanitizing a page map removed. */
export interface PageMapSanitizing {
  /** Elements dropped because their locator or name held a secret. */
  droppedElements: number;
  /** Test cases whose discovery trace typed a secret as a literal, with the gap to report for each. */
  leakingTraces: Map<string, MissingItem>;
}

/**
 * Removes secret values from a page map in place, before it is saved or rendered: elements whose locator holds one are
 * dropped (the signed-in account is addressed by its variable instead), and a trace that typed one as a literal is
 * dropped with a DATA gap, because the flows and specs built from it would repeat the value.
 * @param {PageMap} map
 * @param {KnownSecret[]} secrets
 * @returns {PageMapSanitizing}
 */
export function sanitizePageMap(map: PageMap, secrets: KnownSecret[]): PageMapSanitizing {
  const leakingTraces = new Map<string, MissingItem>();
  if (secrets.length === 0) return { droppedElements: 0, leakingTraces };
  let droppedElements = 0;
  map.states = map.states.map((state) => {
    const elements = state.elements.filter((element) => !leaksSecret(element, secrets));
    droppedElements += state.elements.length - elements.length;
    return { ...state, elements };
  });
  map.traces = (map.traces || []).filter((trace) => {
    const action = trace.runs.flatMap((run) => run.actions).find((candidate) => holdsSecret(candidate.value?.literal, secrets));
    if (!action) return true;
    const placeholders = secretsIn(String(action.value?.literal), secrets).join(', ');
    leakingTraces.set(trace.tcKey, {
      kind: 'DATA',
      detail: `Step ${action.stepIndex} gives the value of ${placeholders} as literal text; bind it to its environment variable instead.`,
      stepIndex: action.stepIndex,
    });
    return false;
  });
  return { droppedElements, leakingTraces };
}

/** A rendered file that was not written, and the secrets it would have contained. */
export interface WithheldFile {
  path: string;
  placeholders: string[];
}

/**
 * The last screen before anything reaches disk. A feature whose rendered files would contain a secret value writes
 * none of them — its spec and page object depend on each other — and its generated test cases become BLOCKED, so the
 * value never lands in a file that is committed.
 * @param {FeatureGenerationResult[]} results - Changed in place
 * @param {KnownSecret[]} secrets
 * @returns {WithheldFile[]}
 */
export function withholdLeakingResults(results: FeatureGenerationResult[], secrets: KnownSecret[]): WithheldFile[] {
  const withheld: WithheldFile[] = [];
  for (const result of results) {
    const leaking = result.files
      .map((file) => ({ path: file.path, placeholders: secretsIn(file.content, secrets) }))
      .filter((file) => file.placeholders.length > 0);
    if (leaking.length === 0) continue;
    withheld.push(...leaking);
    const placeholders = [...new Set(leaking.flatMap((file) => file.placeholders))].join(', ');
    const reason = `The generated code would contain the value of ${placeholders}, so no file of this feature was written. `
      + 'Bind the value to its environment variable in the test case.';
    result.files = [];
    result.fileByTcKey = new Map();
    result.outcomes = result.outcomes.map((outcome) => (outcome.status === 'GENERATED'
      ? { tcKey: outcome.tcKey, status: 'BLOCKED', errors: [reason], attempts: outcome.attempts }
      : outcome));
  }
  return withheld;
}
