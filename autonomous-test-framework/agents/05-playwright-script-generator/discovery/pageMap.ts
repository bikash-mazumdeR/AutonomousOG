'use strict';

/**
 * @fileoverview Page map — the persisted, reviewable record of verified page states and their unique
 * locators, produced by live DOM discovery. Element names are preserved across runs (matched by locator
 * signature) so generated page objects stay stable.
 */

import * as fs from 'fs';
import * as path from 'path';
import { findSignInControls } from './authBootstrap';

/**
 * `role` takes `[role, name]`, or `[role]` alone for a container (dialog, menu, landmark) the page holds exactly one of.
 * `css` is used only for locators the AUT profile declares (discovery.extraLocators), never inferred.
 * `env` takes `[ENV_VAR]`: the element whose text equals that environment variable's value — the account identifier
 * discovery signed in with. The page map, page object and tests hold the variable's name only, never its value.
 * `text` matches an element's whole text; `textContains` matches the element whose text contains the argument, for
 * copy that shares its element with other content ("31 items · Manage your items." holds "Manage your items.").
 */
export type LocatorStrategy = 'testId' | 'role' | 'label' | 'placeholder' | 'text' | 'textContains' | 'id' | 'css' | 'env';

/** A verified element (its locator resolved to exactly one element when discovered). */
export interface PageElement {
  name: string;
  strategy: LocatorStrategy;
  args: string[];
  tag: string;
  role?: string;
  accessibleName?: string;
  inputType?: string;
  /** What the element is, for profile-declared locators (shown in the page contract). */
  description?: string;
  /** Run id of the last discovery that saw this element in this state (v3; elements not seen in a full run are pruned). */
  lastSeen?: string;
  /** How discovery managed to act on it when a plain action failed: keyboard, its label, or force (discovery only). */
  via?: ActionVia;
  /** DOM attributes observed on the element (an allow-listed set: type, href, autocomplete, placeholder, role, alt…). */
  observed?: { attributes: Record<string, string> };
}

/** How an action was performed when the direct way failed. */
export type ActionVia = 'direct' | 'keyboard' | 'label' | 'force';

/** Whether a state is reachable only signed out, only signed in, or the application has no sessions. */
export type AuthPhase = 'signedOut' | 'signedIn' | 'unknown';

/** A transient variant of a state that shares its address and overlay: an alert is showing, a request is in flight. */
export interface StateVariant {
  alert?: true;
  submitting?: true;
}

/**
 * The modal overlay open in a state — a dialog or menu that swaps what the page shows without changing its URL.
 * Identified by role and accessible name, so "Log out?" and "Delete post?" at the same address are two states.
 */
export interface StateOverlay {
  role: string;
  name?: string;
}

/**
 * A discovered application state, keyed by URL path plus the overlay open in it. A single-page application keeps
 * one address while it opens menus and dialogs, so the URL alone would fold every such view into one state.
 */
export interface PageState {
  name: string;
  urlPath: string;
  entryPath?: string;
  overlay?: StateOverlay;
  elements: PageElement[];
  /** v3: part of the state key, so the signed-out and signed-in views of one address are two states. */
  authPhase?: AuthPhase;
  /** v3: part of the state key for alert / in-flight variants. */
  variant?: StateVariant;
  /** v3: short content signature (headings and landmarks) used to match a legacy state on migration. */
  signature?: string;
  /** v3: run id of the last discovery that captured this state (states not seen in a full run are pruned). */
  lastSeen?: string;
}

/** Current page map schema version (v3 adds auth phases, variants, provenance, observed requests and storage). */
export const PAGE_MAP_VERSION = 3 as const;

/** Versions loadPageMap reads; anything older than the current one is migrated in memory. */
const LOADABLE_VERSIONS: readonly number[] = Object.freeze([1, 2, PAGE_MAP_VERSION]);

