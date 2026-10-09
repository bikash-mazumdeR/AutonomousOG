'use strict';

/**
 * @fileoverview Scaffolds an AUT profile for a project that has none, from what the environment and the requirement
 * document already say: the base URL and credential variables named after the project slug, the entry path and
 * storage keys the requirement mentions. Everything it cannot infer is returned as an open question for the person at
 * the Agent 01 gate, and the written file says it was generated, so nobody takes it for a reviewed profile.
 *
 * Application-agnostic: it reads variable names and wording patterns, never a product.
 */

import * as fs from 'fs';
import * as path from 'path';
import { AutProfile, validateAutProfile } from './AutProfile';
import { projectPaths, toProjectSlug } from './projectPaths';
import { DEFAULT_BASE_URL_ENV } from './autBaseUrl';

/** Marker field of a scaffolded profile; allowed by the preflight's unknown-field check. */
export const GENERATED_BY_FIELD = '_generatedBy';

/** What a scaffold could not infer; each becomes a clarification at the Agent 01 gate. */
export interface ProfileQuestion {
  /** The profile field the answer fills, e.g. "baseUrlEnv". */
  field: string;
  question: string;
  detail: string;
}

/** A scaffolded profile and what remains open. */
export interface ProfileScaffold {
  profile: AutProfile & { [GENERATED_BY_FIELD]: string };
  questions: ProfileQuestion[];
  /** Variables the scaffold expects in the environment, with whether each is set. */
  envVars: Array<{ name: string; set: boolean }>;
}

/** Inputs of a scaffold. */
export interface ScaffoldInput {
  projectId: string;
  requirementText?: string;
  env?: NodeJS.ProcessEnv;
  /** Today, for the generated-by stamp (injectable for tests). */
  now?: Date;
}

