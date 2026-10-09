'use strict';

/**
 * @fileoverview Shared automation-readiness vocabulary: what automation can be missing, the test case facts the rules
 * inspect, and when (test case review or automation generation) a rule applies. Used by Agent 03 and Agent 05 alike.
 */

import { BrowserTarget } from './browserTargets';

/** Kinds of information automation can be missing. */
export const MISSING_KINDS = Object.freeze([
  'LOCATOR', 'STATE', 'DATA', 'ENDPOINT', 'AUTH', 'EXPECTED_RESULT', 'SLA', 'AUT_UNREACHABLE', 'UNASSERTABLE', 'PRECONDITION', 'BROWSER',
] as const);

export type MissingKind = typeof MISSING_KINDS[number];

/** @enum {string} When a readiness rule applies. */
export const READINESS_PHASE = Object.freeze({
  /** Agent 03 test case review — before test data and automation exist. */
  REVIEW: 'REVIEW',
  /** Agent 05 automation generation. */
  GENERATION: 'GENERATION',
} as const);

export type ReadinessPhase = typeof READINESS_PHASE[keyof typeof READINESS_PHASE];

/** A piece of information required before automation can proceed. */
export interface MissingItem {
  kind: MissingKind;
  detail: string;
  /** Rule that found the gap; routes the question to the stage that owns the answer. */
  ruleId?: string;
  stepIndex?: number;
  /** The exact expected-result line or step action the gap is about (answers replace it). */
  subject?: string;
  /**
   * The names the test case gives for what could not be found — a button, a field, a heading — each exactly as a
   * step writes it. They make the gap something that can be looked up, in the application or by a person.
   */
  names?: string[];
  /** What would close the gap without a human, when code knows it. */
  fixHint?: FixHint;
}

/** @enum {string} Kinds of automatic fix a gap can carry. */
export const FIX_HINT_KIND = Object.freeze({
  DATA: 'DATA', WORDING: 'WORDING', LOCATOR: 'LOCATOR', CAPABILITY: 'CAPABILITY', MANUAL: 'MANUAL', ENV: 'ENV', RERUN: 'RERUN',
} as const);

export type FixHintKind = typeof FIX_HINT_KIND[keyof typeof FIX_HINT_KIND];

/** Machine-readable hint about how a readiness gap can be closed. */
export interface FixHint {
  kind: FixHintKind;
  /** The data token the fix concerns, e.g. "{{invalidPassword}}". */
  binding?: string;
  /** True when a stage can produce the value without asking anyone. */
  generatable: boolean;
  /** The value to apply when it is already known (an observed href, a path discovery verified). */
  value?: unknown;
  /** Which stage or mechanism produces the value. */
  source?: 'agent04' | 'discovery' | 'harness';
  /** Plain-language suggestion shown at the gate. */
  suggestion?: string;
  /** Test cases the same fix would unblock. */
  affectedTcKeys?: string[];
}

/** Automation mode of a test case. */
export type ReadinessMode = 'UI' | 'API' | 'K6';

/** Environment facts the rules need. */
export interface ReadinessContext {
  mode: ReadinessMode;
  baseURL: string | null;
  baseUrlEnv: string;
  authStrategy: string;
  apiAuthHeaderEnv?: string;
  thresholdEnv?: string;
  /** Browser engines the AUT profile runs; unknown during test case review. */
  browsers?: readonly string[];
  /** Defaults to GENERATION. */
  phase?: ReadinessPhase;
  /**
   * Capabilities the harness supports (core/capabilities CAPABILITY values, e.g. "STORAGE_READ", "NETWORK_OBSERVE").
   * An expected result whose only unsupported-looking subject is a supported capability is assertable after all.
   * Agent 03 and Agent 05 pass the keys of SUPPORTED_CAPABILITIES; without it the rules assume the DOM alone.
   */
  supportedCapabilities?: readonly string[];
}

/** How a step's data token is supplied at runtime. */
export interface ReadinessBinding {
  token: string;
  fixtureKey?: string;
  envVar?: string;
  unresolved?: boolean;
}

/** One step as the rules see it. */
export interface ReadinessStep {
  index: number;
  action: string;
  expected: string[];
  testData: string;
  data: ReadinessBinding[];
}

/** The test case facts the rules inspect. */
export interface ReadinessInput {
  precondition: string;
  steps: ReadinessStep[];
  api?: {
    method: string;
    endpoint: string;
    expectedStatusCode: number;
    requestBodyUnresolved?: boolean;
  };
  performance?: { scenario: string; targetEndpoint: string; slaText?: string };
  /** Browsers the test case explicitly names. */
  targetBrowsers?: BrowserTarget[];
}
