'use strict';

/**
 * @fileoverview Turns a human's answer to a clarification into the one line the test case carries instead. The model
 * writes the line (skills/answer-rewrite.md); code decides whether it is accepted: the readiness rule that raised the
 * question must not fire on it, addresses of the application are paths, every placeholder of the original line is
 * kept, and every quoted text, number and path is grounded in the answer or the original line. A refused line asks
 * the human again instead of being recorded.
 */

import * as fs from 'fs';
import * as path from 'path';
import { toAutPath } from '../../../core/aut/autBaseUrl';
import { ANSWER_CLASS, REWRITE_TARGET, RewriteTarget, classifyAnswer, reaskExampleFor, rewriteTargetFor } from '../../../core/clarifications/answerQuality';
import { OWNING_STAGE } from '../../../core/readiness/ownership';
import { PLACEHOLDER_TOKEN, QUOTED_TEXT, READINESS_RULE as RULE } from '../../../core/readiness/readinessConstants';
import { assessReadiness } from '../../../core/readiness/readinessRules';
import { READINESS_PHASE, ReadinessContext, ReadinessInput } from '../../../core/readiness/readinessTypes';
import { concreteClaims, isGroundedClaim, normalizeForMatch, numbersIn } from '../../../core/requirements/groundedText';

/** A chat message in the LLMClient format. */
export interface RewriteChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Sends the messages to a model and returns its text; injectable so tests script the model. */
export type ChatFn = (messages: RewriteChatMessage[], traceLabel: string) => Promise<string>;

/** What the rewrite is given. */
export interface RewriteRequest {
  answer: string;
  ruleId?: string;
  question?: string;
  /** The original line the question is about (an expected-result line, a step action, a precondition). */
  subject?: string;
  stepIndex?: number;
  tcKey?: string;
  /** The step the line belongs to, for context and validation. */
  step?: { action?: string; expected?: string[]; testData?: string };
  precondition?: string;
  /** The application's base URL (origin), when known: absolute addresses on it become paths. */
  baseURL?: string | null;
}

/** A line accepted or refused. */
export type RewriteResult =
  | { ok: true; rewritten: string; summary: string; target: RewriteTarget }
  | { ok: false; reason: string; reask: string; target: RewriteTarget };

/** A line checked by code. */
export type LineValidation = { ok: true; line: string; notes: string[] } | { ok: false; reason: string };

