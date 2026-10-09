'use strict';

/**
 * @fileoverview The automation capability model: what a test case needs from the harness beyond the page's DOM, and
 * the lane a test case is routed to once those needs are compared with what the harness supports. Shared by Agents
 * 02 (tags the demand), 03 (routes before the gate) and 05 (publishes support, gates helpers and operations).
 */

/** @enum {string} Capabilities a test case can demand. UI_DOM is the default every UI test case has. */
export const CAPABILITY = Object.freeze({
  /** Locators, text, URL path, element state: what any browser test can observe. */
  UI_DOM: 'UI_DOM',
  /** Counting or inspecting the requests the page sends (read-only, no interception). */
  NETWORK_OBSERVE: 'NETWORK_OBSERVE',
  /** Shaping, delaying or failing a gateway response from inside the test (mocking). */
  NETWORK_SIMULATE: 'NETWORK_SIMULATE',
  /** Reading local or session storage, or cookies, by key. */
  STORAGE_READ: 'STORAGE_READ',
  /** A precondition that plants a stored value (an expired session, a remembered flag). */
  STORAGE_SEED: 'STORAGE_SEED',
  /** Time travel: expiry windows, "N days later". */
  CLOCK: 'CLOCK',
  /** A specific viewport size or breakpoint. */
  VIEWPORT: 'VIEWPORT',
  /** Keyboard focus traversal (Tab order, focus order). */
  KEYBOARD_NAV: 'KEYBOARD_NAV',
  /** A computed style: colour, cursor, decoration, layout measure. */
  CSS_STYLE: 'CSS_STYLE',
  /** A second tab, window or browser context. */
  MULTI_CONTEXT: 'MULTI_CONTEXT',
  /** The test case calls the API directly rather than driving the UI. */
  API_DIRECT: 'API_DIRECT',
  /** Mail delivery, SMS, file downloads: outside the browser page. */
  EXTERNAL: 'EXTERNAL',
  /** Backend-only facts: database rows, server logs, in-memory state. */
  UNOBSERVABLE: 'UNOBSERVABLE',
} as const);

export type Capability = typeof CAPABILITY[keyof typeof CAPABILITY];

export const CAPABILITIES: readonly Capability[] = Object.freeze(Object.values(CAPABILITY));

/** Where a demand was noticed. */
export type CapabilityDemandSource = 'LLM' | 'RULE' | 'EVIDENCE' | 'HUMAN';

/** One capability a test case needs, with the wording or criterion that demands it. */
export interface CapabilityDemand {
  capability: Capability;
  /** 0 = precondition, 1.. = step; absent = the whole test case (criterion evidence). */
  stepIndex?: number;
  /** The wording or criterion ref that demanded it ("exactly one POST", "AC-5 is UI_SIMULATED"). */
  evidence: string;
  source: CapabilityDemandSource;
}

/** @enum {string} Lanes a reviewed test case is routed to. */
export const AUTOMATION_LANE = Object.freeze({
  UI: 'UI',
  API: 'API',
  MANUAL: 'MANUAL',
} as const);

export type AutomationLane = typeof AUTOMATION_LANE[keyof typeof AUTOMATION_LANE];

/** Agent 03's routing decision for one test case. */
export interface CapabilityVerdict {
  /** Union of every source; what routing used. */
  capabilities: Capability[];
  /** From Agent 02's @cap-* tags (empty on artifacts generated before the model existed). */
  llmDerived: Capability[];
  /** From the deterministic classifier. */
  ruleDerived: Capability[];
  unsupported: Capability[];
  lane: AutomationLane;
  /** Human-readable, shown at the gate and in the UI. */
  reason?: string;
  /** One line per capability one source saw and the other did not. */
  disagreement?: string[];
  classifierVersion: string;
}

const TAG_PREFIX = 'cap-';

/**
 * Feature-file tag for a capability: NETWORK_OBSERVE → "cap-network-observe" (written as @cap-network-observe).
 * @param {Capability} capability
 * @returns {string}
 */
export function capabilityTag(capability: Capability): string {
  return `${TAG_PREFIX}${capability.toLowerCase().replace(/_/g, '-')}`;
}

/**
 * Capability named by a feature-file tag, or null when the tag is not a capability tag or names an unknown one.
 * @param {string} tag - With or without the leading "@"
 * @returns {Capability | null}
 */
export function capabilityFromTag(tag: string): Capability | null {
  const bare = tag.replace(/^@/, '').toLowerCase();
  if (!bare.startsWith(TAG_PREFIX)) return null;
  const name = bare.slice(TAG_PREFIX.length).toUpperCase().replace(/-/g, '_');
  return CAPABILITIES.includes(name as Capability) ? (name as Capability) : null;
}

/**
 * Whether a string is a known capability.
 * @param {unknown} value
 * @returns {value is Capability}
 */
export function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && CAPABILITIES.includes(value as Capability);
}

/**
 * Capabilities of a test case as stored on it, defaulting to UI_DOM when nothing is recorded.
 * @param {{ capabilities?: unknown }} tc
 * @returns {Capability[]}
 */
export function storedCapabilities(tc: { capabilities?: unknown }): Capability[] {
  const stored = Array.isArray(tc.capabilities) ? tc.capabilities.filter(isCapability) : [];
  return stored.length > 0 ? uniqueCapabilities(stored) : [CAPABILITY.UI_DOM];
}

/**
 * Deduplicated capabilities in model order, UI_DOM always first.
 * @param {Capability[]} capabilities
 * @returns {Capability[]}
 */
export function uniqueCapabilities(capabilities: readonly Capability[]): Capability[] {
  const set = new Set<Capability>(capabilities);
  set.add(CAPABILITY.UI_DOM);
  return CAPABILITIES.filter((c) => set.has(c));
}
