'use strict';

/**
 * @fileoverview The auth probe: once per feature (and at most once a day), discovery performs one sign-in that cannot
 * succeed — an identifier that matches no account, under a reserved domain, with a throwaway password — so the
 * application's sign-in failure state is verified like any other: the alert it shows, the request it sends, what
 * dismisses the alert, and how the password-visibility and remember-me controls can be reached. Nothing is simulated:
 * the application answers for real. The probe never types the real account's identifier, and the two values it
 * types are bound as non-secret fixture values, never written into the page map.
 */

import * as crypto from 'crypto';
import { DISCOVERY_SETTINGS, ELEMENT_OP, PROBE_FIXTURE_KEYS, PROBE_IDENTIFIER_DOMAIN, PROBE_VALUE_PREFIX } from '../constants';
import { ResolvedAutProfile } from '../../../core/aut/AutProfile';
import { awaitSignInForm, SignInControls } from './authBootstrap';
import { DiscoverySession, PerformResult } from './domDiscovery';
import {
  FailedSignInRecord, FlowAction, PageElement, PageMap, PageState, uniqueName,
} from './pageMap';
import { captureAndMerge, goToSignInEntry } from './sessionSteps';

/** Why the probe did not run, or that it did. */
export interface AuthProbeOutcome {
  status: 'probed' | 'skipped' | 'interrupted';
  reason?: string;
}

/** Inputs of the probe. */
export interface AuthProbeParams {
  session: DiscoverySession;
  map: PageMap;
  profile: Pick<ResolvedAutProfile, 'auth' | 'discovery'>;
  /** Extended in place with the two probe values under PROBE_FIXTURE_KEYS. */
  fixtureValues: Record<string, unknown>;
  logger?: any;
  /** Run the probe again whatever the age of its record (--reprobe). */
  reprobe?: boolean;
  /** Clock, for tests. */
  now?: () => number;
}

/** Profile flag that turns real failed sign-ins off (auth.allowInvalidSignIns, default true). */
interface InvalidSignInPolicy {
  allowInvalidSignIns?: boolean;
}

/** Banner text that says the application is rate limiting sign-ins: an interruption, not a finding. */
const RATE_LIMIT_TEXT = /too many (?:attempts|requests|tries)|rate limit|try again (?:later|in)/i;

/** Accessible name of a control that shows or hides the password. */
const PASSWORD_TOGGLE_NAME = /\b(?:show|hide|reveal|toggle)\b.*\bpassword\b|\bpassword\b.*\b(?:visib|show|hide)/i;

