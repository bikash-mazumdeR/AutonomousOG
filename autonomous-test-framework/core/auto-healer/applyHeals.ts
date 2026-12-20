'use strict';

/**
 * @fileoverview Writes proposed heals to their files, puts them back, and remembers the ones a re-run confirmed.
 * A heal is one test's body or one page-object locator, so it is written and put back by replacing that alone: a file
 * edited since — by a human, or by a regeneration — is left as it is rather than overwritten with stale text.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fixSummary } from '../project-memory/healingMemory';
import { HEAL_STATUS } from './constants';
import { locateMember, referencesMember, replaceMemberLocator } from './pageObjectLocator';
import { locateTestBody, replaceTestBody } from './testBlock';
import { HealProposal, PageObjectEdit } from './types';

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
  STALE_PAGE_OBJECT: 'The page object changed after the failure was analysed, so the heal was not written.',
});

type Direction = 'apply' | 'revert';

/** What project memory must offer to remember a confirmed heal. */
export interface HealRecorder {
  recordHealingStrategy(strategy: Record<string, unknown>): Promise<void>;
  recordHealedSelector(broken: string, healed: string, context: string): Promise<void>;
  recordVerifiedHealing(healing: { errorMessage: string; fix: string; strategy: string; tcKey?: string; specFile?: string }): Promise<boolean>;
}

/**
 * Whether a proposal carries something to write: a test body, a page-object locator, or both.
 * @param {HealProposal} proposal
 * @returns {boolean}
 */
export function hasChange(proposal: HealProposal): boolean {
  return Boolean(proposal.diff) || (proposal.pageObjectEdits || []).length > 0;
}

const sameEdit = (a: PageObjectEdit, b: PageObjectEdit) => a.file === b.file && a.member === b.member && a.before === b.before && a.after === b.after;

const holds = (edits: PageObjectEdit[], edit: PageObjectEdit) => edits.some((held) => sameEdit(held, edit));

/** The page-object edits of the proposals, each once: tests that failed on the same locator share one. */
function distinctEdits(proposals: HealProposal[]): PageObjectEdit[] {
  const edits: PageObjectEdit[] = [];
  proposals.flatMap((proposal) => proposal.pageObjectEdits || []).forEach((edit) => { if (!holds(edits, edit)) edits.push(edit); });
  return edits;
}

function byFile<T>(items: T[], fileOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  items.forEach((item) => groups.set(fileOf(item), [...(groups.get(fileOf(item)) || []), item]));
  return groups;
}

