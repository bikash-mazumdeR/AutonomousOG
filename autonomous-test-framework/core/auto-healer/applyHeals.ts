'use strict';

/**
 * @fileoverview Writes proposed heals to their spec files, puts them back, and remembers the ones a re-run confirmed.
 * A heal is one test's body, so it is written and put back by replacing that body alone: a file edited since — by
 * a human, or by a regeneration — is left as it is rather than overwritten with stale text.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fixSummary } from '../project-memory/healingMemory';
import { HEAL_STATUS } from './constants';
import { locateTestBody, replaceTestBody } from './testBlock';
import { HealProposal } from './types';

/** File access, injectable for tests. */
export interface HealFiles {
  read: (file: string) => string;
  write: (file: string, content: string) => void;
}

const DISK: HealFiles = {
  read: (file) => fs.readFileSync(file, 'utf-8'),
  write: (file, content) => fs.writeFileSync(file, content, 'utf-8'),
};

const REASON = Object.freeze({
  STALE: 'The spec file changed after the failure was analysed, so the heal was not written.',
});

/** What project memory must offer to remember a confirmed heal. */
export interface HealRecorder {
  recordHealingStrategy(strategy: Record<string, unknown>): Promise<void>;
  recordHealedSelector(broken: string, healed: string, context: string): Promise<void>;
  recordVerifiedHealing(healing: { errorMessage: string; fix: string; strategy: string; tcKey?: string; specFile?: string }): Promise<boolean>;
}

function byFile(proposals: HealProposal[]): Map<string, HealProposal[]> {
  const groups = new Map<string, HealProposal[]>();
  proposals.forEach((proposal) => groups.set(proposal.specFile, [...(groups.get(proposal.specFile) || []), proposal]));
  return groups;
}

/** Replaces each test body that still reads `from` with `to`; returns the new content and the tests it changed. */
function swapBodies(source: string, proposals: HealProposal[], direction: 'apply' | 'revert'): { content: string; changed: HealProposal[] } {
  let content = source;
  const changed: HealProposal[] = [];
  for (const proposal of proposals) {
    const diff = proposal.diff as { before: string; after: string };
    const [from, to] = direction === 'apply' ? [diff.before, diff.after] : [diff.after, diff.before];
    const next = locateTestBody(content, proposal.tcKey)?.text === from ? replaceTestBody(content, proposal.tcKey, to) : null;
    if (next !== null) {
      content = next;
      changed.push(proposal);
    }
  }
  return { content, changed };
}

/**
 * Writes every PROPOSED heal, one write per spec file. A heal whose test no longer reads as it did when it was
 * analysed becomes STALE and is not written.
 * @param {HealProposal[]} proposals - Updated in place: PROPOSED becomes APPLIED or STALE
 * @param {HealFiles} [files]
 * @returns {HealProposal[]} The heals now written
 */
export function applyProposals(proposals: HealProposal[], files: HealFiles = DISK): HealProposal[] {
  const applied: HealProposal[] = [];
  for (const [file, group] of byFile(proposals.filter((p) => p.status === HEAL_STATUS.PROPOSED && p.diff))) {
    let result: { content: string; changed: HealProposal[] } = { content: '', changed: [] };
    try {
      const source = files.read(file);
      result = swapBodies(source, group, 'apply');
      if (result.changed.length > 0) files.write(file, result.content);
    } catch {
      result = { content: '', changed: [] };
    }
    group.forEach((proposal) => Object.assign(proposal, result.changed.includes(proposal)
      ? { status: HEAL_STATUS.APPLIED }
      : { status: HEAL_STATUS.STALE, reason: REASON.STALE }));
    applied.push(...result.changed);
  }
  return applied;
}

/**
 * Puts the original body back for each given heal whose test still reads as the heal left it.
 * @param {HealProposal[]} proposals - Heals that were written (APPLIED or VERIFIED)
 * @param {HealFiles} [files]
 * @returns {string[]} Test case keys put back
 */
export function revertHeals(proposals: HealProposal[], files: HealFiles = DISK): string[] {
  const reverted: string[] = [];
  for (const [file, group] of byFile(proposals.filter((p) => p.diff))) {
    try {
      const { content, changed } = swapBodies(files.read(file), group, 'revert');
      if (changed.length > 0) files.write(file, content);
      reverted.push(...changed.map((proposal) => proposal.tcKey));
    } catch {
      // A file that cannot be read or written is left alone; the caller reports what was put back
    }
  }
  return reverted;
}

/**
 * Remembers the heals a re-run confirmed, so a later failure that resembles one finds the fix that worked.
 * @param {HealProposal[]} verified - Heals with status VERIFIED
 * @param {HealRecorder} memory
 * @returns {Promise<void>}
 */
export async function recordVerifiedHeals(verified: HealProposal[], memory: HealRecorder): Promise<void> {
  for (const heal of verified.filter((proposal) => proposal.status === HEAL_STATUS.VERIFIED)) {
    const specFile = path.basename(heal.specFile);
    // eslint-disable-next-line no-await-in-loop -- memory writes are serialised by its own lock
    await memory.recordHealingStrategy({
      name: heal.strategyUsed, description: heal.description, condition: heal.errorMessage.slice(0, 120), action: `Patched ${specFile}`, successRate: 1.0,
    });
    // eslint-disable-next-line no-await-in-loop
    if (heal.selectorFixed) await memory.recordHealedSelector(heal.selectorFixed.broken, heal.selectorFixed.healed, specFile);
    // eslint-disable-next-line no-await-in-loop
    await memory.recordVerifiedHealing({
      errorMessage: heal.errorMessage, fix: fixSummary(heal), strategy: String(heal.strategyUsed), tcKey: heal.tcKey, specFile,
    });
  }
}