/** A role=alert element, by role or by a declared selector that names the role. */
const ALERT_SELECTOR = /role=["']?alert/i;

/** Attribute the probe records on the alert when a keystroke in the form dismissed it. */
const DISMISSED_BY_ATTRIBUTE = 'dismissedBy';
const DISMISSED_BY_KEYSTROKE = 'keystroke';
/** The key the probe types to see whether the alert goes away. */
const DISMISS_KEY = 'a';

/**
 * The two values the probe types for a seed: "aria_probe_<seed>@example.invalid" and "aria_probe_<seed>".
 * @param {string} seed
 * @returns {{ identifier: string, password: string }}
 */
export function probeValues(seed: string): { identifier: string; password: string } {
  return { identifier: `${PROBE_VALUE_PREFIX}${seed}@${PROBE_IDENTIFIER_DOMAIN}`, password: `${PROBE_VALUE_PREFIX}${seed}` };
}

/**
 * Whether the map's probe record is younger than the TTL.
 * @param {PageMap} map
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function probeIsFresh(map: PageMap, nowMs: number = Date.now()): boolean {
  const capturedAt = Date.parse(map.auth?.probe?.capturedAt || '');
  return Number.isFinite(capturedAt) && nowMs - capturedAt < DISCOVERY_SETTINGS.PROBE_TTL_MS;
}

/**
 * Binds fresh probe values as fixtures. Done on every run of a form-authenticated feature, probed or not: the values
 * match no account whatever the seed, and the generated failed sign-in reads them from the fixture file.
 * @param {Record<string, unknown>} fixtureValues - Extended in place
 * @returns {{ identifier: string, password: string }}
 */
export function bindProbeFixtures(fixtureValues: Record<string, unknown>): { identifier: string; password: string } {
  const values = probeValues(crypto.randomBytes(4).toString('hex'));
  fixtureValues[PROBE_FIXTURE_KEYS.IDENTIFIER] = values.identifier;
  fixtureValues[PROBE_FIXTURE_KEYS.PASSWORD] = values.password;
  return values;
}

/** The failed sign-in as a record the page object can perform: the three actions and the fixture keys they read. */
function failedSignInRecord(login: PageState, controls: SignInControls, reached: PageState): FailedSignInRecord {
  const actions: FlowAction[] = [
    {
      element: controls.identifierField.name, op: ELEMENT_OP.FILL, param: PROBE_FIXTURE_KEYS.IDENTIFIER, state: login.name,
    },
    {
      element: controls.passwordField.name, op: ELEMENT_OP.FILL, param: PROBE_FIXTURE_KEYS.PASSWORD, state: login.name,
    },
    { element: controls.submit.name, op: ELEMENT_OP.CLICK, state: login.name },
  ];
  return {
    state: login.name, actions, identifierFixtureKey: PROBE_FIXTURE_KEYS.IDENTIFIER, passwordFixtureKey: PROBE_FIXTURE_KEYS.PASSWORD, reachedState: reached.name,
  };
}

/** The alert elements of a state: by role, or by a declared selector naming the role. */
function alertElements(state: PageState): PageElement[] {
  return state.elements.filter((element) => element.role === 'alert' || (element.strategy === 'css' && ALERT_SELECTOR.test(element.args[0] || '')));
}

/** Records on the map's copy of an element how discovery reached it, and adds the label surrogate when one was clicked. */
function recordVia(map: PageMap, stateName: string, element: PageElement, result: PerformResult): void {
  const state = map.states.find((candidate) => candidate.name === stateName);
  const stored = state?.elements.find((candidate) => candidate.name === element.name);
  if (!state || !stored) return;
  stored.via = result.via;
  if (result.surrogate && !state.elements.some((candidate) => candidate.args[0] === result.surrogate?.args[0] && candidate.strategy === 'text')) {
    const name = uniqueName(result.surrogate.name, new Set(state.elements.map((candidate) => candidate.name)));
    state.elements.push({ ...result.surrogate, name, ...(map.lastRunId ? { lastSeen: map.lastRunId } : {}) });
  }
}

/** Exercises the password-visibility and remember-me controls so the map records how each can be reached. */
async function exerciseToggles(session: DiscoverySession, map: PageMap, state: PageState, logger?: any): Promise<void> {
  const toggle = state.elements.find((element) => element.role === 'button' && PASSWORD_TOGGLE_NAME.test(element.accessibleName || ''));
  const rememberMe = state.elements.find((element) => element.role === 'checkbox' || element.inputType === 'checkbox');
  for (const [element, op] of [[toggle, ELEMENT_OP.CLICK], [rememberMe, ELEMENT_OP.CHECK]] as Array<[PageElement | undefined, string]>) {
    if (!element) continue;
    try {
      // eslint-disable-next-line no-await-in-loop -- one control at a time against the live page
      const result = await session.perform(element, op);
      recordVia(map, state.name, element, result);
      if (result.via !== 'direct') logger?.info?.('Auth probe reached a control through a fallback', { element: element.name, via: result.via });
    } catch (err: any) {
      logger?.warn?.('Auth probe could not exercise a control', { element: element.name, error: String(err.message).split('\n')[0] });
    }
  }
}

/** Types one character into the identifier field and records on the alert whether that dismissed it. */
async function checkAlertDismissal(session: DiscoverySession, map: PageMap, reached: PageState, identifier: PageElement): Promise<void> {
  const alerts = alertElements(reached);
  if (alerts.length === 0) return;
  await session.perform(identifier, ELEMENT_OP.PRESS, DISMISS_KEY);
  const deadline = Date.now() + DISCOVERY_SETTINGS.ALERT_DISMISS_WAIT_MS;
  let dismissed = false;
  while (!dismissed && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop -- polled until the alert is gone or the budget runs out
    dismissed = (await session.page.getByRole('alert').count().catch(() => 1)) === 0;
    // eslint-disable-next-line no-await-in-loop
    if (!dismissed) await session.page.waitForTimeout(DISCOVERY_SETTINGS.NOTIFICATION_POLL_MS);
  }
  if (!dismissed) return;
  const state = map.states.find((candidate) => candidate.name === reached.name);
  alerts.forEach((alert) => {
    const stored = state?.elements.find((candidate) => candidate.name === alert.name);
    if (stored) stored.observed = { attributes: { ...(stored.observed?.attributes || {}), [DISMISSED_BY_ATTRIBUTE]: DISMISSED_BY_KEYSTROKE } };
  });
}

/** Why the probe must not run now, or undefined when it may. */
function skipReason(params: AuthProbeParams): string | undefined {
  const { profile, map } = params;
  if (profile.auth.strategy !== 'form') return `auth.strategy is "${profile.auth.strategy}", not "form"`;
  if ((profile.auth as InvalidSignInPolicy).allowInvalidSignIns === false) return 'auth.allowInvalidSignIns is false';
  if (!map.auth) return 'no sign-in has been recorded for this feature yet';
  if (!params.reprobe && probeIsFresh(map, (params.now || Date.now)())) return `the probe record of ${map.auth.probe?.capturedAt} is younger than 24 h (pass --reprobe to repeat it)`;
  return undefined;
}

/** The live-region texts the failed sign-in raised, as far as the capture saw them. */
function rateLimitedText(texts: string[]): string | undefined {
  return texts.find((text) => RATE_LIMIT_TEXT.test(text));
}

/**
 * Runs the probe when it is due. The session ends signed out on the sign-in page, so the caller must sign in again
 * for anything that needs a session. A rate-limit answer (HTTP 429 or a "too many attempts" banner) interrupts the
 * probe without recording it, so the next run repeats it.
 * @param {AuthProbeParams} params
 * @returns {Promise<AuthProbeOutcome>}
 */
export async function runAuthProbe(params: AuthProbeParams): Promise<AuthProbeOutcome> {
  const {
    session, map, profile, logger,
  } = params;
  const reason = skipReason(params);
  if (profile.auth.strategy === 'form' && (map.auth?.probe?.failedSignIn || !reason)) bindProbeFixtures(params.fixtureValues);
  if (reason) return { status: 'skipped', reason };
  const values = probeValues(String(params.fixtureValues[PROBE_FIXTURE_KEYS.PASSWORD]).slice(PROBE_VALUE_PREFIX.length));
  await session.reset();
  const entry = await goToSignInEntry(session, map, profile.discovery.entryPaths);
  if (!entry) return { status: 'skipped', reason: 'no entry state holds the sign-in form' };
  const first = await captureAndMerge(session, map, entry.entryPath, false, { observeAttributes: true });
  const { state: login, controls } = await awaitSignInForm(first, {
    recapture: () => captureAndMerge(session, map, entry.entryPath, false, { observeAttributes: true }),
    budgetMs: DISCOVERY_SETTINGS.NAVIGATION_TIMEOUT_MS,
    pollMs: DISCOVERY_SETTINGS.SIGN_IN_FORM_POLL_MS,
  });
  if (!controls) return { status: 'skipped', reason: `state "${login.name}" holds no sign-in form` };
  session.takeRateLimited();
  await session.perform(controls.identifierField, ELEMENT_OP.FILL, values.identifier);
  await session.perform(controls.passwordField, ELEMENT_OP.FILL, values.password);
  await session.perform(controls.submit, ELEMENT_OP.CLICK);
  const reached = await captureAndMerge(session, map, undefined, false, { observeAttributes: true });
  const banner = rateLimitedText(session.takeLiveTexts());
  if (session.takeRateLimited() || banner) {
    return { status: 'interrupted', reason: banner ? `the application answered "${banner}"` : 'the application answered 429 Too Many Requests' };
  }
  // A sign-in with values that match no account must fail; one that signed in is not a failed sign-in to record
  if (reached.authPhase === 'signedIn' || reached.name === map.auth?.signedInState) {
    logger?.warn?.('Auth probe: the application accepted a sign-in with values that match no account; no failed sign-in recorded', { reached: reached.name });
    return { status: 'skipped', reason: `the application signed the probe in (reached ${reached.name})` };
  }
  if (map.auth) map.auth.probe = { capturedAt: new Date((params.now || Date.now)()).toISOString(), failedSignIn: failedSignInRecord(login, controls, reached) };
  logger?.info?.('Auth probe recorded the failed sign-in', { from: login.name, reached: reached.name, alert: Boolean(reached.variant?.alert) });
  await checkAlertDismissal(session, map, reached, controls.identifierField).catch((err: any) => logger?.warn?.('Auth probe could not check what dismisses the alert', { error: String(err.message).split('\n')[0] }));
  await exerciseToggles(session, map, login, logger);
  return { status: 'probed' };
}