/** Replaces each test body that still reads `from` with `to`; returns the new content and the tests it changed. */
function swapBodies(source: string, proposals: HealProposal[], direction: Direction): { content: string; changed: HealProposal[] } {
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
 * Writes or puts back page-object locators, one write per file. A locator that reads neither as it did nor as it
 * should is left alone.
 * @returns The edits written now, and those in place afterwards (written now, or already reading as wanted)
 */
function swapLocators(edits: PageObjectEdit[], direction: Direction, files: HealFiles): { written: PageObjectEdit[]; inPlace: PageObjectEdit[] } {
  const written: PageObjectEdit[] = [];
  const inPlace: PageObjectEdit[] = [];
  for (const [file, group] of byFile(edits, (edit) => edit.file)) {
    try {
      let content = files.read(file);
      const changed: PageObjectEdit[] = [];
      for (const edit of group) {
        const [from, to] = direction === 'apply' ? [edit.before, edit.after] : [edit.after, edit.before];
        const next = replaceMemberLocator(content, edit.member, from, to);
        if (next !== null) {
          content = next;
          changed.push(edit);
        } else if (locateMember(content, edit.member)?.text === to) {
          inPlace.push(edit);
        }
      }
      if (changed.length > 0) files.write(file, content);
      written.push(...changed);
      inPlace.push(...changed);
    } catch {
      // A file that cannot be read or written is left alone; its edits are reported as not in place
    }
  }
  return { written, inPlace };
}

/** Writes the page-object edits of the proposals; returns the proposals whose edits are all in place. */
function placeLocators(pending: HealProposal[], files: HealFiles): HealProposal[] {
  const { written, inPlace } = swapLocators(distinctEdits(pending), 'apply', files);
  const ready = pending.filter((proposal) => (proposal.pageObjectEdits || []).every((edit) => holds(inPlace, edit)));
  // An edit written for a proposal that cannot go ahead is put back, unless a proposal that can go ahead shares it
  const needed = distinctEdits(ready);
  swapLocators(written.filter((edit) => !holds(needed, edit)).reverse(), 'revert', files);
  pending.filter((proposal) => !ready.includes(proposal)).forEach((proposal) => Object.assign(proposal, { status: HEAL_STATUS.STALE, reason: REASON.STALE_PAGE_OBJECT }));
  return ready;
}

/**
 * Writes every PROPOSED heal, one write per file. A heal whose test or page-object locator no longer reads as it did
 * when it was analysed becomes STALE and is not written.
 * @param {HealProposal[]} proposals - Updated in place: PROPOSED becomes APPLIED or STALE
 * @param {HealFiles} [files]
 * @returns {HealProposal[]} The heals now written
 */
export function applyProposals(proposals: HealProposal[], files: HealFiles = DISK): HealProposal[] {
  const ready = placeLocators(proposals.filter((p) => p.status === HEAL_STATUS.PROPOSED && hasChange(p)), files);
  const applied: HealProposal[] = ready.filter((proposal) => !proposal.diff);
  applied.forEach((proposal) => Object.assign(proposal, { status: HEAL_STATUS.APPLIED }));
  for (const [file, group] of byFile(ready.filter((proposal) => proposal.diff), (proposal) => proposal.specFile)) {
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
 * Puts the original back for each given heal: the test body where the test still reads as the heal left it, and each
 * page-object locator that still reads as the heal left it.
 * @param {HealProposal[]} proposals - Heals that were written (APPLIED or VERIFIED)
 * @param {HealFiles} [files]
 * @param {PageObjectEdit[]} [keep] - Page-object edits to leave in place: those a heal that stays relies on
 * @returns {string[]} Test case keys that had something put back
 */
export function revertHeals(proposals: HealProposal[], files: HealFiles = DISK, keep: PageObjectEdit[] = []): string[] {
  const reverted = new Set<string>();
  for (const [file, group] of byFile(proposals.filter((p) => p.diff), (proposal) => proposal.specFile)) {
    try {
      const { content, changed } = swapBodies(files.read(file), group, 'revert');
      if (changed.length > 0) files.write(file, content);
      changed.forEach((proposal) => reverted.add(proposal.tcKey));
    } catch {
      // A file that cannot be read or written is left alone; the caller reports what was put back
    }
  }
  // Latest first: a locator healed twice in one run goes back through each step
  const { written } = swapLocators(distinctEdits(proposals).filter((edit) => !holds(keep, edit)).reverse(), 'revert', files);
  proposals.filter((proposal) => (proposal.pageObjectEdits || []).some((edit) => holds(written, edit))).forEach((proposal) => reverted.add(proposal.tcKey));
  return proposals.map((proposal) => proposal.tcKey).filter((tcKey, index, keys) => reverted.has(tcKey) && keys.indexOf(tcKey) === index);
}

/**
 * Gives each verified heal the page-object edits its test relies on without having failed on them: a locator another
 * test's heal replaced, which this test reads further down. Without this, putting that other heal back would break a
 * test that was just confirmed.
 * @param {HealProposal[]} proposals - The heals written in this run; the VERIFIED ones are updated in place
 * @param {HealFiles} [files]
 */
export function claimSharedEdits(proposals: HealProposal[], files: HealFiles = DISK): void {
  const edits = distinctEdits(proposals);
  if (edits.length === 0) return;
  for (const heal of proposals.filter((proposal) => proposal.status === HEAL_STATUS.VERIFIED)) {
    let body = '';
    try {
      body = locateTestBody(files.read(heal.specFile), heal.tcKey)?.text || '';
    } catch {
      body = '';
    }
    const own = heal.pageObjectEdits || [];
    const relied = edits.filter((edit) => !holds(own, edit) && referencesMember(body, edit.member));
    if (relied.length > 0) heal.pageObjectEdits = [...own, ...relied];
  }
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
    const patched = [...new Set([...(heal.diff ? [specFile] : []), ...(heal.pageObjectEdits || []).map((edit) => path.basename(edit.file))])];
    // eslint-disable-next-line no-await-in-loop -- memory writes are serialised by its own lock
    await memory.recordHealingStrategy({
      name: heal.strategyUsed, description: heal.description, condition: heal.errorMessage.slice(0, 120), action: `Patched ${patched.join(', ') || specFile}`, successRate: 1.0,
    });
    // eslint-disable-next-line no-await-in-loop
    if (heal.selectorFixed) await memory.recordHealedSelector(heal.selectorFixed.broken, heal.selectorFixed.healed, specFile);
    // eslint-disable-next-line no-await-in-loop
    await memory.recordVerifiedHealing({
      errorMessage: heal.errorMessage, fix: fixSummary(heal), strategy: String(heal.strategyUsed), tcKey: heal.tcKey, specFile,
    });
  }
}
