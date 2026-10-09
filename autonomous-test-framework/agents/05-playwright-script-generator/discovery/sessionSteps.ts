'use strict';

/**
 * @fileoverview The steps every caller that drives a discovery session shares: capturing a state into a page map,
 * opening an entry path, returning to the sign-in form and signing in. Feature discovery and the application survey
 * both use them, so there is one implementation of each.
 */

import { DISCOVERY_SETTINGS } from '../constants';
import { ResolvedAutProfile } from '../../../core/aut/AutProfile';
import { authenticateSession, findSignInControls } from './authBootstrap';
import { CaptureOptions, DiscoverySession } from './domDiscovery';
import {
  PageMap, PageState, authLandmarks, loginEntryPathOf, mergeState, locatorSignature,
} from './pageMap';
import { isTransientFailure } from './transientFailure';

/** Outcome of a sign-in: the state it landed on, or why it did not happen. */
export interface SignInOutcome {
  state?: PageState;
  reason?: string;
  /** The form never rendered, so nothing was submitted and the attempt may be repeated. */
  formAbsent?: boolean;
}

/**
 * Resolves after a delay.
 * @param {number} ms
 * @returns {Promise<void>}
 */
export const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * Captures the current state, merges it into the page map and returns it with only the elements seen now.
 * @param {DiscoverySession} session
 * @param {PageMap} map - Extended in place
 * @param {string} [entryPath] - Set when the state is reachable by direct navigation
 * @param {boolean} [reloadVerify] - Re-verify locators after a reload (entry states only)
 * @param {CaptureOptions} [options]
 * @returns {Promise<PageState>}
 */
export async function captureAndMerge(session: DiscoverySession, map: PageMap, entryPath?: string, reloadVerify = false, options: CaptureOptions = {}): Promise<PageState> {
  const live = await session.captureState(map.states, entryPath, reloadVerify, options);
  const merged = mergeState(map, live);
  session.setStateName(merged.name);
  const liveSignatures = new Set(live.elements.map((element) => locatorSignature(element)));
  return { ...merged, elements: merged.elements.filter((element) => liveSignatures.has(locatorSignature(element))) };
}

/**
 * Tells the session what the page map knows about sessions (signed-in landmarks, the sign-in entry path), so every
 * capture from here on carries its auth phase. Called once the map is loaded and again after a sign-in is recorded.
 * @param {DiscoverySession} session
 * @param {PageMap} map
 * @param {string[]} [entryPaths] - From the AUT profile
 */
export function applyAuthModel(session: DiscoverySession, map: PageMap, entryPaths: string[] = []): void {
  session.setAuthModel({ landmarks: authLandmarks(map), loginEntryPath: loginEntryPathOf(map, entryPaths) });
}

/**
 * Signs in and captures the state that follows, so the caller continues from an authenticated session.
 *
 * A failure to sign in is returned as a reason rather than raised: the caller decides what it means.
 *
 * The first sign-in that works is recorded on the page map: the page object renders it as `signIn()`,
 * which is the only way a generated test can reach a state behind the login form — credentials are
 * kept out of test data, so no test body can perform the sign-in itself.
 *
 * @param {DiscoverySession} session
 * @param {PageMap} map
 * @param {Pick<ResolvedAutProfile, 'auth'>} profile
 * @param {PageState} from - The verified entry state holding the sign-in form
 * @returns {Promise<SignInOutcome>}
 */
export async function signIn(
  session: DiscoverySession,
  map: PageMap,
  profile: Pick<ResolvedAutProfile, 'auth'>,
  from: PageState,
): Promise<SignInOutcome> {
  // A client-rendered form may mount after the entry capture; re-capture it rather than judge a partial state.
  const wait = {
    recapture: () => captureAndMerge(session, map, from.entryPath),
    budgetMs: DISCOVERY_SETTINGS.NAVIGATION_TIMEOUT_MS,
    pollMs: DISCOVERY_SETTINGS.SIGN_IN_FORM_POLL_MS,
  };
  const result = await authenticateSession(session, from, profile.auth.credentialEnvVars || {}, process.env, wait);
  if (!result.signedIn) return { reason: result.reason, formAbsent: result.formAbsent };
  // The states behind the form may show the account's identifier; discovery can now recognise it when they do.
  if (result.form) session.setAccountIdentifier({ envName: result.form.identifierEnv, value: process.env[result.form.identifierEnv] as string });
  // The sign-in left the form behind: the state it landed on is signed in even before any landmark is known
  const state = await captureAndMerge(session, map, undefined, false, { authPhase: 'signedIn' });
  if (!map.auth && result.form) {
    map.auth = { loginState: from.name, signedInState: state.name, ...result.form };
    applyAuthModel(session, map);
  }
  return { state };
}

/**
 * Returns the browser to the entry state a sign-in starts from, and returns that state.
 *
 * The entry paths are visited in turn, so the browser ends on the last one, which is often a page behind
 * the login form. Signing in there would wait out the whole navigation budget for a form that never renders.
 * An entry state that already holds the whole form is preferred. Otherwise the first entry path is used, as
 * each test case does when it signs in again, so a form that mounts late still gets its wait.
 * @param {DiscoverySession} session
 * @param {PageMap} map
 * @param {string[]} entryPaths - From the AUT profile
 * @returns {Promise<PageState | undefined>}
 */
export async function goToSignInEntry(session: DiscoverySession, map: PageMap, entryPaths: string[]): Promise<PageState | undefined> {
  const entryStates = map.states.filter((state) => state.entryPath && !state.overlay);
  const target = entryStates.find((state) => findSignInControls(state))
    || entryStates.find((state) => state.entryPath === entryPaths[0])
    || map.states[0];
  if (!target) return undefined;
  if (target.entryPath && session.currentPath() !== target.urlPath) await session.goto(target.entryPath);
  return target;
}

/**
 * Opens and captures one entry path, repeating a page load that was interrupted. The last failure is thrown: without
 * its entry pages the caller has nothing to work from.
 * @param {DiscoverySession} session
 * @param {PageMap} map - Extended in place
 * @param {string} entryPath
 * @param {any} [logger]
 * @returns {Promise<PageState>} The captured entry state
 */
export async function captureEntry(session: DiscoverySession, map: PageMap, entryPath: string, logger?: any): Promise<PageState> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop -- an attempt is repeated only after the previous one failed
      await session.goto(entryPath);
      // eslint-disable-next-line no-await-in-loop
      return await captureAndMerge(session, map, entryPath, true, { observeAttributes: true });
    } catch (err: any) {
      if (!isTransientFailure(err) || attempt >= DISCOVERY_SETTINGS.TRANSIENT_ATTEMPTS) throw err;
      logger?.warn?.('Entry page load interrupted; retrying', { entryPath, attempt, error: String(err.message).split('\n')[0] });
      // eslint-disable-next-line no-await-in-loop
      await pause(DISCOVERY_SETTINGS.TRANSIENT_RETRY_DELAY_MS * attempt);
    }
  }
}
