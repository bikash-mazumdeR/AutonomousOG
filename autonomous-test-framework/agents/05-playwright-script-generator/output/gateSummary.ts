'use strict';

/**
 * @fileoverview The stage 05 gate's account of a run, grouped by what happened to each test case: generated, routed
 * manual (with the reason), auto-fixed and regenerated before the gate, and the questions still open grouped by rule
 * with the test cases waiting on them. One consolidated block instead of one line per gap.
 */

import { AutomationTestCaseResult, PlaywrightScriptsArtifact } from '../../../core/types';
import { TC_OUTCOME } from '../constants';

type ResultGap = NonNullable<AutomationTestCaseResult['missing']>[number];

function openGaps(results: AutomationTestCaseResult[]): Array<{ tcKey: string; gap: ResultGap }> {
  return results
    .filter((result) => result.status === TC_OUTCOME.NEEDS_CONTEXT)
    .flatMap((result) => (result.missing || []).map((gap) => ({ tcKey: result.tcKey, gap })));
}

/**
 * The open questions by rule id (the gap kind when a gap carries no rule): the test cases waiting on each rule, with
 * the clarification id the question was raised under.
 * @param {AutomationTestCaseResult[]} results
 * @returns {Map<string, string[]>} Rule id → "TC-001 (clarification id)" entries, rules sorted
 */
export function openQuestionsByRule(results: AutomationTestCaseResult[]): Map<string, string[]> {
  const byRule = new Map<string, string[]>();
  for (const { tcKey, gap } of openGaps(results)) {
    const rule = gap.ruleId || gap.kind;
    const entry = gap.clarificationId ? `${tcKey} (${gap.clarificationId})` : tcKey;
    const list = byRule.get(rule) || [];
    if (!list.includes(entry)) list.push(entry);
    byRule.set(rule, list);
  }
  return new Map([...byRule.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * How many distinct questions are open: one per clarification id (a project-wide question asked by several test cases
 * counts once); a gap raised under no id counts on its own.
 * @param {AutomationTestCaseResult[]} results
 * @returns {number}
 */
export function openQuestionCount(results: AutomationTestCaseResult[]): number {
  const gaps = openGaps(results);
  const ids = new Set(gaps.map(({ gap }) => gap.clarificationId).filter(Boolean));
  return ids.size + gaps.filter(({ gap }) => !gap.clarificationId).length;
}

/**
 * The gate lines: generated test cases, the ones routed manual with their reason, what the feedback loop fixed and
 * regenerated, the open questions by rule, and (when any) the blocked test cases.
 * @param {PlaywrightScriptsArtifact} output
 * @param {string[]} [autoFixes] - Lines from describeAutoFixes()
 * @returns {string[]}
 */
export function gateSummaryLines(output: PlaywrightScriptsArtifact, autoFixes: string[] = []): string[] {
  const of = (status: string) => output.testCases.filter((result) => result.status === status);
  const generated = of(TC_OUTCOME.GENERATED).map((result) => result.tcKey);
  const manual = of(TC_OUTCOME.MANUAL);
  const blocked = of(TC_OUTCOME.BLOCKED);
  const open = openQuestionsByRule(output.testCases);
  const colon = (count: number) => (count > 0 ? ':' : '');
  return [
    `Generated (${generated.length}): ${generated.join(', ') || 'none'}`,
    `Routed manual (${manual.length})${colon(manual.length)}`,
    ...manual.map((result) => `  ${result.tcKey} — ${result.reason}`),
    `Auto-fixed and regenerated (${autoFixes.length})${colon(autoFixes.length)}`,
    ...autoFixes.map((line) => `  ${line}`),
    `Open questions (${openQuestionCount(output.testCases)})${open.size > 0 ? ', by rule:' : ''}`,
    ...[...open.entries()].map(([rule, entries]) => `  ${rule} → ${entries.join(', ')}`),
    ...(blocked.length > 0 ? [`Blocked (${blocked.length}): ${blocked.map((result) => `${result.tcKey} — ${result.reason}`).join('; ')}`] : []),
  ];
}