/** Suffixes a state name takes for its auth phase and variant. */
export const STATE_NAME_SUFFIX = Object.freeze({ SIGNED_OUT: 'SignedOut', WITH_ALERT: 'WithAlert' } as const);

/** Share of a legacy state's elements a migrated piece must keep to inherit its name. */
const NAME_DONOR_MIN_OVERLAP = 0.5;

/** A request the application sent during discovery, recorded by shape only (never a body value or a token). */
export interface ObservedRequest {
  id: string;
  /** Member name rendered on the page object, e.g. "postAuthLoginRequest". */
  name: string;
  method: string;
  origin: string;
  /** Path with volatile segments (ids, uuids, long hex) replaced by an asterisk, e.g. /users/tenants/{asterisk}/levels. */
  pathPattern: string;
  pathSample: string;
  /** Top-level JSON body keys, when the body was JSON. */
  bodyKeys?: string[];
  authHeader?: 'bearer' | 'none';
  /** The action that caused it. */
  triggeredBy: { state: string; element?: string; op: string };
  count: number;
}

/** A storage key the application wrote during discovery (value kind only, never the value). */
export interface ObservedStorageKey {
  key: string;
  area: 'local' | 'session';
  valueKind: 'jwt' | 'json' | 'epochMs' | 'string';
  writtenAfter: { state: string; element?: string; op: string };
}

/** The failed sign-in discovery performed once with values that match no account, so the error state is known. */
export interface FailedSignInRecord {
  state: string;
  actions: FlowAction[];
  /** Fixture keys (non-secret) holding the two values the probe typed. */
  identifierFixtureKey: string;
  passwordFixtureKey: string;
  reachedState: string;
}

/** What the auth probe recorded beyond the sign-in itself. */
export interface AuthProbeRecord {
  capturedAt: string;
  failedSignIn?: FailedSignInRecord;
}

/** A verified sign-out: the actions that take a signed-in state to a signed-out one. */
export interface SignOutRecord {
  state: string;
  actions: FlowAction[];
  reachedState: string;
}

/** One action discovery performed, tagged with the state it ran in. */
export interface TraceAction {
  stepIndex: number;
  state: string;
  element?: string;
  op: string;
  value?: { binding?: string; literal?: string };
  /** `goto` only: the state whose address was requested. */
  target?: string;
  /** v3: how the action was performed when the direct way failed. */
  via?: ActionVia;
  /** v3 `pressKey`/`press`: the key name. */
  key?: string;
  /** v3 `setViewport`: the size set. */
  viewport?: { width: number; height: number };
  /** v3: the verified element that held focus after a `pressKey Tab`. */
  focused?: string;
  /** v3 precondition actions the harness performs itself: a verified sign-out or failed sign-in. */
  method?: 'signOut' | 'failSignIn';
}

/** Consecutive actions a test case performed in one state, and the state they led to. */
export interface TraceRun {
  state: string;
  actions: TraceAction[];
  reachedState: string;
}

/** What discovery verified while executing one test case's steps. */
export interface TestCaseTrace {
  tcKey: string;
  runs: TraceRun[];
  /** State the browser was in after each step's actions (step index → state name). */
  stateAfterStep: Record<number, string>;
  /** v3: live-region texts (alerts, status messages) captured after each step's actions. */
  verifiedTexts?: Record<number, string[]>;
  /** v3: verified element names in the order focus visited them during a step's Tab presses. */
  verifiedFocusOrder?: Record<number, string[]>;
}

/** One action of a verified flow; `param` names its value argument when the action takes one. */
export interface FlowAction {
  element?: string;
  op: string;
  param?: string;
  /** `goto` only: the state whose address is requested. */
  target?: string;
  /** The state the action runs in, when a record spans several states (a sign-out through a menu and a dialog). */
  state?: string;
}

/** An action run that several test cases performed identically during discovery. */
export interface VerifiedFlow {
  id: string;
  name: string;
  state: string;
  actions: FlowAction[];
  usedBy: string[];
}

