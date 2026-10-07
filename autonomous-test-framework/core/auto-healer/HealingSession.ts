'use strict';

/**
 * @fileoverview One run's healing analysis. Failures are offered as they happen, while the test run is still going;
 * each is analysed in the background and yields a proposal held in memory. Nothing is written here: the caller writes
 * the proposals once the test run has ended (applyHeals), so a spec file is never changed under a running test.
 */

import { createLimiter, Limiter } from '../thread-manager/Limiter';
import { weakensAssertions } from '../project-memory/healingMemory';
import {
  ENVIRONMENT_ERROR, HEAL_LIMITS, HEAL_STATUS, HealStatus,
} from './constants';
import { changesAssertions } from './assertionGuard';
import { rulesBrokenByHeal } from './integrityCheck';
import { proposeWithLLM } from './llmHealer';
import { proposeByRules } from './strategies';
import { locateTestBody, replaceTestBody } from './testBlock';
import {
  FinalFailure, HealCandidate, HealDeps, HealProposal,
} from './types';

/** Limits of a session; the defaults are HEAL_LIMITS. */
export interface SessionLimits {
  MAX_TESTS: number;
  LLM_CONCURRENCY: number;
}

const REASON = Object.freeze({
  NO_KEY: 'The test carries no test case key, so its body cannot be found in the spec.',
  ENVIRONMENT: 'The application or the network did not answer; no change to the test fixes that.',
  NOT_LOCATED: 'The body of this test could not be located in its spec file.',
  NO_CHANGE: 'No strategy produced a change to the test body.',
  NOT_PARSED: 'The proposed body does not parse in place.',
  WEAKENS: 'The proposed body asserts less than the original.',
  CHANGES: 'The proposed body changes what the test asserts: an assertion was added, removed, moved, re-pointed, wrapped or given another matcher or expected value.',
  RULE: 'The proposed body breaks a rule every generated test must pass:',
  CAP: 'More tests failed than one run heals.',
  BUDGET: 'Analysis was still running when the wait for it ended.',
});

export class HealingSession {
  private readonly _deps: HealDeps;

  private readonly _limits: SessionLimits;

  private readonly _limiter: Limiter;

  private readonly _proposals = new Map<string, HealProposal>();

  private readonly _tasks: Array<Promise<void>> = [];

  private _analysed = 0;

  private _closed = false;

  /**
   * @param {HealDeps} deps
   * @param {SessionLimits} [limits]
   */
  constructor(deps: HealDeps, limits: SessionLimits = HEAL_LIMITS) {
    this._deps = deps;
    this._limits = limits;
    this._limiter = createLimiter(limits.LLM_CONCURRENCY);
  }

  /**
   * Takes a failed test and starts analysing it. Returns at once and never throws. A test offered again — the same
   * failure in another browser project, or once more from the final report — is not analysed twice.
   * @param {FinalFailure} failure
   */
  offer(failure: FinalFailure): void {
    if (this._closed) return;
    // The same file is reported with either drive-letter case on Windows
    const file = process.platform === 'win32' ? failure.specFile.toLowerCase() : failure.specFile;
    const key = `${file}|${failure.tcKey || failure.title}`;
    const known = this._proposals.get(key);
    if (known) {
      if (failure.project && !known.projects.includes(failure.project)) known.projects.push(failure.project);
      return;
    }
    const proposal = this._newProposal(failure);
    this._proposals.set(key, proposal);
    if (proposal.status !== HEAL_STATUS.BUDGET_EXCEEDED) return;
    this._analysed += 1;
    this._tasks.push(this._analyse(failure, proposal).catch((err: Error) => {
      this._deps.logger?.warn?.('Healing analysis failed', { tcKey: failure.tcKey, error: err.message });
      this._conclude(proposal, HEAL_STATUS.NO_FIX, `Healing analysis failed: ${err.message}`);
    }));
  }

  /**
   * Waits for the analysis in flight, at most `budgetMs`, and closes the session.
   * @param {number} budgetMs
   * @returns {Promise<HealProposal[]>} One entry per offered test, in the order they were offered
   */
  async settle(budgetMs: number): Promise<HealProposal[]> {
    let timer: NodeJS.Timeout | undefined;
    const budget = new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, budgetMs)); });
    await Promise.race([Promise.all(this._tasks), budget]);
    clearTimeout(timer);
    // Analysis that ends after this point must not turn a reported outcome into another
    this._closed = true;
    return [...this._proposals.values()];
  }

  /** A proposal whose analysis is about to start, or one that is concluded before it does. */
  private _newProposal(failure: FinalFailure): HealProposal {
    const base = {
      tcKey: failure.tcKey || '', title: failure.title, specFile: failure.specFile, projects: failure.project ? [failure.project] : [], errorMessage: failure.error.message,
    };
    if (!failure.tcKey) return { ...base, status: HEAL_STATUS.NOT_HEALABLE, reason: REASON.NO_KEY };
    if (ENVIRONMENT_ERROR.test(failure.error.message)) return { ...base, status: HEAL_STATUS.NOT_HEALABLE, reason: REASON.ENVIRONMENT };
    if (this._analysed >= this._limits.MAX_TESTS) return { ...base, status: HEAL_STATUS.CAP_REACHED, reason: REASON.CAP };
    // Stands until the analysis concludes; it is what a test still in flight at settle() reports
    return { ...base, status: HEAL_STATUS.BUDGET_EXCEEDED, reason: REASON.BUDGET };
  }

  private _conclude(proposal: HealProposal, status: HealStatus, reason?: string): void {
    if (this._closed) return;
    Object.assign(proposal, { status, reason });
  }

  private async _analyse(failure: FinalFailure, proposal: HealProposal): Promise<void> {
    const tcKey = failure.tcKey as string;
    const source = this._deps.readFile(failure.specFile);
    const body = locateTestBody(source, tcKey);
    if (!body) return this._conclude(proposal, HEAL_STATUS.NOT_HEALABLE, REASON.NOT_LOCATED);
    const candidate: HealCandidate | null = proposeByRules(body.text, failure.error.message, this._deps.memory.knownSelectors)
      ?? await this._limiter(() => proposeWithLLM(failure, source, body.text, this._deps));
    if (!candidate || candidate.after === body.text) return this._conclude(proposal, HEAL_STATUS.NO_FIX, REASON.NO_CHANGE);
    const healedSource = replaceTestBody(source, tcKey, candidate.after);
    if (healedSource === null) return this._conclude(proposal, HEAL_STATUS.NO_FIX, REASON.NOT_PARSED);
    const diff = { before: body.text, after: candidate.after };
    if (weakensAssertions({ strategyUsed: candidate.strategyUsed, diff })) return this._conclude(proposal, HEAL_STATUS.WEAKENS_ASSERTION, REASON.WEAKENS);
    if (changesAssertions(diff.before, diff.after)) return this._conclude(proposal, HEAL_STATUS.CHANGES_ASSERTION, REASON.CHANGES);
    const broken = rulesBrokenByHeal(source, healedSource);
    if (broken.length > 0) return this._conclude(proposal, HEAL_STATUS.BREAKS_RULE, `${REASON.RULE} ${broken.join('; ')}`);
    if (this._closed) return undefined;
    Object.assign(proposal, {
      status: HEAL_STATUS.PROPOSED, reason: undefined, diff, strategyUsed: candidate.strategyUsed, description: candidate.description, selectorFixed: candidate.selectorFixed,
    });
    return undefined;
  }
}
