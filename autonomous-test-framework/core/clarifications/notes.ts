'use strict';

/**
 * @fileoverview What a human told a stage about a test case: the reviewer's notes on the test case and the answers to
 * the questions that stage itself raised. Agent 05 hands them to generation as notes (authority below the test case
 * text, the page contract and the fixture), so an answer is read where it was asked instead of being lost.
 */

import { isNonAnswer } from './answerQuality';
import { CLARIFICATION_STATUS, Clarification, ClarificationStore } from './ClarificationStore';

const ANSWERED_STATUSES: ReadonlySet<string> = new Set([CLARIFICATION_STATUS.ANSWERED, CLARIFICATION_STATUS.APPLIED]);

/** The test case fields the notes are read from. */
export interface NotedTestCase {
  key: string;
  reviewNotes?: unknown;
}

function reviewNotesOf(tc: NotedTestCase): string[] {
  return (Array.isArray(tc.reviewNotes) ? tc.reviewNotes : []).map((note) => String(note).trim()).filter(Boolean);
}

/**
 * One line for an answered question: what was asked (rule and step) and what was answered, as recorded after intake.
 * @param {Clarification} c
 * @returns {string}
 */
export function answerNote(c: Clarification): string {
  const answer = String(c.context?.answerIntake?.rewritten || c.answer || '').trim();
  const step = c.context?.stepIndex ? ` (step ${c.context.stepIndex})` : '';
  const about = c.context?.subject ? ` about "${c.context.subject}"` : '';
  return `Answer to ${c.ruleId || c.kind}${step}${about}: ${answer}`;
}

/**
 * The notes a stage receives for a test case: the reviewer's notes, then the recorded answers to the questions that
 * stage raised about the test case. Declined replies are left out; duplicates are kept once.
 * @param {ClarificationStore} store
 * @param {NotedTestCase} tc - The test case (its reviewNotes are read)
 * @param {string} stageId - The stage whose own questions' answers are wanted, e.g. "05-playwright-script-generator"
 * @returns {string[]}
 */
export function notesForTestCase(store: ClarificationStore, tc: NotedTestCase, stageId: string): string[] {
  const answered = store.list({ sourceStage: stageId, tcKeys: [tc.key] })
    .filter((c) => ANSWERED_STATUSES.has(c.status) && c.answer && !isNonAnswer(c.answer))
    .map(answerNote);
  return [...new Set([...reviewNotesOf(tc), ...answered])];
}
