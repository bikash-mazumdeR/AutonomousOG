'use strict';

/**
 * @fileoverview Types of the healing engine.
 */

import { HealingMatch } from '../project-memory/healingMemory';
import { HealStatus } from './constants';

/** A test whose last attempt failed: everything the engine needs to try to heal it. */
export interface FinalFailure {
  tcKey: string | null;
  title: string;
  /** Absolute path of the spec file the test lives in. */
  specFile: string;
  /** Browser project the test failed in. */
  project?: string | null;
  error: { message: string; stack?: string };
  /** File holding the page as it stood when the test failed (Playwright's error-context attachment), when there is one. */
  snapshotFile?: string | null;
}

/** A named container a locator looks inside: `getByRole('dialog', { name: 'Assign lead', exact: true })`. */
export interface LocatorScope {
  role: string;
  name: string;
}

/**
 * A locator the healer can check against a page snapshot: by role and accessible name, or by text — on the whole page,
 * or inside one named container when the page holds several elements that read alike.
 */
export type ParsedLocator =
  | { kind: 'role'; role: string; name?: string; exact: boolean; within?: LocatorScope }
  | { kind: 'text'; text: string; exact: boolean; within?: LocatorScope };

/** One changed locator of a page object: the expression a getter returns, before and after. */
export interface PageObjectEdit {
  /** Absolute path of the page-object file. */
  file: string;
  /** Name of the getter. */
  member: string;
  before: string;
  after: string;
}

/** One message of a model conversation. */
export interface HealChatMessage {
  role: 'system' | 'user';
  content: string;
}

/** The model call, injected so the engine runs without the LLM client. */
export type HealChatFn = (messages: HealChatMessage[], options: { maxTokens: number; temperature: number }) => Promise<string>;

/** What the engine reads from project memory. */
export interface HealMemory {
  /** Confirmed heals of failures that resemble this one. */
  findSimilarHealings(errorMessage: string, limit: number): Promise<HealingMatch[]>;
  /** Broken selector → the replacement an earlier heal confirmed. */
  knownSelectors: Record<string, string>;
}

/** Everything the engine depends on. */
export interface HealDeps {
  chat: HealChatFn;
  memory: HealMemory;
  /** Reads a file as UTF-8; throws when it cannot. */
  readFile: (file: string) => string;
  /** Healing skill text sent as the system prompt. */
  skill: string;
  logger?: { info?: (...args: any[]) => void; warn?: (...args: any[]) => void };
}

/** The proposed, applied or rejected heal of one test. */
export interface HealProposal {
  tcKey: string;
  title: string;
  /** Absolute path of the spec file. */
  specFile: string;
  /** Browser projects the test failed in. */
  projects: string[];
  status: HealStatus;
  /** Why the test was not healed, for every status but PROPOSED, APPLIED and VERIFIED. */
  reason?: string;
  strategyUsed?: string;
  description?: string;
  /** Failure message of the test before the heal. */
  errorMessage: string;
  selectorFixed?: { broken: string; healed: string };
  /** The test body before and after the heal, when the heal changes the body. */
  diff?: { before: string; after: string };
  /** Page-object locators the heal changes. Tests that failed on the same locator share one edit. */
  pageObjectEdits?: PageObjectEdit[];
}

/** What a strategy returns: the replacement body and how it was reached. */
export interface HealCandidate {
  after: string;
  strategyUsed: string;
  description: string;
  selectorFixed?: { broken: string; healed: string };
}