/**
 * The sign-in discovery performed and verified against the application, recorded so the generated page object
 * can perform the same sign-in and reach the states behind the login form. Holds element names and environment
 * variable names only — never a credential value.
 */
export interface PageMapAuth {
  /** State holding the sign-in form (an entry state). */
  loginState: string;
  /** State the sign-in landed on. */
  signedInState: string;
  /** Names, in `loginState`, of the identifier field, the password field and the submit control. */
  identifier: string;
  password: string;
  submit: string;
  /** Environment variables the identifier and the password are read from. */
  identifierEnv: string;
  passwordEnv: string;
}

/** Page map for one feature. */
export interface PageMap {
  version: 1 | 2 | typeof PAGE_MAP_VERSION;
  featureId: string;
  testIdAttribute?: string;
  states: PageState[];
  traces?: TestCaseTrace[];
  flows?: VerifiedFlow[];
  auth?: PageMapAuth & { probe?: AuthProbeRecord; signOut?: SignOutRecord };
  /** v3: id of the discovery run that last wrote the map (element provenance is relative to it). */
  lastRunId?: string;
  /** v3: requests observed during discovery, rendered as endpoint members of the page object. */
  network?: ObservedRequest[];
  /** v3: storage keys the application wrote during discovery; extend the declared storage keys. */
  storage?: ObservedStorageKey[];
  /** v3: what the last schema migration did to the map (set by loadPageMap when it migrated a v1/v2 file). */
  migration?: PageMapMigration;
}

/** What migrating a legacy page map changed, so a scoped run knows which traces it must re-crawl. */
export interface PageMapMigration {
  fromVersion: number;
  /** Test cases whose stored trace referenced a state the migration dropped. */
  droppedTraces: string[];
  /** Legacy state names that were split into a signed-in and a signed-out state. */
  splitStates: string[];
}

/**
 * Creates an empty page map.
 * @param {string} featureId
 * @param {string} [testIdAttribute]
 * @returns {PageMap}
 */
export function emptyPageMap(featureId: string, testIdAttribute?: string): PageMap {
  return {
    version: PAGE_MAP_VERSION, featureId, testIdAttribute, states: [], traces: [], flows: [],
  };
}

/**
 * Loads a page map; returns null when missing, unreadable or for a different test-id attribute.
 * @param {string} file
 * @param {string} [testIdAttribute]
 * @returns {PageMap|null}
 */
export function loadPageMap(file: string, testIdAttribute?: string): PageMap | null {
  if (!fs.existsSync(file)) return null;
  try {
    const map = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!LOADABLE_VERSIONS.includes(map?.version) || !Array.isArray(map.states)) return null;
    if (map.testIdAttribute !== testIdAttribute) return null;
    const loaded: PageMap = {
      ...map,
      traces: Array.isArray(map.traces) ? map.traces : [],
      flows: Array.isArray(map.flows) ? map.flows : [],
    };
    return loaded.version === PAGE_MAP_VERSION ? loaded : migratePageMap(loaded);
  } catch {
    return null;
  }
}

/**
 * Saves a page map with stable formatting.
 * @param {string} file
 * @param {PageMap} map
 */
