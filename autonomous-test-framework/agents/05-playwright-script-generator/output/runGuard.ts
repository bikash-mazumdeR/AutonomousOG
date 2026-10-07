'use strict';

/**
 * @fileoverview Keeps a worse run from silently replacing a better one. Agent 05 writes its files before the approval
 * gate — the review UI shows and edits them in place — so the files a run overwrites or deletes are snapshotted first
 * and put back when the run is rejected or fails. The snapshot is also written to a journal on disk, because the
 * process that took it can die while it waits at its gate (a closed terminal, a kill, a new run started from the UI);
 * the next run then finds the journal and puts the files back. The run's own review names what must stop it: nothing generated, or
 * a test the previous run generated that this run would drop.
 */

import * as fs from 'fs';
import * as path from 'path';
import { AutomationTestCaseResult } from '../../../core/types';
import { TC_OUTCOME } from '../constants';
import { ManifestScope } from './manifest';

/**
 * The content of a set of files as they were before a run touched them, including which ones did not exist yet.
 */
export class FileSnapshot {
  private readonly _before = new Map<string, string | null>();

  private readonly _journalFile?: string;

  /**
   * @param {string} [journalFile] - Where the snapshot is kept on disk until the run is settled. Without one the
   *   snapshot lives in this process only.
   */
  constructor(journalFile?: string) {
    this._journalFile = journalFile;
  }

  /**
   * Records each file's current content, or its absence. A file already recorded keeps its first content.
   * @param {string[]} files - Absolute paths
   */
  capture(files: string[]): void {
    for (const file of files) {
      if (this._before.has(file)) continue;
      this._before.set(file, fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null);
    }
    this._writeJournal();
  }

  /**
   * Puts every recorded file back: rewrites the ones that existed, deletes the ones the run created.
   * @returns {string[]} The files that were changed back
   */
  restore(): string[] {
    const restored: string[] = [];
    this._before.forEach((content, file) => {
      const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null;
      if (now === content) return;
      if (content === null) fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, content, 'utf-8');
      restored.push(file);
    });
    this.discard();
    return restored;
  }

  /**
   * Ends the snapshot's life on disk: the run was settled, so no later run has anything to put back.
   */
  discard(): void {
    if (this._journalFile) fs.rmSync(this._journalFile, { force: true });
  }

  /**
   * Whether a run left a snapshot behind without settling it.
   * @param {string} journalFile
   * @returns {boolean}
   */
  static isPending(journalFile: string): boolean {
    return fs.existsSync(journalFile);
  }

  /**
   * Puts back the files of a run that never settled, from its journal, and removes the journal. A journal that
   * cannot be read is removed and nothing is restored: a damaged record must not block every later run.
   * @param {string} journalFile
   * @returns {string[]} The files that were changed back
   */
  static recover(journalFile: string): string[] {
    if (!fs.existsSync(journalFile)) return [];
    const snapshot = new FileSnapshot(journalFile);
    try {
      const entries: Array<[string, string | null]> = JSON.parse(fs.readFileSync(journalFile, 'utf-8')).files;
      entries.forEach(([file, content]) => snapshot._before.set(file, content));
    } catch {
      snapshot.discard();
      return [];
    }
    return snapshot.restore();
  }

  /** Writes the snapshot beside the state, whole and through a rename so a crash never leaves half a journal. */
  private _writeJournal(): void {
    if (!this._journalFile) return;
    fs.mkdirSync(path.dirname(this._journalFile), { recursive: true });
    const partial = `${this._journalFile}.tmp`;
    fs.writeFileSync(partial, JSON.stringify({ takenAt: new Date().toISOString(), files: [...this._before.entries()] }), 'utf-8');
    fs.renameSync(partial, this._journalFile);
  }
}

/**
 * Why the run must not replace what is there, as the approval gate's blockers: in CI mode they reject the stage (and
 * the previous files are restored); at a manual gate they are shown, and approving overrides them.
 * @param {ManifestScope | undefined} previous - This requirement's entry in the manifest before the run
 * @param {AutomationTestCaseResult[]} results - This run's outcome per test case
 * @returns {string[]}
 */
export function runBlockers(previous: ManifestScope | undefined, results: AutomationTestCaseResult[]): string[] {
  const blockers: string[] = [];
  const inScope = results.filter((result) => result.status !== TC_OUTCOME.EXCLUDED);
  if (inScope.length > 0 && !inScope.some((result) => result.status === TC_OUTCOME.GENERATED)) {
    blockers.push(`No test case was generated (${inScope.length} approved).`);
  }
  const now = new Map(results.map((result) => [result.tcKey, result]));
  (previous?.testCases || [])
    .filter((before) => before.status === TC_OUTCOME.GENERATED)
    .map((before) => ({ before, after: now.get(before.tcKey) }))
    // A test case review excluded or removed was dropped on purpose; one that failed to generate was not
    .filter(({ after }) => after && (after.status === TC_OUTCOME.NEEDS_CONTEXT || after.status === TC_OUTCOME.BLOCKED))
    .forEach(({ before, after }) => blockers.push(`${before.tcKey} was generated by the previous run${before.file ? ` (${before.file})` : ''} `
      + `but is ${after?.status} now, so its test would be removed.`));
  return blockers;
}