const SIGN_IN_WORDING = /\b(?:sign[- ]?in|log[- ]?in|password|credentials?)\b/i;
const ENTRY_PATH = /(?:^|[\s`"'(])(\/(?:login|sign-?in|auth)(?:\/[A-Za-z0-9._~-]+)*)\b/i;
const ANY_PATH = /(?:^|[\s`"'(])(\/[A-Za-z][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9._~-]+)*)(?=[\s`"'),.;:]|$)/g;
/** A sentence that names a storage area, and the quoted snake_case keys in it ("stored in local storage under `access_token`"). */
const STORAGE_AREA = /\b(?:local|session) ?storage\b/i;
const QUOTED_KEY = /[`'"]([a-z][a-z0-9_]*)[`'"]/g;
const SENTENCE_BREAK = /(?<=\.)\s+|\r?\n/;
const CREDENTIAL_SUFFIXES: ReadonlyArray<[string, string]> = [['EMAIL', 'validEmail'], ['USERNAME', 'validUsername'], ['LOGIN', 'validUsername']];
const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_ENTRY_PATH = '/';

/** The project's own variable prefix: "my-shop" → "MY_SHOP". */
export function envPrefixFor(projectId: string): string {
  return toProjectSlug(projectId).toUpperCase().replace(/-/g, '_');
}

function isSet(env: NodeJS.ProcessEnv, name: string): boolean {
  return Boolean(env[name] && String(env[name]).trim());
}

/** The base URL variable: the project's own when set, else AUT_BASE_URL when set, else the project's own (unset). */
function inferBaseUrlEnv(prefix: string, env: NodeJS.ProcessEnv): { name: string; set: boolean } {
  const own = `${prefix}_BASE_URL`;
  if (isSet(env, own)) return { name: own, set: true };
  if (isSet(env, DEFAULT_BASE_URL_ENV)) return { name: DEFAULT_BASE_URL_ENV, set: true };
  return { name: own, set: false };
}

/** Credential variables set in the environment under the project's prefix, as placeholder bindings. */
function inferCredentials(prefix: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const bindings: Record<string, string> = {};
  const login = CREDENTIAL_SUFFIXES.find(([suffix]) => isSet(env, `${prefix}_${suffix}`));
  if (login) bindings[login[1]] = `${prefix}_${login[0]}`;
  if (isSet(env, `${prefix}_PASSWORD`)) bindings.validPassword = `${prefix}_PASSWORD`;
  return bindings;
}

/** The first sign-in path the requirement names, else its most frequent path, else "/". */
export function inferEntryPath(text: string): string {
  const signIn = text.match(ENTRY_PATH);
  if (signIn) return signIn[1];
  const counts = new Map<string, number>();
  for (const match of text.matchAll(ANY_PATH)) {
    const candidate = match[1].replace(/[/*]+$/, '') || '/';
    if (candidate.includes('*') || candidate === '/') continue;
    counts.set(candidate, (counts.get(candidate) || 0) + 1);
  }
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return best ? best[0] : DEFAULT_ENTRY_PATH;
}

/** Quoted snake_case keys the requirement mentions near "local storage" / "session storage". */
export function inferStorageKeys(text: string): string[] {
  const keys = new Set<string>();
  for (const sentence of text.split(SENTENCE_BREAK).filter((s) => STORAGE_AREA.test(s))) {
    for (const match of sentence.matchAll(QUOTED_KEY)) keys.add(match[1]);
  }
  return [...keys].sort();
}

/**
 * Infers a profile from the environment and the requirement. Never writes anything.
 * @param {ScaffoldInput} input
 * @returns {ProfileScaffold}
 */
export function inferProfile(input: ScaffoldInput): ProfileScaffold {
  const env = input.env || process.env;
  const text = String(input.requirementText || '');
  const slug = toProjectSlug(input.projectId);
  const prefix = envPrefixFor(input.projectId);
  const baseUrl = inferBaseUrlEnv(prefix, env);
  const credentials = inferCredentials(prefix, env);
  const needsSignIn = SIGN_IN_WORDING.test(text);
  const strategy: AutProfile['auth']['strategy'] = needsSignIn ? 'form' : 'none';
  const secrets = Object.values(credentials);
  const questions: ProfileQuestion[] = [];
  if (!baseUrl.set) {
    questions.push({
      field: 'baseUrlEnv',
      question: `Which environment variable holds the base URL (origin only) of ${input.projectId}? The scaffold expects ${baseUrl.name}.`,
      detail: `Neither ${baseUrl.name} nor ${DEFAULT_BASE_URL_ENV} is set.`,
    });
  }
  if (needsSignIn && !credentials.validPassword) {
    questions.push({
      field: 'auth.credentialEnvVars',
      question: `The requirement describes a sign-in. Which environment variables hold the test account's login id and password? The scaffold expects ${prefix}_EMAIL (or ${prefix}_USERNAME) and ${prefix}_PASSWORD.`,
      detail: `No ${prefix}_PASSWORD is set.`,
    });
  }
  const hostname = baseUrl.set ? hostnameOf(String(env[baseUrl.name])) : null;
  const profile = {
    projectId: input.projectId,
    displayName: input.projectId,
    baseUrlEnv: baseUrl.name,
    browsers: ['chromium'] as AutProfile['browsers'],
    discovery: {
      entryPaths: [inferEntryPath(text)], maxDepth: DEFAULT_MAX_DEPTH, executeTestSteps: true, survey: { enabled: true },
    },
    auth: { strategy, ...(Object.keys(credentials).length > 0 ? { credentialEnvVars: credentials } : {}) },
    ...(inferStorageKeys(text).length > 0 ? { storageKeys: inferStorageKeys(text) } : {}),
    secretsEnvVars: secrets,
    couplingGuardTokens: [...new Set([slug, ...(hostname ? [hostname] : [])])],
    [GENERATED_BY_FIELD]: `preflight ${(input.now || new Date()).toISOString().slice(0, 10)} — review before relying on it`,
  };
  const envVars = [baseUrl, ...secrets.map((name) => ({ name, set: isSet(env, name) }))];
  return { profile, questions, envVars };
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url.trim()).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Infers a profile and writes it as the project's aut-profile.json, unless one exists already.
 * @param {ScaffoldInput & { profileFile?: string }} input - `profileFile` overrides the destination (tests)
 * @returns {ProfileScaffold & { file: string, written: boolean }}
 */
export function scaffoldProfile(input: ScaffoldInput & { profileFile?: string }): ProfileScaffold & { file: string; written: boolean } {
  const file = input.profileFile || projectPaths(input.projectId).profileFile;
  const scaffold = inferProfile(input);
  if (fs.existsSync(file)) return { ...scaffold, file, written: false };
  const errors = validateAutProfile(scaffold.profile);
  if (errors.length > 0) throw new Error(`The scaffolded profile for ${input.projectId} is not valid: ${errors.join('; ')}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(scaffold.profile, null, 2)}\n`, 'utf-8');
  return { ...scaffold, file, written: true };
}
