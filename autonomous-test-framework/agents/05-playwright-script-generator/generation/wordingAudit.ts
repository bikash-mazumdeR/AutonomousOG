'use strict';

/**
 * @fileoverview Audits the wording of test cases that could not be implemented in this run. A test case that stops at
 * a missing data value or an unreachable state never reaches body generation, so the gaps in its expected results
 * would only surface one run later — after the first gap was fixed. The audit asks the model for those gaps now.
 * It is fail-open by design: a finding is kept only when it quotes an expected-result line of the step exactly and
 * that line has nothing a test could assert as written. Anything else — an unparsable reply, an invented line, a line
 * with an assertable part, a failed call — is dropped, never raised as a question.
 */

import pLimit from 'p-limit';
import { MAX_TCS_PER_CALL } from '../constants';
import { ChatFn, ChatMessage } from '../types';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { MissingItem, MissingKind } from '../../../core/readiness/readinessTypes';
import {
  ABSENCE_OUTCOME, ELEMENT_STATE, PLACEHOLDER_TOKEN, QUOTED_TEXT, READINESS_RULE, URL_PATH,
} from '../../../core/readiness/readinessConstants';
import { chunkArray, parseJsonObject } from '../sub-agents/shared/generation-utils';
import { TraceRecorder, traceLabel } from '../../../core/llm/stagePromptTrace';

/** Kinds the audit may report: both are about what a line says, never about what discovery found. */
const AUDIT_KINDS: readonly MissingKind[] = Object.freeze(['EXPECTED_RESULT', 'UNASSERTABLE']);

/**
 * What makes part of a line assertable whatever else it says: a quoted text, a data placeholder, a URL path, an
 * element state or an absence. The model is told to leave such lines alone and does not always: it questions a
 * literal it takes for account data, or a qualifier beside an assertable result. Those findings are dropped here.
 */
const ASSERTABLE_PARTS: readonly RegExp[] = Object.freeze([QUOTED_TEXT, PLACEHOLDER_TOKEN, URL_PATH, ELEMENT_STATE, ABSENCE_OUTCOME]);

function hasAssertablePart(line: string): boolean {
  return ASSERTABLE_PARTS.some((pattern) => pattern.test(line));
}

/** Inputs for a wording audit. */
export interface WordingAuditRequest {
  featureId: string;
  testCases: AutomationTestCase[];
  /** Generation contract followed by the audit addendum (loadWordingAuditPrompt). */
  systemPrompt: string;
  concurrency: number;
  /** Local-storage keys the AUT profile declares; an expectation naming one of them is assertable. */
  storageKeys?: string[];
  trace?: TraceRecorder;
  logger?: any;
}

function auditPayload(req: WordingAuditRequest, testCases: AutomationTestCase[]): Record<string, unknown> {
  return {
    mode: 'UI',
    feature: { id: req.featureId },
    declaredStorageKeys: req.storageKeys && req.storageKeys.length > 0 ? req.storageKeys : undefined,
    testCases: testCases.map((tc) => ({
      tcKey: tc.tcKey,
      title: tc.title,
      precondition: tc.precondition,
      steps: tc.steps.map((step) => ({
        index: step.index, action: step.action, expected: step.expected, testData: step.testData, data: step.data.map((binding) => binding.token),
      })),
    })),
  };
}

function toMessages(req: WordingAuditRequest, testCases: AutomationTestCase[]): ChatMessage[] {
  const payload = JSON.stringify(auditPayload(req, testCases), null, 2);
  return [
    { role: 'system', content: req.systemPrompt },
    { role: 'user', content: `Audit the wording of the approved test cases below. Respond with the JSON object defined in the wording-audit addendum only.\n\n${payload}` },
  ];
}

/**
 * The finding as a readiness gap, or null when it does not quote a line of the step it names or the line has an
 * assertable part.
 * @param {AutomationTestCase} tc
 * @param {any} finding
 * @returns {MissingItem | null}
 */
