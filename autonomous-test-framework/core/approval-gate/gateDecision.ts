'use strict';

/**
 * @fileoverview Reads what a reviewer typed at an approval gate. Approving lets unreviewed work reach the next stage,
 * so an approval must be unmistakable: the keyword alone, or the keyword, a dash or colon, and a comment. A sentence
 * that merely starts with "GO" or "YES" is not an approval. A rejection is the safe direction and is read more freely.
 */

/** @enum {string} What the reviewer decided. */
export const GATE_DECISION = Object.freeze({ APPROVE: 'APPROVE', REJECT: 'REJECT' } as const);

export type GateDecision = typeof GATE_DECISION[keyof typeof GATE_DECISION];

export interface ParsedDecision {
  decision: GateDecision;
  /** What followed the keyword; empty when nothing did. */
  comment: string;
}

const APPROVE = /^(?:APPROVED|APPROVE|PROCEED|GO|YES|LGTM|Y)(?:\s*[-—:]\s*(.*))?$/is;
const REJECT = /^(?:REJECTED|REJECT|NO|DENY|N)(?:\s*[-—:]\s*|\s+|$)(.*)$/is;

/**
 * The decision in a reviewer's input.
 * @param {string} rawInput - The line as typed
 * @returns {ParsedDecision | null} null when the input is neither an approval nor a rejection
 */
export function parseGateDecision(rawInput: string): ParsedDecision | null {
  const input = String(rawInput || '').trim();
  const approved = input.match(APPROVE);
  if (approved) return { decision: GATE_DECISION.APPROVE, comment: (approved[1] || '').trim() };
  const rejected = input.match(REJECT);
  if (rejected) return { decision: GATE_DECISION.REJECT, comment: (rejected[1] || '').trim() };
  return null;
}
