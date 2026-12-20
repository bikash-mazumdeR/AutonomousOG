'use strict';

/**
 * @fileoverview One run's healing analysis. Failures are offered as they happen, while the test run is still going;
 * each is analysed in the background and yields a proposal held in memory. Nothing is written here: the caller writes
 * the proposals once the test run has ended (applyHeals), so a spec file is never changed under a running test.
 */

import { createLimiter, Limiter } from '../thread-manager/Limiter';
import { weakensAssertions } from '../project-memory/healingMemory';
import {
  ENVIRONMENT_ERROR, HEAL_LIMITS, HEAL_SCOPE, HEAL_STATUS, HealScope, HealStatus,
} from './constants';
import { changesAssertions } from './assertionGuard';
import { rulesBrokenByHeal } from './integrityCheck';
import { pageObjectFiles, proposeWithLLM } from './llmHealer';
import { LocatorHeal, healPageObjectLocator, siblingLocatorEdits } from './locatorHealer';
import { failingLocator, proposeByRules } from './strategies';
import { locateTestBody, replaceTestBody } from './testBlock';
import {
  FinalFailure, HealCandidate, HealDeps, HealProposal, PageObjectEdit,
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
  NO_LOCATOR: 'The test still fails with the heals of this run in place, and not on a page-object locator the failed page offers a replacement for.',
  NOT_PARSED: 'The proposed body does not parse in place.',
  WEAKENS: 'The proposed body asserts less than the original.',
  CHANGES: 'The proposed body changes what the test asserts: an assertion was added, removed, moved, re-pointed, wrapped or given another matcher or expected value.',
  RULE: 'The proposed body breaks a rule every generated test must pass:',
  CAP: 'More distinct failures than one run heals.',
  BUDGET: 'Analysis was still running when the wait for it ended.',
});

export class HealingSession {
  private readonly _deps: HealDeps;

  private readonly _limits: SessionLimits;

  private readonly _scope: HealScope;

  private readonly _limiter: Limiter;

  private readonly _proposals = new Map<string, HealProposal>();

  private readonly _tasks: Array<Promise<void>> = [];

  /** Locator heals in flight or done, by page object and failing locator. */
  private readonly _locatorHeals = new Map<string, Promise<LocatorHeal | null>>();

  /** The distinct failures admitted so far: a failing locator, or a test whose failure names none. */
  private readonly _causes = new Set<string>();

  private _closed = false;