function toItem(tc: AutomationTestCase, finding: any): MissingItem | null {
  const step = tc.steps.find((candidate) => candidate.index === Number(finding?.stepIndex));
  const line = step?.expected.find((expected) => expected === String(finding?.expected ?? '').trim());
  const detail = String(finding?.detail ?? '').trim();
  if (!step || !line || !detail || !AUDIT_KINDS.includes(finding?.kind) || hasAssertablePart(line)) return null;
  return {
    kind: finding.kind, ruleId: READINESS_RULE.WORDING_AUDIT, stepIndex: step.index, subject: line, detail: `Step ${step.index}: "${line}" — ${detail}`,
  };
}

/**
 * Grounded findings of one reply, by test case. One finding per line: the first the model gave.
 * @param {string} text
 * @param {AutomationTestCase[]} testCases
 * @returns {{ items: Map<string, MissingItem[]>, dropped: number }}
 */
export function parseAudit(text: string, testCases: AutomationTestCase[]): { items: Map<string, MissingItem[]>; dropped: number } {
  const byKey = new Map(testCases.map((tc) => [tc.tcKey, tc]));
  const items = new Map<string, MissingItem[]>();
  let dropped = 0;
  const raw = parseJsonObject(text);
  const audits: any[] = Array.isArray(raw?.audits) ? raw.audits : [];
  for (const audit of audits) {
    const tc = byKey.get(String(audit?.tcKey));
    for (const finding of Array.isArray(audit?.findings) ? audit.findings : []) {
      const item = tc ? toItem(tc, finding) : null;
      const kept = items.get(tc?.tcKey as string) || [];
      const repeated = kept.some((other) => other.stepIndex === item?.stepIndex && other.subject === item?.subject);
      if (!tc || !item) dropped += 1;
      else if (!repeated) items.set(tc.tcKey, [...kept, item]);
    }
  }
  return { items, dropped };
}

async function auditChunk(req: WordingAuditRequest, chunk: AutomationTestCase[], chat: ChatFn): Promise<Map<string, MissingItem[]>> {
  const keys = chunk.map((tc) => tc.tcKey);
  const group = req.trace?.group(`UI wording audit ${req.featureId} ${keys[0]}..${keys[keys.length - 1]}`, 'UI wording audit',
    `${req.featureId} — ${keys.join(', ')}`, { 'Test cases': chunk.length }) ?? `UI wording audit ${req.featureId}`;
  try {
    const { items, dropped } = parseAudit(await chat(toMessages(req, chunk), { json: true, traceLabel: traceLabel(group, 1) }), chunk);
    const found = [...items.values()].reduce((sum, list) => sum + list.length, 0);
    req.trace?.attempt(group, {
      attempt: 1, summary: `${found} wording gap(s) reported`, errors: dropped > 0 ? [`${dropped} finding(s) dropped: not an expected-result line of the step, or a line with an assertable part`] : [],
    });
    return items;
  } catch (err: any) {
    // The audit only adds questions; when it cannot run, the test cases keep the gaps they already have
    req.logger?.warn?.('Wording audit skipped', { featureId: req.featureId, testCases: keys, error: err.message });
    req.trace?.attempt(group, { attempt: 1, summary: 'audit skipped', errors: [String(err.message)] });
    return new Map();
  }
}

/**
 * Asks the model which expected results of the given test cases cannot be asserted as written.
 * @param {WordingAuditRequest} req
 * @param {ChatFn} chat
 * @returns {Promise<Map<string, MissingItem[]>>} Gaps by tcKey; a test case without gaps has no entry
 */
export async function auditWording(req: WordingAuditRequest, chat: ChatFn): Promise<Map<string, MissingItem[]>> {
  const limit = pLimit(Math.max(1, req.concurrency));
  const chunks = chunkArray(req.testCases, MAX_TCS_PER_CALL);
  const results = await Promise.all(chunks.map((chunk) => limit(() => auditChunk(req, chunk, chat))));
  return new Map(results.flatMap((items) => [...items.entries()]));
}

/**
 * Adds audit findings to the gaps a test case already has. A line a readiness rule already asks about is not asked
 * about twice.
 * @param {MissingItem[]} existing
 * @param {MissingItem[]} audited
 * @returns {MissingItem[]}
 */
export function mergeAuditFindings(existing: MissingItem[], audited: MissingItem[]): MissingItem[] {
  const asked = (item: MissingItem) => existing.some((other) => other.stepIndex === item.stepIndex && other.subject === item.subject);
  return [...existing, ...audited.filter((item) => !asked(item))];
}
