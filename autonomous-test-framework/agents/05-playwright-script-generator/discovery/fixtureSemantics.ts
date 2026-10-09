'use strict';

/**
 * @fileoverview Checks that a bound address means what the step says. A token or step that calls an address
 * protected, authenticated, private, secure, a deep link or a dashboard promises an address the application guards:
 * opened without a session, it must land on the sign-in form (or show it), and it must not be the sign-in page
 * itself. An address that breaks the promise is reported as a data gap with the fix discovery already knows — the
 * address of a state it verified signed in.
 */

import { MissingItem } from '../../../core/readiness/readinessTypes';
import { READINESS_RULE } from '../../../core/readiness/readinessConstants';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { BoundAddress } from './boundAddresses';
import { DiscoverySession } from './domDiscovery';
import { PageMap, PageState, loginEntryPathOf } from './pageMap';
import { captureAndMerge } from './sessionSteps';

/** Wording that promises an address requiring a session. */
export const PROTECTED_WORDS = /protect|authenticat|private|secure|deep[- ]?link|dashboard/i;

/** A bound address that promises protection, and the test cases that bind it. */
export interface ProtectedAddress extends BoundAddress {
  tcKeys: string[];
  /** The token name or the step text that made the promise. */
  wording: string;
}

/** Inputs of the check. */
export interface FixtureSemanticsParams {
  session: DiscoverySession;
  map: PageMap;
  testCases: AutomationTestCase[];
  addresses: BoundAddress[];
  baseURL: string;
  entryPaths: string[];
  logger?: any;
}

/**
 * The bound addresses whose token name or step wording promises protection, with the test cases that bind them.
 * @param {AutomationTestCase[]} testCases
 * @param {BoundAddress[]} addresses
 * @returns {ProtectedAddress[]}
 */
export function protectedAddresses(testCases: AutomationTestCase[], addresses: BoundAddress[]): ProtectedAddress[] {
  return addresses.flatMap((address) => {
    const users: string[] = [];
    let wording = PROTECTED_WORDS.test(address.token) ? address.token : '';
    for (const tc of testCases) {
      for (const step of tc.steps) {
        if (!step.data.some((binding) => binding.token === address.token)) continue;
        users.push(tc.tcKey);
        const text = `${step.action} ${step.testData}`;
        if (!wording && PROTECTED_WORDS.test(text)) wording = step.action;
      }
    }
    return wording && users.length > 0 ? [{ ...address, tcKeys: [...new Set(users)], wording }] : [];
  });
}

/** The address of a state discovery verified signed in (the recorded signed-in state first), as the fix value. */
function signedInAddress(map: PageMap, baseURL: string): string | undefined {
  const recorded = map.states.find((state) => state.name === map.auth?.signedInState && !state.overlay);
  const state = recorded || map.states.find((candidate) => candidate.authPhase === 'signedIn' && !candidate.overlay);
  return state ? new URL(state.urlPath, baseURL).toString() : undefined;
}

/** The gap for an address that breaks its promise. */
function mismatchItem(address: ProtectedAddress, landed: PageState | undefined, loginEntryPath: string | undefined, map: PageMap, baseURL: string): MissingItem {
  const isLogin = address.urlPath === loginEntryPath;
  const problem = isLogin
    ? `is the sign-in page itself (${address.urlPath}), not an address that requires authentication`
    : `opened without a session shows ${landed ? `the ${landed.name} state at ${landed.urlPath}` : 'a page'} that is neither the sign-in form nor a redirect to it, so nothing guards it`;
  const value = signedInAddress(map, baseURL);
  return {
    kind: 'DATA',
    ruleId: READINESS_RULE.FIXTURE_SEMANTIC_MISMATCH,
    subject: address.token,
    detail: `${address.token} is bound to an address that ${problem}. The step calls it protected ("${address.wording}"): a protected address is one the `
      + `application sends to the sign-in form when there is no session${value ? `, for example ${value}` : ''}.`,
    fixHint: {
      kind: 'DATA', binding: address.token, generatable: Boolean(value), source: 'discovery', ...(value ? { value } : {}), affectedTcKeys: address.tcKeys,
    },
  };
}

/**
 * Opens each protected address in a fresh, signed-out context and reports the ones that break their promise. The
 * session is left signed out.
 * @param {FixtureSemanticsParams} params
 * @returns {Promise<Map<string, MissingItem[]>>} Gaps by test case key
 */
export async function checkFixtureSemantics(params: FixtureSemanticsParams): Promise<Map<string, MissingItem[]>> {
  const issues = new Map<string, MissingItem[]>();
  const candidates = protectedAddresses(params.testCases, params.addresses);
  if (candidates.length === 0) return issues;
  const loginEntryPath = loginEntryPathOf(params.map, params.entryPaths);
  for (const address of candidates) {
    let landed: PageState | undefined;
    try {
      // eslint-disable-next-line no-await-in-loop -- one browser page, sequential navigation
      await params.session.reset();
      // eslint-disable-next-line no-await-in-loop
      await params.session.goto(address.urlPath);
      // eslint-disable-next-line no-await-in-loop
      landed = await captureAndMerge(params.session, params.map);
    } catch (err: any) {
      params.logger?.warn?.('A protected address could not be opened signed out', { token: address.token, error: String(err.message).split('\n')[0] });
      continue;
    }
    const guarded = address.urlPath !== loginEntryPath && landed.authPhase === 'signedOut';
    if (guarded) continue;
    const item = mismatchItem(address, landed, loginEntryPath, params.map, params.baseURL);
    address.tcKeys.forEach((tcKey) => issues.set(tcKey, [...(issues.get(tcKey) || []), item]));
    params.logger?.warn?.('A bound address does not mean what the step says', { token: address.token, urlPath: address.urlPath, landedOn: landed.name });
  }
  return issues;
}
