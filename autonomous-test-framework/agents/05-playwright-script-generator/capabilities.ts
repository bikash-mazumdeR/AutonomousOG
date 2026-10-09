'use strict';

/**
 * @fileoverview What Agent 05's harness supports, published for Agent 03 to route against. A capability listed here
 * has helpers in tests/helpers, delegates on BasePage, planner operations and validator allow-list entries; the
 * prompt-hygiene unit test checks each one is named in the Agent 05 skills so the claim stays honest.
 */

import {
  AUTOMATION_LANE, AutomationLane, CAPABILITY, Capability, uniqueCapabilities,
} from '../../core/capabilities/capabilities';

/** Lane each supported capability runs in. Anything absent is unsupported and routes to MANUAL. */
export const SUPPORTED_CAPABILITIES: ReadonlyMap<Capability, AutomationLane> = new Map<Capability, AutomationLane>([
  [CAPABILITY.UI_DOM, AUTOMATION_LANE.UI],
  [CAPABILITY.NETWORK_OBSERVE, AUTOMATION_LANE.UI],
  [CAPABILITY.STORAGE_READ, AUTOMATION_LANE.UI],
  [CAPABILITY.STORAGE_SEED, AUTOMATION_LANE.UI],
  [CAPABILITY.CLOCK, AUTOMATION_LANE.UI],
  [CAPABILITY.VIEWPORT, AUTOMATION_LANE.UI],
  [CAPABILITY.KEYBOARD_NAV, AUTOMATION_LANE.UI],
  [CAPABILITY.CSS_STYLE, AUTOMATION_LANE.UI],
  [CAPABILITY.MULTI_CONTEXT, AUTOMATION_LANE.UI],
  [CAPABILITY.API_DIRECT, AUTOMATION_LANE.API],
]);

/** Capabilities the harness deliberately does not support: mocking is never done inside a generated test. */
export const UNSUPPORTED_CAPABILITIES: readonly Capability[] = Object.freeze([
  CAPABILITY.NETWORK_SIMULATE, CAPABILITY.EXTERNAL, CAPABILITY.UNOBSERVABLE,
]);

/** Why each unsupported capability is unsupported, for gate messages. */
export const UNSUPPORTED_REASON: Readonly<Record<string, string>> = Object.freeze({
  [CAPABILITY.NETWORK_SIMULATE]: 'a generated test never mocks, delays or fails a gateway response (no-mocking rule)',
  [CAPABILITY.EXTERNAL]: 'mail, SMS and downloaded files are outside the browser page',
  [CAPABILITY.UNOBSERVABLE]: 'backend state, logs and in-memory facts are not visible to a browser test',
});

/** Result of comparing a test case's capabilities with the harness. */
export interface LaneDecision {
  lane: AutomationLane;
  unsupported: Capability[];
  /** Present when the lane is MANUAL: which capability and why. */
  reason?: string;
}

/**
 * Lane for a set of capabilities. MANUAL when any capability is unsupported; API when the test case calls the API
 * directly (and nothing is unsupported); UI otherwise.
 * @param {Capability[]} capabilities
 * @returns {LaneDecision}
 */
export function laneFor(capabilities: readonly Capability[]): LaneDecision {
  const all = uniqueCapabilities(capabilities);
  const unsupported = all.filter((c) => !SUPPORTED_CAPABILITIES.has(c));
  if (unsupported.length > 0) {
    const reason = unsupported.map((c) => `${c}: ${UNSUPPORTED_REASON[c] || 'not supported by the harness'}`).join('; ');
    return { lane: AUTOMATION_LANE.MANUAL, unsupported, reason: `Needs ${reason}` };
  }
  if (all.includes(CAPABILITY.API_DIRECT)) return { lane: AUTOMATION_LANE.API, unsupported: [] };
  return { lane: AUTOMATION_LANE.UI, unsupported: [] };
}

/**
 * Whether every capability is supported by the harness.
 * @param {Capability[]} capabilities
 * @returns {boolean}
 */
export function isSupported(capabilities: readonly Capability[]): boolean {
  return laneFor(capabilities).unsupported.length === 0;
}