export function savePageMap(file: string, map: PageMap): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(map, null, 2)}\n`, 'utf-8');
}

/**
 * Identity of a locator (strategy + arguments).
 * @param {Pick<PageElement, 'strategy'|'args'>} element
 * @returns {string}
 */
export function locatorSignature(element: Pick<PageElement, 'strategy' | 'args'>): string {
  return `${element.strategy}:${JSON.stringify(element.args)}`;
}

/**
 * Returns `base`, or `base2`, `base3`… when taken.
 * @param {string} base
 * @param {Set<string>} taken
 * @returns {string}
 */
export function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  let counter = 2;
  while (taken.has(name)) {
    name = `${base}${counter}`;
    counter += 1;
  }
  return name;
}

/**
 * camelCase from words.
 * @param {string[]} words
 * @returns {string}
 */
export function toCamel(words: string[]): string {
  return words
    .map((word, idx) => {
      const lower = word.toLowerCase();
      return idx === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');
}

/**
 * PascalCase from an identifier.
 * @param {string} identifier
 * @returns {string}
 */
export function toPascal(identifier: string): string {
  return identifier.charAt(0).toUpperCase() + identifier.slice(1);
}

/** Words of a dialog title kept in a state name; the rest of a long title adds nothing to its identity. */
const OVERLAY_NAME_WORDS = 4;

/**
 * Human-readable overlay identity, e.g. `alertdialog "Log out?"` or `menu`.
 * @param {StateOverlay | undefined} overlay
 * @returns {string | undefined}
 */
export function overlayLabel(overlay: StateOverlay | undefined): string | undefined {
  if (!overlay) return undefined;
  return overlay.name ? `${overlay.role} "${overlay.name}"` : overlay.role;
}

/**
 * Label of a state variant ("alert", "submitting", "alert+submitting"); empty for the plain state.
 * @param {StateVariant | undefined} variant
 * @returns {string}
 */
export function variantLabel(variant: StateVariant | undefined): string {
  return [variant?.alert ? 'alert' : '', variant?.submitting ? 'submitting' : ''].filter(Boolean).join('+');
}

/**
 * Identity of a state: its URL path, the overlay open in it, its auth phase and its variant. Trailing empty parts
 * are left off, so a state with neither phase nor variant keeps the two-part key it had before v3 ("/|menu").
 * @param {Pick<PageState, 'urlPath' | 'overlay' | 'authPhase' | 'variant'>} state
 * @returns {string}
 */
export function stateKey(state: Pick<PageState, 'urlPath' | 'overlay' | 'authPhase' | 'variant'>): string {
  const parts = [state.urlPath, overlayLabel(state.overlay) || '', state.authPhase || '', variantLabel(state.variant)];
  while (parts.length > 2 && parts[parts.length - 1] === '') parts.pop();
  return parts.join('|');
}

/**
 * Suffix that names an overlay inside a state name. A dialog is named by its title ("Log out?" → "LogOutDialog");
 * a menu by its role alone, because a menu's accessible name is usually borrowed from its trigger — often the
 * signed-in user's initial or name, which must not become a state name.
 * @param {StateOverlay} overlay
 * @returns {string}
 */
function overlaySuffix(overlay: StateOverlay): string {
  const words = /dialog$/.test(overlay.role) && overlay.name
    ? overlay.name.split(/[^a-zA-Z0-9]+/).filter(Boolean).slice(0, OVERLAY_NAME_WORDS)
    : [];
  const kind = /dialog$/.test(overlay.role) ? 'Dialog' : toPascal(overlay.role);
  return `${toPascal(toCamel(words))}${kind}`;
}

/** What besides the address and the overlay names a state (v3). */
export interface StateNaming {
  authPhase?: AuthPhase;
  variant?: StateVariant;
  /** Path of the sign-in entry page: the signed-out state there is the login state and takes no suffix. */
  loginEntryPath?: string;
}

/**
 * State name from a URL path and the overlay open there ("/" → "start", "/account/settings.html" → "accountSettings",
 * "/" with the "Log out?" alertdialog open → "startLogOutDialog"). A signed-out state away from the sign-in entry
 * page is suffixed "SignedOut" ("startSignedOut"); an alert variant is suffixed "WithAlert" ("loginWithAlert").
 * @param {string} urlPath
 * @param {StateOverlay | undefined} overlay
 * @param {Set<string>} taken
 * @param {StateNaming} [naming]
 * @returns {string}
 */
export function stateNameFor(urlPath: string, overlay: StateOverlay | undefined, taken: Set<string>, naming: StateNaming = {}): string {
  const words = urlPath.replace(/\.[a-z0-9]+$/i, '').split(/[^a-zA-Z0-9]+/).filter(Boolean);
  let base = words.length === 0 ? 'start' : toCamel(words);
  if (/^[0-9]/.test(base)) base = `page${toPascal(base)}`;
  if (naming.authPhase === 'signedOut' && naming.loginEntryPath !== undefined && urlPath !== naming.loginEntryPath) base += STATE_NAME_SUFFIX.SIGNED_OUT;
  if (overlay) base += overlaySuffix(overlay);
  if (naming.variant?.alert) base += STATE_NAME_SUFFIX.WITH_ALERT;
  return uniqueName(base, taken);
}

/**
 * State name from a URL path alone.
 * @param {string} urlPath
 * @param {Set<string>} taken
 * @returns {string}
 */
export function stateNameForPath(urlPath: string, taken: Set<string>): string {
  return stateNameFor(urlPath, undefined, taken);
}

/**
 * The known state a capture belongs to. The exact key first. A capture whose auth phase could not be told (a form
 * that had not mounted yet, a page with no landmark) belongs to the one known state at its address and overlay when
 * there is exactly one; a capture with a phase takes over a phase-less state at its address, which then gets the
 * phase. Two phased states at one address (signed in and signed out) are never folded.
 * @param {PageMap} map
 * @param {PageState} incoming
 * @returns {PageState | undefined}
 */
function matchingState(map: PageMap, incoming: PageState): PageState | undefined {
  const exact = map.states.find((state) => stateKey(state) === stateKey(incoming));
  if (exact) return exact;
  const sameAddress = map.states.filter((state) => stateKey({ ...state, authPhase: undefined }) === stateKey({ ...incoming, authPhase: undefined }));
  if (!incoming.authPhase) return sameAddress.length === 1 ? sameAddress[0] : undefined;
  const phaseless = sameAddress.filter((state) => !state.authPhase);
  if (phaseless.length !== 1) return undefined;
  phaseless[0].authPhase = incoming.authPhase;
  return phaseless[0];
}

/**
 * Merges a freshly captured state into the map. Existing elements keep their names; new elements are added
 * with unique names. States are matched by URL path, open overlay, auth phase and variant (see matchingState).
 * @param {PageMap} map
 * @param {PageState} incoming
 * @returns {PageState} The merged state stored in the map
 */
export function mergeState(map: PageMap, incoming: PageState): PageState {
  const runId = map.lastRunId;
  const stamp = (element: PageElement) => (runId ? { ...element, lastSeen: runId } : element);
  const existing = matchingState(map, incoming);
  if (!existing) {
    const fresh = { ...incoming, ...(runId ? { lastSeen: runId } : {}), elements: incoming.elements.map(stamp) };
    map.states.push(fresh);
    return fresh;
  }
  if (incoming.entryPath && !existing.entryPath) existing.entryPath = incoming.entryPath;
  if (runId) existing.lastSeen = runId;
  const bySignature = new Map(existing.elements.map((element) => [locatorSignature(element), element]));
  const taken = new Set(existing.elements.map((element) => element.name));
  for (const element of incoming.elements) {
    const signature = locatorSignature(element);
    const known = bySignature.get(signature);
    if (known) {
      if (runId) known.lastSeen = runId;
      // Provenance the live capture learned about a known element: how it was reached, what it shows
      if (element.via) known.via = element.via;
      if (element.observed) known.observed = element.observed;
      continue;
    }
    const name = uniqueName(element.name, taken);
    const added = stamp({ ...element, name });
    existing.elements.push(added);
    taken.add(name);
    bySignature.set(signature, added);
  }
  return existing;
}

// ─── Auth model: what a map says about sessions ──────────────────────────────────────────────────────────────────

/**
 * Signatures of the elements the signed-in state holds and the login state does not: the landmarks (a sidebar, a
 * user menu, a dashboard heading) whose presence tells a capture it is signed in. Empty until a sign-in was recorded.
 * @param {PageMap} map
 * @returns {Set<string>}
 */
export function authLandmarks(map: PageMap): Set<string> {
  if (!map.auth) return new Set();
  const login = map.states.find((state) => state.name === map.auth?.loginState);
  const signedIn = map.states.find((state) => state.name === map.auth?.signedInState);
  if (!signedIn) return new Set();
  const loginSignatures = new Set((login?.elements || []).map((element) => locatorSignature(element)));
  return new Set(signedIn.elements.map((element) => locatorSignature(element)).filter((signature) => !loginSignatures.has(signature)));
}

/**
 * Path of the sign-in entry page: the recorded login state's, else the first entry state holding a sign-in form, else
 * the first profile entry path. The signed-out state at this path is the login state and takes no "SignedOut" suffix.
 * @param {PageMap} map
 * @param {string[]} [entryPaths] - From the AUT profile
 * @returns {string | undefined}
 */
export function loginEntryPathOf(map: PageMap, entryPaths: string[] = []): string | undefined {
  const login = map.auth ? map.states.find((state) => state.name === map.auth?.loginState) : undefined;
  const withForm = login || map.states.find((state) => state.entryPath && !state.overlay && findSignInControls(state));
  return withForm?.urlPath ?? entryPaths[0];
}

/**
 * The auth phase a set of elements shows: a sign-in form means signed out; a signed-in landmark means signed in;
 * nothing of either means the elements do not say (undefined).
 * @param {PageElement[]} elements
 * @param {ReadonlySet<string>} landmarks - From authLandmarks
 * @returns {AuthPhase | undefined}
 */
export function authPhaseOf(elements: PageElement[], landmarks: ReadonlySet<string>): AuthPhase | undefined {
  if (findSignInControls({ name: '', urlPath: '', elements })) return 'signedOut';
  if (elements.some((element) => landmarks.has(locatorSignature(element)))) return 'signedIn';
  return undefined;
}

// ─── Migration of v1/v2 maps ────────────────────────────────────────────────────────────────────────────────────

/** A legacy state cut into its signed-in and signed-out pieces (one piece when the state belongs to one phase). */
interface MigratedPieces {
  legacy: PageState;
  pieces: PageState[];
}

function splitLegacyState(state: PageState, loginSignatures: ReadonlySet<string>, landmarks: ReadonlySet<string>): PageState[] {
  const hasForm = Boolean(findSignInControls(state));
  const hasLandmark = state.elements.some((element) => landmarks.has(locatorSignature(element)));
  if (hasForm && hasLandmark && loginSignatures.size > 0) {
    const signedOut = state.elements.filter((element) => loginSignatures.has(locatorSignature(element)));
    const signedIn = state.elements.filter((element) => !loginSignatures.has(locatorSignature(element)));
    return [{ ...state, authPhase: 'signedIn', elements: signedIn }, { ...state, authPhase: 'signedOut', elements: signedOut }];
  }
  if (hasForm) return [{ ...state, authPhase: 'signedOut' }];
  if (hasLandmark) return [{ ...state, authPhase: 'signedIn' }];
  return [{ ...state }];
}

/** An overlay belongs to the page under it: it takes the signed-in phase when that page has one. */
function overlayPhase(state: PageState, pieces: MigratedPieces[]): AuthPhase | undefined {
  const underneath = pieces.filter(({ legacy }) => !legacy.overlay && legacy.urlPath === state.urlPath).flatMap(({ pieces: p }) => p);
  return underneath.find((piece) => piece.authPhase === 'signedIn')?.authPhase ?? underneath[0]?.authPhase;
}

/** Names the pieces: the largest keeps the legacy name when it holds at least half of the legacy elements. */
function namePieces(group: MigratedPieces, taken: Set<string>, loginEntryPath: string | undefined): void {
  const { legacy, pieces } = group;
  const largest = [...pieces].sort((a, b) => b.elements.length - a.elements.length)[0];
  const donates = legacy.elements.length === 0 || largest.elements.length / legacy.elements.length >= NAME_DONOR_MIN_OVERLAP;
  for (const piece of pieces) {
    if (piece === largest && donates) {
      piece.name = legacy.name;
      continue;
    }
    piece.name = stateNameFor(piece.urlPath, piece.overlay, taken, { authPhase: piece.authPhase, variant: piece.variant, loginEntryPath });
    taken.add(piece.name);
  }
}

/** The piece of a legacy state that holds the element an action targets, so the action keeps pointing at it. */
function relocate(stateName: string, elementName: string | undefined, groups: Map<string, MigratedPieces>, names: Set<string>): string | undefined {
  const group = groups.get(stateName);
  if (!group) return names.has(stateName) ? stateName : undefined;
  if (!elementName) return names.has(stateName) ? stateName : group.pieces[0]?.name;
  return group.pieces.find((piece) => piece.elements.some((element) => element.name === elementName))?.name;
}

/** Re-points a trace at the migrated states; null when it references a state that is gone. */
function migrateTrace(trace: TestCaseTrace, groups: Map<string, MigratedPieces>, names: Set<string>): TestCaseTrace | null {
  const runs: TraceRun[] = [];
  for (const run of trace.runs) {
    const actions: TraceAction[] = [];
    for (const action of run.actions) {
      const state = relocate(action.state, action.element, groups, names);
      if (!state) return null;
      actions.push({ ...action, state });
    }
    const reachedState = relocate(run.reachedState, undefined, groups, names);
    const state = actions[0]?.state ?? relocate(run.state, undefined, groups, names);
    if (!reachedState || !state) return null;
    runs.push({ ...run, state, actions, reachedState });
  }
  const stateAfterStep: Record<number, string> = {};
  for (const [step, name] of Object.entries(trace.stateAfterStep || {})) {
    const state = relocate(name, undefined, groups, names);
    if (!state) return null;
    stateAfterStep[Number(step)] = state;
  }
  return { ...trace, runs, stateAfterStep };
}

/**
 * Migrates a v1/v2 map to v3. States are given an auth phase from what they hold: a sign-in form means signed out, a
 * landmark of the recorded signed-in state means signed in. A state holding both — one address captured signed out
 * and signed in over several runs — is split in two; the larger piece keeps the legacy name when it holds at least
 * half of the elements, the other is named for its phase. Every legacy name stays reserved. Traces are re-pointed at
 * the pieces that hold their elements; a trace that references a state no longer in the map is dropped and listed in
 * `migration.droppedTraces`, so the test case is crawled again.
 * @param {PageMap} map - A loaded v1/v2 map
 * @returns {PageMap}
 */
export function migratePageMap(map: PageMap): PageMap {
  const fromVersion = map.version;
  const loginEntryPath = loginEntryPathOf(map);
  const login = map.auth ? map.states.find((state) => state.name === map.auth?.loginState) : undefined;
  const loginSignatures = new Set((login?.elements || []).map((element) => locatorSignature(element)));
  const landmarks = authLandmarks(map);
  const taken = new Set(map.states.map((state) => state.name));
  const groups: MigratedPieces[] = map.states.filter((state) => !state.overlay).map((legacy) => ({ legacy, pieces: splitLegacyState(legacy, loginSignatures, landmarks) }));
  map.states.filter((state) => state.overlay).forEach((legacy) => {
    const authPhase = overlayPhase(legacy, groups);
    groups.push({ legacy, pieces: [{ ...legacy, ...(authPhase ? { authPhase } : {}) }] });
  });
  groups.forEach((group) => namePieces(group, taken, loginEntryPath));
  const byLegacy = new Map(groups.map((group) => [group.legacy.name, group]));
  const states = groups.flatMap((group) => group.pieces);
  const names = new Set(states.map((state) => state.name));
  const droppedTraces: string[] = [];
  const traces = (map.traces || []).flatMap((trace) => {
    const migrated = migrateTrace(trace, byLegacy, names);
    if (!migrated) droppedTraces.push(trace.tcKey);
    return migrated ? [migrated] : [];
  });
  return {
    ...map,
    version: PAGE_MAP_VERSION,
    states,
    traces,
    migration: { fromVersion, droppedTraces, splitStates: groups.filter((group) => group.pieces.length > 1).map((group) => group.legacy.name) },
  };
}

// ─── Provenance pruning ─────────────────────────────────────────────────────────────────────────────────────────

/** Element names each trace still references, by state, so pruning never removes what a kept trace performs. */
function referencedElements(map: PageMap): Map<string, Set<string>> {
  const referenced = new Map<string, Set<string>>();
  for (const action of (map.traces || []).flatMap((trace) => trace.runs.flatMap((run) => run.actions))) {
    if (!action.element) continue;
    const names = referenced.get(action.state) || new Set<string>();
    names.add(action.element);
    referenced.set(action.state, names);
  }
  for (const flow of map.flows || []) {
    const names = referenced.get(flow.state) || new Set<string>();
    flow.actions.forEach((action) => { if (action.element) names.add(action.element); });
    referenced.set(flow.state, names);
  }
  return referenced;
}

/** States the map's records still need: the sign-in, sign-out and probe states, and every state a kept trace names. */
function protectedStates(map: PageMap): Set<string> {
  const names = new Set<string>();
  const { auth } = map;
  [auth?.loginState, auth?.signedInState, auth?.signOut?.state, auth?.signOut?.reachedState, auth?.probe?.failedSignIn?.state, auth?.probe?.failedSignIn?.reachedState]
    .forEach((name) => { if (name) names.add(name); });
  for (const trace of map.traces || []) {
    trace.runs.forEach((run) => { names.add(run.state); names.add(run.reachedState); run.actions.forEach((action) => names.add(action.state)); });
    Object.values(trace.stateAfterStep || {}).forEach((name) => names.add(name));
  }
  return names;
}

/** What pruning removed. */
export interface PruneResult {
  droppedStates: string[];
  droppedElements: number;
}

/**
 * Removes what this run did not see. A full run drops every state and element not captured in it; a scoped run
 * (some test cases executed) prunes only the states it captured, since the others were not looked at. A state the
 * map's records still name — the sign-in, sign-out and probe states, the states of a kept trace — is kept whole when
 * the run did not capture it, and an element a kept trace or flow still performs is never pruned: the test case
 * built on it would otherwise lose its record. A sign-in record whose states are gone is dropped too.
 * @param {PageMap} map - Mutated in place; `lastRunId` identifies the run
 * @param {boolean} fullRun - Every test case was executed
 * @returns {PruneResult}
 */
export function prunePageMap(map: PageMap, fullRun: boolean): PruneResult {
  const runId = map.lastRunId;
  if (!runId || !map.states.some((state) => state.lastSeen === runId)) return { droppedStates: [], droppedElements: 0 };
  const referenced = referencedElements(map);
  const protectedNames = protectedStates(map);
  const droppedStates: string[] = [];
  let droppedElements = 0;
  map.states = map.states.filter((state) => {
    if (state.lastSeen !== runId && fullRun && !protectedNames.has(state.name)) {
      droppedStates.push(state.name);
      return false;
    }
    if (state.lastSeen !== runId) return true;
    const kept = referenced.get(state.name) || new Set<string>();
    const elements = state.elements.filter((element) => element.lastSeen === runId || kept.has(element.name));
    droppedElements += state.elements.length - elements.length;
    state.elements = elements;
    return true;
  });
  const names = new Set(map.states.map((state) => state.name));
  if (map.auth && (!names.has(map.auth.loginState) || !names.has(map.auth.signedInState))) delete map.auth;
  if (map.auth?.signOut && (!names.has(map.auth.signOut.state) || !names.has(map.auth.signOut.reachedState))) delete map.auth.signOut;
  if (map.auth?.probe?.failedSignIn && !names.has(map.auth.probe.failedSignIn.reachedState)) delete map.auth.probe;
  return { droppedStates, droppedElements };
}