const SKILL_FILE = path.resolve(__dirname, '../../../skills/answer-rewrite.md');
const STAGE_ID = OWNING_STAGE.TEST_CASE_REVIEW;
const LLM_SETTINGS = Object.freeze({ TEMPERATURE: 0, MAX_TOKENS: 256 });
const ABSOLUTE_URL = /https?:\/\/[^\s'"`)<>\]]+/gi;
const PATH_IN_LINE = /(?:^|[\s("'`])(\/[A-Za-z0-9._~\-/]*)/g;
const PLACEHOLDERS = new RegExp(PLACEHOLDER_TOKEN.source, 'g');
const WHOLE_LINE_QUOTED = /^"([^"]*)"$/;
const OUTPUT_LABEL = /^(?:line|output|answer|rewritten|result)\s*[:\-–]\s*/i;
const DUMMY_ACTION = 'the user performs the step';
const DUMMY_PRECONDITION = 'the user is on the page';

const REVIEW_CONTEXT: ReadinessContext = Object.freeze({
  mode: 'UI', baseURL: null, baseUrlEnv: '', authStrategy: '', phase: READINESS_PHASE.REVIEW,
});

let skillText: string | null = null;

function loadSkill(): string {
  if (skillText === null) skillText = fs.readFileSync(SKILL_FILE, 'utf-8');
  return skillText;
}

/** Sends the rewrite to the configured model under Agent 03's stage id. */
async function llmChat(messages: RewriteChatMessage[], traceLabel: string): Promise<string> {
  const { llmClient } = await import('../../../core/llm/LLMClient');
  const response = await llmClient.chat(STAGE_ID, {
    messages, traceLabel, temperature: LLM_SETTINGS.TEMPERATURE, max_tokens: LLM_SETTINGS.MAX_TOKENS,
  });
  return String(response?.text || '');
}

/**
 * The messages the model is sent for one answer.
 * @param {RewriteRequest} req
 * @param {RewriteTarget} target
 * @returns {RewriteChatMessage[]}
 */
export function rewriteMessages(req: RewriteRequest, target: RewriteTarget): RewriteChatMessage[] {
  const payload = {
    target,
    rule: req.ruleId || null,
    question: req.question || null,
    original: req.subject || null,
    step: req.step ? { action: req.step.action || null, expected: req.step.expected || [], testData: req.step.testData || null } : null,
    precondition: req.precondition || null,
    answer: req.answer,
  };
  return [
    { role: 'system', content: loadSkill() },
    { role: 'user', content: `${JSON.stringify(payload, null, 2)}\n\nOutput exactly one line.` },
  ];
}

/**
 * The one line of a model reply: the first non-empty line, without a label, a code fence or quotes around the whole.
 * @param {string} text
 * @returns {string}
 */
export function extractLine(text: string): string {
  const lines = String(text || '').split('\n').map((line) => line.trim()).filter((line) => line && !/^```/.test(line));
  let line = (lines[0] || '').replace(OUTPUT_LABEL, '').replace(/^[-*•]\s+/, '').replace(/^`(.*)`$/, '$1').trim();
  const whole = line.match(WHOLE_LINE_QUOTED);
  if (whole) line = whole[1].trim();
  return line;
}

/** Replaces absolute addresses of the application by their path; refuses other origins the original line lacked. */
function normalizeAddresses(line: string, req: RewriteRequest, notes: string[]): { line: string } | { reason: string } {
  let result = line;
  for (const url of line.match(ABSOLUTE_URL) || []) {
    const aut = toAutPath(url, req.baseURL);
    if (aut.path) {
      result = result.split(url).join(aut.path);
      notes.push(`"${url}" written as the path ${aut.path}`);
    } else if (!(req.subject || '').includes(url)) {
      return { reason: req.baseURL ? `"${url}" is not an address of the application (${req.baseURL}); write an address of the application as its path.` : `"${url}" is an absolute URL; write the address as a path (for example /login).` };
    }
  }
  return { line: result };
}

/** The text a rewritten line's quoted texts, numbers and paths must be found in. */
function groundingSource(req: RewriteRequest): string {
  const answerPaths = (req.answer.match(ABSOLUTE_URL) || []).map((url) => toAutPath(url, req.baseURL).path || '');
  const parts = [req.answer, ...answerPaths, req.subject || '', req.step?.action || '', ...(req.step?.expected || []), req.step?.testData || '', req.precondition || ''];
  return normalizeForMatch(parts.filter(Boolean).join('\n'));
}

function pathsIn(line: string): string[] {
  return [...line.matchAll(PATH_IN_LINE)].map((match) => match[1]).filter((p) => p.length > 1);
}

function ungroundedClaim(line: string, req: RewriteRequest): string | null {
  const source = groundingSource(req);
  const numbers = numbersIn(source);
  const claims = [...concreteClaims(line), ...pathsIn(line)];
  return claims.find((claim) => !isGroundedClaim(claim, source, numbers)) || null;
}

function missingPlaceholder(line: string, req: RewriteRequest): string | null {
  const original = (req.subject || '').match(PLACEHOLDERS) || [];
  return original.find((token) => !line.includes(token)) || null;
}

function readinessInput(line: string, req: RewriteRequest, target: RewriteTarget): ReadinessInput {
  const step = req.step || {};
  if (target === REWRITE_TARGET.PRECONDITION) {
    return { precondition: line, steps: [{ index: 1, action: step.action || DUMMY_ACTION, expected: step.expected || [], testData: step.testData || '', data: [] }] };
  }
  const action = target === REWRITE_TARGET.ACTION ? line : (step.action || DUMMY_ACTION);
  const expected = target === REWRITE_TARGET.ACTION ? (step.expected || []) : [line];
  return { precondition: req.precondition || DUMMY_PRECONDITION, steps: [{ index: req.stepIndex || 1, action, expected, testData: step.testData || '', data: [] }] };
}

/** The readiness finding the line still carries: the rule that was asked, or any rule about the line itself. */
function readinessFinding(line: string, req: RewriteRequest, target: RewriteTarget): string | null {
  const items = assessReadiness(readinessInput(line, req, target), REVIEW_CONTEXT);
  const hit = items.find((item) => (req.ruleId && item.ruleId === req.ruleId) || item.subject === line);
  return hit ? hit.detail : null;
}

/**
 * Checks a rewritten line by code: one line, addresses as paths, placeholders kept, claims grounded, and the rule
 * that asked the question silent on it.
 * @param {RewriteRequest} req
 * @param {string} candidate - The line the model (or a fallback) wrote
 * @param {RewriteTarget} [target]
 * @returns {LineValidation}
 */
export function validateRewrittenLine(req: RewriteRequest, candidate: string, target: RewriteTarget = rewriteTargetFor(req.ruleId)): LineValidation {
  const notes: string[] = [];
  const line = extractLine(candidate);
  if (!line) return { ok: false, reason: 'The rewrite produced no line.' };
  const addressed = normalizeAddresses(line, req, notes);
  if ('reason' in addressed) return { ok: false, reason: addressed.reason };
  const placeholder = missingPlaceholder(addressed.line, req);
  if (placeholder) return { ok: false, reason: `The rewritten line dropped ${placeholder} from the original line.` };
  const claim = ungroundedClaim(addressed.line, req);
  if (claim) return { ok: false, reason: `The rewritten line states "${claim}", which is in neither the answer nor the original line.` };
  const finding = readinessFinding(addressed.line, req, target);
  if (finding) return { ok: false, reason: `The rewritten line still has the gap: ${finding}` };
  return { ok: true, line: addressed.line, notes };
}

/**
 * The line code can write without a model: the answer itself when it already reads as a step, or — for a question
 * about missing text — the original line with the text quoted into it. Used when the model cannot be reached.
 * @param {RewriteRequest} req
 * @returns {string | null}
 */
export function deterministicRewrite(req: RewriteRequest): string | null {
  const answer = req.answer.trim();
  if (classifyAnswer(answer, req.ruleId) !== ANSWER_CLASS.STEP_TEXT) return null;
  if (req.ruleId === RULE.UNQUOTED_TEXT && req.subject) {
    return QUOTED_TEXT.test(answer) ? `${req.subject} with the text ${answer}` : `${req.subject} with the text "${answer}"`;
  }
  return answer;
}

function summaryOf(target: RewriteTarget, line: string, notes: string[]): string {
  const what = target === REWRITE_TARGET.ACTION ? 'action' : target === REWRITE_TARGET.PRECONDITION ? 'precondition' : 'expected result';
  return [`Recorded as the ${what}: ${line}`, ...notes].join('; ');
}

function refusal(req: RewriteRequest, target: RewriteTarget, reason: string): RewriteResult {
  const what = target === REWRITE_TARGET.ACTION ? 'action' : target === REWRITE_TARGET.PRECONDITION ? 'precondition' : 'expected result';
  return { ok: false, target, reason, reask: `${reason} Write the ${what} as the step should read, e.g. ${reaskExampleFor(req.ruleId)}.` };
}

/**
 * Rewrites an answer into the one line the test case carries, and accepts it only when code finds nothing wrong
 * with it. The model is asked once; when it cannot be reached, a deterministic rewrite is tried instead.
 * @param {RewriteRequest} req
 * @param {ChatFn} [chat] - The model call (scripted in tests)
 * @returns {Promise<RewriteResult>}
 */
export async function rewriteAnswer(req: RewriteRequest, chat: ChatFn = llmChat): Promise<RewriteResult> {
  const target = rewriteTargetFor(req.ruleId);
  const label = `answer-rewrite ${req.tcKey || ''} ${req.ruleId || ''}`.trim();
  let candidate: string | null;
  try {
    candidate = await chat(rewriteMessages(req, target), label);
  } catch (error: any) {
    candidate = deterministicRewrite(req);
    if (candidate === null) return refusal(req, target, `The answer could not be rewritten (${error?.message || 'model unavailable'}).`);
  }
  const verdict = validateRewrittenLine(req, candidate, target);
  if (!verdict.ok) return refusal(req, target, verdict.reason);
  return { ok: true, target, rewritten: verdict.line, summary: summaryOf(target, verdict.line, verdict.notes) };
}