  /**
   * @param {HealDeps} deps
   * @param {SessionLimits} [limits]
   * @param {HealScope} [scope] - What the session may change
   */
  constructor(deps: HealDeps, limits: SessionLimits = HEAL_LIMITS, scope: HealScope = HEAL_SCOPE.ALL) {
    this._deps = deps;
    this._limits = limits;
    this._scope = scope;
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
    const proposal = this._newProposal(failure, key);
    this._proposals.set(key, proposal);
    if (proposal.status !== HEAL_STATUS.BUDGET_EXCEEDED) return;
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
  private _newProposal(failure: FinalFailure, key: string): HealProposal {
    const base = {
      tcKey: failure.tcKey || '', title: failure.title, specFile: failure.specFile, projects: failure.project ? [failure.project] : [], errorMessage: failure.error.message,
    };
    if (!failure.tcKey) return { ...base, status: HEAL_STATUS.NOT_HEALABLE, reason: REASON.NO_KEY };
    if (ENVIRONMENT_ERROR.test(failure.error.message)) return { ...base, status: HEAL_STATUS.NOT_HEALABLE, reason: REASON.ENVIRONMENT };
    if (!this._admit(failure, key)) return { ...base, status: HEAL_STATUS.CAP_REACHED, reason: REASON.CAP };
    // Stands until the analysis concludes; it is what a test still in flight at settle() reports
    return { ...base, status: HEAL_STATUS.BUDGET_EXCEEDED, reason: REASON.BUDGET };
  }

  /**
   * Whether the cap leaves room for this failure. Tests that failed on the same locator are one failure: its heal is
   * worked out once and shared, so they do not use the cap up between them.
   */
  private _admit(failure: FinalFailure, key: string): boolean {
    const cause = failingLocator(failure.error.message) ?? key;
    if (this._causes.has(cause)) return true;
    if (this._causes.size >= this._limits.MAX_TESTS) return false;
    this._causes.add(cause);
    return true;
  }

  private _conclude(proposal: HealProposal, status: HealStatus, reason?: string): void {
    if (this._closed) return;
    Object.assign(proposal, { status, reason });
  }

  private _propose(proposal: HealProposal, heal: Partial<HealProposal>): void {
    if (this._closed) return;
    Object.assign(proposal, { status: HEAL_STATUS.PROPOSED, reason: undefined, ...heal });
  }

  private async _analyse(failure: FinalFailure, proposal: HealProposal): Promise<void> {
    const source = this._deps.readFile(failure.specFile);
    const body = locateTestBody(source, failure.tcKey as string);
    if (!body) return this._conclude(proposal, HEAL_STATUS.NOT_HEALABLE, REASON.NOT_LOCATED);
    const byRule = proposeByRules(body.text, failure.error.message, this._deps.memory.knownSelectors);
    // A locator the page object holds is healed there, once, for every test that uses it
    const locatorHeal = byRule ? null : await this._locatorHeal(failure, source, body.text);
    if (locatorHeal) {
      const siblings = this._siblingEdits(failure, source, body.text, locatorHeal.edits);
      const alsoHealed = siblings.length > 0 ? ` · with it, the same name under another role: ${siblings.map((edit) => edit.member).join(', ')}` : '';
      return this._propose(proposal, {
        pageObjectEdits: [...locatorHeal.edits, ...siblings], strategyUsed: locatorHeal.strategyUsed, description: `${locatorHeal.description}${alsoHealed}`, selectorFixed: locatorHeal.selectorFixed,
      });
    }
    if (this._scope === HEAL_SCOPE.PAGE_OBJECTS) return this._conclude(proposal, HEAL_STATUS.NO_FIX, REASON.NO_LOCATOR);
    const candidate: HealCandidate | null = byRule ?? await this._limiter(() => proposeWithLLM(failure, source, body.text, this._deps));
    return this._proposeBody(proposal, source, body.text, candidate);
  }

  /** Proposes a replacement body, unless it changes nothing, does not parse, or changes what the test asserts. */
  private _proposeBody(proposal: HealProposal, source: string, before: string, candidate: HealCandidate | null): void {
    if (!candidate || candidate.after === before) return this._conclude(proposal, HEAL_STATUS.NO_FIX, REASON.NO_CHANGE);
    const healedSource = replaceTestBody(source, proposal.tcKey, candidate.after);
    if (healedSource === null) return this._conclude(proposal, HEAL_STATUS.NO_FIX, REASON.NOT_PARSED);
    const diff = { before, after: candidate.after };
    if (weakensAssertions({ strategyUsed: candidate.strategyUsed, diff })) return this._conclude(proposal, HEAL_STATUS.WEAKENS_ASSERTION, REASON.WEAKENS);
    if (changesAssertions(diff.before, diff.after)) return this._conclude(proposal, HEAL_STATUS.CHANGES_ASSERTION, REASON.CHANGES);
    const broken = rulesBrokenByHeal(source, healedSource);
    if (broken.length > 0) return this._conclude(proposal, HEAL_STATUS.BREAKS_RULE, `${REASON.RULE} ${broken.join('; ')}`);
    return this._propose(proposal, {
      diff, strategyUsed: candidate.strategyUsed, description: candidate.description, selectorFixed: candidate.selectorFixed,
    });
  }

  /** The test's other stale locators that the failed page settles by rule; none when they cannot be worked out. */
  private _siblingEdits(failure: FinalFailure, specSource: string, body: string, already: PageObjectEdit[]): PageObjectEdit[] {
    try {
      return siblingLocatorEdits({
        file: already[0].file, failure, specSource, body,
      }, this._deps, already);
    } catch (err: any) {
      this._deps.logger?.warn?.('Sibling locator heals failed', { tcKey: failure.tcKey, error: err.message });
      return [];
    }
  }

  /**
   * The heal of the page-object locator this failure names, worked out once per page object and locator however many
   * tests failed on it. Null when the failure names no locator, no imported page object holds it, or nothing the
   * failed page showed can replace it.
   */
  private async _locatorHeal(failure: FinalFailure, specSource: string, body: string): Promise<LocatorHeal | null> {
    const broken = failingLocator(failure.error.message);
    if (!broken || !failure.snapshotFile) return null;
    for (const file of pageObjectFiles(failure.specFile, specSource)) {
      const key = `${file}|${broken}`;
      if (!this._locatorHeals.has(key)) {
        this._locatorHeals.set(key, healPageObjectLocator({
          file, broken, failure, specSource, body,
        }, this._deps, this._limiter).catch((err: Error) => {
          this._deps.logger?.warn?.('Locator heal failed', { file, locator: broken, error: err.message });
          return null;
        }));
      }
      // eslint-disable-next-line no-await-in-loop -- a spec imports one page object, seldom two
      const heal = await this._locatorHeals.get(key);
      if (heal) return heal;
    }
    return null;
  }
}
