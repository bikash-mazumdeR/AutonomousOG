'use strict';

/**
 * @fileoverview Deterministic page-object renderer. Turns a verified page map into a TypeScript page object —
 * getters for verified locators, navigation methods for entry states, and action-only methods for flows that several
 * test cases performed identically during discovery — and the page contract the LLM is allowed to use.
 * No LLM is involved in choosing locators or flows.
 */

import {
  FAIL_SIGN_IN_METHOD, GENERATED_MARKER, GOTO_OPERATION, PAGE_FIXTURE, POM_ENV_FUNCTION, RESUME_SESSION_METHOD, SIGN_IN_METHOD,
  SIGN_OUT_METHOD,
} from '../constants';
import {
  FlowAction, ObservedRequest, PageElement, PageMap, PageMapAuth, PageState, VerifiedFlow, locatorSignature, overlayLabel, toPascal, uniqueName,
} from '../discovery/pageMap';

/** @enum {string} Kinds of page-contract member. */
export const MEMBER_KIND = Object.freeze({
  LOCATOR: 'locator',
  METHOD: 'method',
  FLOW: 'flow',
  /** A request shape discovery observed, for `recordRequests()` (capability NETWORK_OBSERVE). */
  ENDPOINT: 'endpoint',
} as const);

export type MemberKind = typeof MEMBER_KIND[keyof typeof MEMBER_KIND];

/** A member the generated test bodies may use. */
export interface ContractMember {
  name: string;
  kind: MemberKind;
  state: string;
  description: string;
  /** Flow members only: verified flow id, value parameters and the member/operation of each action. */
  flowId?: string;
  params?: string[];
  actions?: Array<{ member?: string; op: string }>;
  /** Locator members only, when verified in more than one state: every state the locator resolved in (`state` is the first). */
  states?: string[];
  /** Locator members only: the exact visible text the locator matches (a role's name, a text or label locator). */
  matchesText?: string;
  /** Locator members only: the text the located element contains beside other content (a `textContains` locator). */
  containsText?: string;
  /** Locator members only: the element's accessible name when the locator does not already state it (a label a step may quote). */
  accessibleName?: string;
  /** Locator members only: the environment variable whose value the locator matches (the account identifier). */
  envVar?: string;
  /** Endpoint members only: the request's method, path pattern (`*` for a volatile segment) and what sent it. */
  method?: string;
  pathPattern?: string;
  triggeredBy?: string;
  /** Sign-in method only: the member of the signed-in state the method waits for (visible ≡ signed in). */
  landmark?: string;
  /** Sign-out / failed-sign-in methods only: the state the method lands on. */
  reachedState?: string;
}

/** The members whose visibility tells the session apart, so a body can assert "signed in" / "signed out". */
export interface ContractAuth {
  /** Visible only once the sign-in has landed (the sign-in landmark). */
  signedInMember?: string;
  /** Visible only on the login form (its submit control). */
  signedOutMember?: string;
}

/** Closed-world description of the page object handed to the LLM. */
export interface PageContract {
  fixture: string;
  pageObject: string;
  /** `overlay` names the dialog or menu that is open in that state — same URL as the state underneath it. */
  states: Array<{ name: string; urlPath: string; overlay?: string }>;
  members: ContractMember[];
  /** Present when the page map records a verified sign-in. */
  auth?: ContractAuth;
}

/** Renderer output. */
export interface PomRenderResult {
  contract: PageContract;
  code: string;
  /** Locator signature of every verified element → the page-object member that addresses it. */
  memberBySignature: Map<string, string>;
  /** State name → the method that requests its address directly (`open<State>` for an entry state, `visit<State>` otherwise). */
  navigationByState: Map<string, string>;
  /** Methods that sign in (`signIn` and the `open<State>` that calls it); empty when the page map records no sign-in. */
  sessionEntryMethods: string[];
}

/** Page-object rendering options. */
export interface PomOptions {
  className: string;
  basePageImport: string;
  projectSlug: string;
  /** Import path of the framework env helper; needed when the page map records a verified sign-in. */
  envHelperImport?: string;
  /** Fixture values of the run; the failed sign-in the auth probe recorded is rendered with its two (non-secret) values. */
  fixtureValues?: Record<string, unknown>;
  /** The application's origin: a request to it is rendered without a host, so the page object names no environment. */
  autOrigin?: string;
}

/** BasePage fields and methods a generated page object must not shadow. */
export const RESERVED_MEMBERS: ReadonlySet<string> = new Set([
  'page', 'constructor', '_name', '_network', '_console', 'navigate', 'reload', 'goBack', 'waitForVisible', 'waitForURL',
  'waitForResponse', 'waitForLoad', 'safeClick', 'safeFill', 'safeSelect', 'uploadFile', 'scrollIntoView', '_logAction',
  '_getLocatorDesc', 'assertVisible', 'assertHidden', 'assertText', 'assertURL', 'assertTitle', 'takeScreenshot',
  'saveNetworkLog', 'saveConsoleLog', '_attachCaptures', '_ensureDirs',
  // Capability delegates (tests/pages/BasePage.ts)
  'recordRequests', 'setViewport', 'pressTab', 'pressKey', 'openNewTab', 'installClock', 'travelDays', 'absent',
]);

/** An observed request rendered as an endpoint getter. */
interface RenderedEndpoint {
  name: string;
  request: ObservedRequest;
  /** Host of the request's origin when it is not the application's own; the getter never holds an absolute URL. */
  host?: string;
}

/** A verified sign-out or failed sign-in rendered as a method that performs its actions. */
interface RenderedAuthMethod {
  name: string;
  state: string;
  reachedState: string;
  actions: Array<{ member?: string; op: string; literal?: string }>;
  description: string;
}

interface AssignedElement {
  memberName: string;
  element: PageElement;
  state: PageState;
}

interface RenderedFlow {
  name: string;
  flow: VerifiedFlow;
  actions: Array<{ member?: string; op: string; param?: string }>;
}

/** The verified sign-in resolved to page-object members. */
interface RenderedSignIn {
  name: string;
  loginState: PageState;
  signedInState: PageState;
  identifier: string;
  password: string;
  submit: string;
  identifierEnv: string;
  passwordEnv: string;
  /**
   * A member of the signed-in state that the login state does not have: the sign-in waits until it is visible, so
   * it returns only once the application has rendered the state it lands on — not when the submit was clicked.
   */
  landmark?: string;
  /** Name of the method that resumes a session still signed in; rendered only when there is a landmark to judge it by. */
  resume?: string;
}

/**
 * A navigation method: opens an entry state directly, a state behind the login form by signing in, or — `direct` —
 * requests any other state's address as it is, without signing in or acting, for a step that says the user
 * navigates to that address.
 */
interface OpenMethod {
  name: string;
  state: PageState;
  viaSignIn?: boolean;
  direct?: boolean;
}

interface PomParts {
  methods: OpenMethod[];
  signIn?: RenderedSignIn;
  flows: RenderedFlow[];
  elements: AssignedElement[];
  endpoints: RenderedEndpoint[];
  authMethods: RenderedAuthMethod[];
}

/**
 * Page-object class name from a feature id ("F-01" → "F01Page").
 * @param {string} featureId
 * @returns {string}
 */
export function pageObjectClassName(featureId: string): string {
  const compact = String(featureId).replace(/[^A-Za-z0-9]/g, '');
  return `${toPascal(/^[A-Za-z]/.test(compact) ? compact : `Feature${compact}`)}Page`;
}

function cssIdSelector(id: string): string {
  return `#${id.replace(/([^a-zA-Z0-9_-])/g, '\\$1')}`;
}

/**
 * TypeScript expression for a verified locator.
 * @param {Pick<PageElement, 'strategy'|'args'>} element
 * @returns {string}
 */
export function locatorExpression(element: Pick<PageElement, 'strategy' | 'args'>): string {
  const [first, second] = element.args.map((arg) => JSON.stringify(arg));
  switch (element.strategy) {
    case 'testId': return `this.page.getByTestId(${first})`;
    case 'role': return second === undefined ? `this.page.getByRole(${first})` : `this.page.getByRole(${first}, { name: ${second}, exact: true })`;
    case 'label': return `this.page.getByLabel(${first}, { exact: true })`;
    case 'placeholder': return `this.page.getByPlaceholder(${first}, { exact: true })`;
    case 'text': return `this.page.getByText(${first}, { exact: true })`;
    case 'textContains': return `this.page.getByText(${first})`;
    case 'env': return `this.page.getByText(${POM_ENV_FUNCTION}(${first}), { exact: true })`;
    case 'css': return `this.page.locator(${first})`;
    default: return `this.page.locator(${JSON.stringify(cssIdSelector(element.args[0]))})`;
  }
}

/**
 * The text a locator matches — exactly, or as part of what its element shows — so asserting the member visible proves
 * that text is shown. Placeholders and test ids are not visible text; an `env` locator matches the value of its
 * variable, which is never written down.
 * @param {PageElement} element
 * @returns {{ matchesText?: string, containsText?: string, envVar?: string }}
 */
/**
 * The element's accessible name for the contract when its locator does not already carry it (a placeholder- or
 * id-located field still has a label a step may quote, in any case).
 * @param {PageElement} element
 * @returns {{ accessibleName?: string }}
 */
export function accessibleNameOf(element: PageElement): { accessibleName?: string } {
  const name = String(element.accessibleName || '').trim();
  if (!name) return {};
  const { matchesText } = locatorText(element);
  return matchesText === name ? {} : { accessibleName: name };
}

export function locatorText(element: PageElement): { matchesText?: string; containsText?: string; envVar?: string } {
  const [first, second] = element.args;
  if (element.strategy === 'env') return { envVar: first };
  if (element.strategy === 'textContains') return { containsText: first };
  if (element.strategy === 'role' && second !== undefined) return { matchesText: second };
  if (element.strategy === 'text' || element.strategy === 'label') return { matchesText: first };
  return {};
}

function describeElement(element: PageElement, state: PageState): string {
  const kind = element.inputType === 'password' ? 'password input' : (element.role || element.tag);
  const name = element.accessibleName ? ` "${element.accessibleName}"` : (element.description ? ` — ${element.description}` : '');
  return `${kind}${name} (state: ${state.name})`.replace(/\*\//g, '* /');
}

function openMethods(map: PageMap, taken: Set<string>): OpenMethod[] {
  return map.states.filter((state) => state.entryPath).map((state) => {
    const name = uniqueName(`open${toPascal(state.name)}`, taken);
    taken.add(name);
    return { name, state };
  });
}

/**
 * Direct navigation for every state that is neither an entry state (its `open` already navigates) nor an overlay
 * (a menu or dialog shares its page's address): the address was verified, so requesting it is a verified action.
 * @param {PageMap} map
 * @param {Set<string>} taken
 * @returns {OpenMethod[]}
 */
function visitMethods(map: PageMap, taken: Set<string>): OpenMethod[] {
  return map.states.filter((state) => !state.entryPath && !state.overlay).map((state) => {
    const name = uniqueName(`visit${toPascal(state.name)}`, new Set([...taken, ...RESERVED_MEMBERS]));
    taken.add(name);
    return { name, state, direct: true };
  });
}

/**
 * Resolves the recorded sign-in to page-object members. Dropped, like a flow, when any of its elements or states is
 * no longer in the page map — a sign-in that cannot be rendered faithfully must not be rendered at all.
 * @param {PageMapAuth | undefined} auth
 * @param {PageMap} map
 * @param {AssignedElement[]} elements
 * @param {string} name - Reserved member name
 * @returns {RenderedSignIn | undefined}
 */
function resolveSignIn(auth: PageMapAuth | undefined, map: PageMap, elements: AssignedElement[], name: string): RenderedSignIn | undefined {
  if (!auth) return undefined;
  const loginState = map.states.find((state) => state.name === auth.loginState);
  const signedInState = map.states.find((state) => state.name === auth.signedInState);
  if (!loginState || !signedInState) return undefined;
  const memberBySignature = new Map(elements.map((a) => [locatorSignature(a.element), a.memberName]));
  const memberOf = (elementName: string) => {
    const element = loginState.elements.find((candidate) => candidate.name === elementName);
    return element ? memberBySignature.get(locatorSignature(element)) : undefined;
  };
  const [identifier, password, submit] = [memberOf(auth.identifier), memberOf(auth.password), memberOf(auth.submit)];
  if (!identifier || !password || !submit) return undefined;
  return {
    name,
    loginState,
    signedInState,
    identifier,
    password,
    submit,
    identifierEnv: auth.identifierEnv,
    passwordEnv: auth.passwordEnv,
    landmark: signInLandmark(loginState, signedInState, memberBySignature),
  };
}

/**
 * The member the sign-in waits for: an element of the signed-in state that the login state does not have, a heading
 * when there is one. Every element of the signed-in state was verified after the sign-in, so any of them proves the
 * state has rendered; a heading is the least likely to move.
 */
function signInLandmark(loginState: PageState, signedInState: PageState, memberBySignature: Map<string, string>): string | undefined {
  const onLogin = new Set(loginState.elements.map((element) => locatorSignature(element)));
  const candidates = signedInState.elements.filter((element) => !onLogin.has(locatorSignature(element)) && memberBySignature.has(locatorSignature(element)));
  const chosen = candidates.find((element) => element.role === 'heading') || candidates[0];
  return chosen ? memberBySignature.get(locatorSignature(chosen)) : undefined;
}

/**
 * The navigation method for the signed-in state, when it has none: a state behind the login form is opened by
 * signing in. A state that is also an entry state keeps its direct navigation; `signIn()` stays available beside it.
 * @param {RenderedSignIn} signIn
 * @param {OpenMethod[]} methods
 * @param {Set<string>} taken
 * @returns {OpenMethod | undefined}
 */
function openViaSignIn(signIn: RenderedSignIn, methods: OpenMethod[], taken: Set<string>): OpenMethod | undefined {
  if (methods.some((method) => method.state.name === signIn.signedInState.name)) return undefined;
  const name = uniqueName(`open${toPascal(signIn.signedInState.name)}`, new Set([...taken, ...RESERVED_MEMBERS]));
  taken.add(name);
  return { name, state: signIn.signedInState, viaSignIn: true };
}

function describeSignIn(signIn: RenderedSignIn): string {
  const landmark = signIn.landmark ? `, returning once ${signIn.landmark} is visible` : '';
  return `Signs in on the "${signIn.loginState.name}" state with the account the environment provides `
    + `(${signIn.identifierEnv}, ${signIn.passwordEnv}) and lands on the "${signIn.signedInState.name}" state `
    + `(${signIn.signedInState.urlPath})${landmark}. Verified by discovery; performs actions only and asserts nothing. `
    + 'Call it before any step that needs an authenticated session — never fill the sign-in form with credentials yourself.';
}

function describeOpen(method: OpenMethod): string {
  if (method.direct) {
    return `Requests the address of the "${method.state.name}" state (${method.state.urlPath}) directly — no sign-in, no action. `
      + 'What the application shows for that request (the state itself, or a redirect to the login page) is what the step '
      + 'then asserts. Use it only for a step that says the user opens or navigates to that address.';
  }
  return method.viaSignIn
    ? `Navigate to the "${method.state.name}" state (${method.state.urlPath}) by signing in — it sits behind the login form (see ${SIGN_IN_METHOD}).`
    : `Navigate to the "${method.state.name}" state (${method.state.urlPath}).`;
}

function assignElements(map: PageMap, taken: Set<string>): AssignedElement[] {
  const bySignature = new Set<string>();
  const assigned: AssignedElement[] = [];
  for (const state of map.states) {
    for (const element of state.elements) {
      const signature = locatorSignature(element);
      if (bySignature.has(signature)) continue;
      bySignature.add(signature);
      const base = taken.has(element.name) || RESERVED_MEMBERS.has(element.name) ? `${state.name}${toPascal(element.name)}` : element.name;
      const memberName = uniqueName(base, new Set([...taken, ...RESERVED_MEMBERS]));
      taken.add(memberName);
      assigned.push({ memberName, element, state });
    }
  }
  return assigned;
}

/**
 * Resolves each flow action to the page-object member of its verified element (or, for `goto`, the navigation method
 * of its target state); flows with unverified elements or targets are dropped.
 */
function resolveFlows(map: PageMap, elements: AssignedElement[], navigationByState: Map<string, string>, taken: Set<string>): RenderedFlow[] {
  const memberBySignature = new Map(elements.map((a) => [locatorSignature(a.element), a.memberName]));
  const rendered: RenderedFlow[] = [];
  for (const flow of map.flows || []) {
    const state = map.states.find((candidate) => candidate.name === flow.state);
    const actions = flow.actions.map((action) => {
      if (action.op === GOTO_OPERATION) return { op: action.op, param: action.param, member: action.target ? navigationByState.get(action.target) : undefined };
      const element = action.element ? state?.elements.find((candidate) => candidate.name === action.element) : undefined;
      return { op: action.op, param: action.param, member: element ? memberBySignature.get(locatorSignature(element)) : undefined };
    });
    if (actions.some((action, idx) => (flow.actions[idx].element || flow.actions[idx].op === GOTO_OPERATION) && !action.member)) continue;
    const name = uniqueName(flow.name, new Set([...taken, ...RESERVED_MEMBERS]));
    taken.add(name);
    rendered.push({ name, flow, actions });
  }
  return rendered;
}

function flowParams(flow: RenderedFlow): string[] {
  return flow.actions.filter((action) => action.param).map((action) => action.param as string);
}

/** Host of an observed request's origin, or undefined for the application's own origin (and for an unparsable one). */
function hostOf(origin: string, autOrigin?: string): string | undefined {
  try {
    const host = new URL(origin).host;
    return autOrigin && new URL(autOrigin).host.toLowerCase() === host.toLowerCase() ? undefined : host;
  } catch {
    return undefined;
  }
}

/**
 * One getter per request discovery observed: the LLM picks an endpoint by what triggered it (`triggeredBy`) and its
 * path, never by writing a URL. Rendered without the origin: a host name only, when the request left the application.
 */
function resolveEndpoints(map: PageMap, taken: Set<string>, autOrigin?: string): RenderedEndpoint[] {
  return (map.network ?? []).filter((request) => request.name && request.pathPattern).map((request) => {
    const name = uniqueName(request.name, new Set([...taken, ...RESERVED_MEMBERS]));
    taken.add(name);
    return { name, request, host: hostOf(request.origin, autOrigin) };
  });
}

function describeTrigger(request: ObservedRequest): string {
  const { triggeredBy } = request;
  return `${triggeredBy.op}${triggeredBy.element ? ` ${triggeredBy.element}` : ''} in state "${triggeredBy.state}"`;
}

function describeEndpoint(endpoint: RenderedEndpoint): string {
  const { request } = endpoint;
  return `${request.method} ${request.pathPattern}${endpoint.host ? ` on ${endpoint.host}` : ''}: sent ${request.count} time(s) by ${describeTrigger(request)}`
    + `${request.bodyKeys?.length ? `; JSON body keys ${request.bodyKeys.join(', ')}` : ''}. Pass it to recordRequests() before the action that sends it.`;
}

function renderEndpoint(endpoint: RenderedEndpoint): string[] {
  const { request } = endpoint;
  const fields = [`method: ${JSON.stringify(request.method)}`, `pathPattern: ${JSON.stringify(request.pathPattern)}`, ...(endpoint.host ? [`host: ${JSON.stringify(endpoint.host)}`] : [])];
  return ['', `  /** ${describeEndpoint(endpoint).replace(/\*\//g, '* /')} */`, `  get ${endpoint.name}(): Endpoint {`, `    return { ${fields.join(', ')} };`, '  }'];
}

/**
 * Resolves the actions of a verified sign-out or failed sign-in to page-object members; undefined when any element is
 * no longer verified or a value is not in the fixture (the method would not perform what was verified). Each action's
 * element is looked up in the state the action ran in (a sign-out opens a menu, then a dialog: three states), falling
 * back to the record's starting state for an action that names none.
 */
function resolveAuthActions(
  record: { state: string; actions: FlowAction[] },
  map: PageMap,
  memberBySignature: Map<string, string>,
  values: Record<string, string>,
): RenderedAuthMethod['actions'] | undefined {
  const stateNamed = (name: string) => map.states.find((candidate) => candidate.name === name);
  const actions = record.actions.map((action) => {
    const state = stateNamed(action.state || record.state);
    const element = action.element ? state?.elements.find((candidate) => candidate.name === action.element) : undefined;
    const member = element ? memberBySignature.get(locatorSignature(element)) : undefined;
    return { op: action.op, member, literal: action.param ? values[action.param] : undefined };
  });
  const unresolved = actions.some((action, idx) => (record.actions[idx].element && !action.member) || (record.actions[idx].param && action.literal === undefined));
  return unresolved ? undefined : actions;
}

/** The two values the failed sign-in typed, by the parameter names its actions use. */
function failedSignInValues(map: PageMap, fixtureValues: Record<string, unknown>): Record<string, string> {
  const record = map.auth?.probe?.failedSignIn;
  if (!record) return {};
  const keys = [record.identifierFixtureKey, record.passwordFixtureKey];
  const params = record.actions.filter((action) => action.param).map((action) => action.param as string);
  const values: Record<string, string> = {};
  params.forEach((param, idx) => {
    const value = fixtureValues[keys[idx]];
    if (typeof value === 'string') values[param] = value;
  });
  return values;
}

function resolveAuthMethods(map: PageMap, elements: AssignedElement[], options: PomOptions, taken: Set<string>): RenderedAuthMethod[] {
  const memberBySignature = new Map(elements.map((a) => [locatorSignature(a.element), a.memberName]));
  const rendered: RenderedAuthMethod[] = [];
  const add = (base: string, record: { state: string; actions: FlowAction[]; reachedState: string } | undefined, values: Record<string, string>, description: string) => {
    const actions = record ? resolveAuthActions(record, map, memberBySignature, values) : undefined;
    if (!record || !actions) return;
    const name = uniqueName(base, new Set([...taken, ...RESERVED_MEMBERS]));
    taken.add(name);
    rendered.push({ name, state: record.state, reachedState: record.reachedState, actions, description });
  };
  const failed = map.auth?.probe?.failedSignIn;
  add(FAIL_SIGN_IN_METHOD, failed, failedSignInValues(map, options.fixtureValues || {}),
    `Performs the sign-in discovery verified with values that match no account, from the "${failed?.state}" state, and lands on the `
    + `"${failed?.reachedState}" state (the error is showing). Performs actions only and asserts nothing. Use it for a precondition that says a sign-in has failed.`);
  const signOut = map.auth?.signOut;
  add(SIGN_OUT_METHOD, signOut, {},
    `Performs the sign-out discovery verified from the "${signOut?.state}" state and lands on the "${signOut?.reachedState}" state. `
    + 'Performs actions only and asserts nothing. Use it for a precondition that says the user has logged out.');
  return rendered;
}

function authActionLine(action: RenderedAuthMethod['actions'][number]): string {
  const target = action.member ? `this.${action.member}` : 'this.page';
  return `    await ${target}.${action.op}(${action.literal !== undefined ? JSON.stringify(action.literal) : ''});`;
}

function renderAuthMethod(method: RenderedAuthMethod): string[] {
  return ['', '  /**', `   * ${method.description.replace(/\*\//g, '* /')}`, '   */', `  async ${method.name}(): Promise<void> {`, ...method.actions.map(authActionLine), '  }'];
}

function describeFlow(flow: RenderedFlow): string {
  const steps = flow.actions.map((action) => (action.member ? `${action.op} ${action.member}` : action.op)).join(', ');
  return `Verified action sequence in state "${flow.flow.state}": ${steps}. Performs actions only and asserts nothing `
    + `(verified by ${flow.flow.usedBy.join(', ')}).`.replace(/\*\//g, '* /');
}

function buildContract(map: PageMap, className: string, parts: PomParts): PageContract {
  // A control that several states share (a toolbar button behind a dialog, the same action in two dialogs) is one
  // member; the contract names every state it was verified in, or it reads as missing from all but the first.
  const statesBySignature = new Map<string, string[]>();
  for (const state of map.states) {
    for (const element of state.elements) {
      const signature = locatorSignature(element);
      statesBySignature.set(signature, [...(statesBySignature.get(signature) || []), state.name]);
    }
  }
  const sharedStates = (element: PageElement): { states?: string[] } => {
    const states = statesBySignature.get(locatorSignature(element)) || [];
    return states.length > 1 ? { states } : {};
  };
  const auth: ContractAuth | undefined = parts.signIn ? {
    ...(parts.signIn.landmark ? { signedInMember: parts.signIn.landmark } : {}), signedOutMember: parts.signIn.submit,
  } : undefined;
  return {
    fixture: PAGE_FIXTURE,
    pageObject: className,
    states: map.states.map((state) => ({ name: state.name, urlPath: state.urlPath, ...(state.overlay ? { overlay: overlayLabel(state.overlay) } : {}) })),
    ...(auth ? { auth } : {}),
    members: [
      ...parts.methods.map((m) => ({
        name: m.name, kind: MEMBER_KIND.METHOD, state: m.state.name, description: describeOpen(m),
      })),
      ...(parts.signIn ? [{
        name: parts.signIn.name, kind: MEMBER_KIND.METHOD, state: parts.signIn.signedInState.name, description: describeSignIn(parts.signIn),
        ...(parts.signIn.landmark ? { landmark: parts.signIn.landmark } : {}),
      }] : []),
      ...parts.authMethods.map((m) => ({
        name: m.name, kind: MEMBER_KIND.METHOD, state: m.state, description: m.description, reachedState: m.reachedState,
      })),
      ...parts.endpoints.map((e) => ({
        name: e.name, kind: MEMBER_KIND.ENDPOINT, state: e.request.triggeredBy.state, description: describeEndpoint(e),
        method: e.request.method, pathPattern: e.request.pathPattern, triggeredBy: describeTrigger(e.request),
      })),
      ...parts.flows.map((f) => ({
        name: f.name,
        kind: MEMBER_KIND.FLOW,
        state: f.flow.state,
        description: describeFlow(f),
        flowId: f.flow.id,
        params: flowParams(f),
        actions: f.actions.map(({ member, op }) => ({ member, op })),
      })),
      ...parts.elements.map((a) => ({
        name: a.memberName, kind: MEMBER_KIND.LOCATOR, state: a.state.name, ...sharedStates(a.element), description: describeElement(a.element, a.state), ...locatorText(a.element), ...accessibleNameOf(a.element),
      })),
    ],
  };
}

function flowActionLine(action: RenderedFlow['actions'][number]): string {
  if (action.op === GOTO_OPERATION) return `    await this.${action.member}();`;
  const target = action.member ? `this.${action.member}` : 'this.page';
  return `    await ${target}.${action.op}(${action.param ? `values.${action.param}` : ''});`;
}

function renderFlowMethod(flow: RenderedFlow): string[] {
  const params = flowParams(flow);
  const valuesType = `{ ${params.map((param) => `${param}: string`).join('; ')} }`;
  return [
    '',
    '  /**',
    `   * ${describeFlow(flow)}`,
    ...(params.length > 0 ? [`   * @param {{ ${params.map((param) => `${param}: string`).join(', ')} }} values`] : []),
    '   */',
    `  async ${flow.name}(${params.length > 0 ? `values: ${valuesType}` : ''}): Promise<void> {`,
    ...flow.actions.map(flowActionLine),
    '  }',
  ];
}

function renderOpenMethod(method: OpenMethod): string[] {
  const address = method.direct ? method.state.urlPath : method.state.entryPath;
  const body = method.viaSignIn ? `    await this.${SIGN_IN_METHOD}();` : `    await this.navigate(${JSON.stringify(address)});`;
  return ['', `  /** ${describeOpen(method)} */`, `  async ${method.name}(): Promise<void> {`, body, '  }'];
}

/**
 * Returns a still signed-in page to the signed-in state. A page that has shown nothing yet has no session; otherwise
 * the signed-in state is requested and whichever of its landmark and the sign-in form renders decides.
 */
function renderResumeMethod(signIn: RenderedSignIn): string[] {
  return [
    '',
    '  /**',
    `   * Returns to the "${signIn.signedInState.name}" state (${signIn.signedInState.urlPath}) when this page is still signed in, and`,
    `   * reports whether it was. Lets tests that share one page sign in once: after a test ends the session, ${signIn.name}()`,
    '   * fills the form again. Performs actions only and asserts nothing.',
    '   */',
    `  async ${signIn.resume}(): Promise<boolean> {`,
    "    if (this.page.url() === 'about:blank') return false;",
    `    await this.navigate(${JSON.stringify(signIn.signedInState.urlPath)});`,
    `    await this.waitForVisible(this.${signIn.landmark}.or(this.${signIn.submit}));`,
    `    return this.${signIn.landmark}.isVisible();`,
    '  }',
  ];
}

/**
 * The sign-in exactly as discovery performed it: open the form's entry path, fill both fields from the environment,
 * submit. A page still signed in resumes its session instead of filling the form again.
 */
function renderSignInMethod(signIn: RenderedSignIn): string[] {
  const entry = JSON.stringify(signIn.loginState.entryPath || signIn.loginState.urlPath);
  return [
    '',
    '  /**',
    `   * ${describeSignIn(signIn)}`,
    '   */',
    `  async ${signIn.name}(): Promise<void> {`,
    ...(signIn.resume ? [`    if (await this.${signIn.resume}()) return;`] : []),
    `    await this.navigate(${entry});`,
    `    await this.${signIn.identifier}.fill(${POM_ENV_FUNCTION}(${JSON.stringify(signIn.identifierEnv)}));`,
    `    await this.${signIn.password}.fill(${POM_ENV_FUNCTION}(${JSON.stringify(signIn.passwordEnv)}));`,
    `    await this.${signIn.submit}.click();`,
    ...(signIn.landmark ? [`    await this.waitForVisible(this.${signIn.landmark});`] : []),
    '  }',
    ...(signIn.resume ? renderResumeMethod(signIn) : []),
  ];
}

/** Whether the page object reads the environment: a verified sign-in, or a locator built from an environment variable. */
function readsEnvironment(parts: PomParts): boolean {
  return !!parts.signIn || parts.elements.some((assigned) => assigned.element.strategy === 'env');
}

function renderPomCode(map: PageMap, options: PomOptions, parts: PomParts): string {
  const baseImports = ['BasePage', ...(parts.endpoints.length > 0 ? ['Endpoint'] : [])];
  return [
    `// ${GENERATED_MARKER} project=${options.projectSlug} feature=${map.featureId} source=page-map`,
    '// Rendered from the verified page map by ARIA Agent 05. Do not edit by hand; regenerate instead.',
    "import { Page, Locator } from '@playwright/test';",
    `import { ${baseImports.join(', ')} } from '${options.basePageImport}';`,
    ...(readsEnvironment(parts) ? [`import { ${POM_ENV_FUNCTION} } from '${options.envHelperImport}';`] : []),
    '',
    '/**',
    ` * Page object for feature ${map.featureId}. Every locator resolved to exactly one element during discovery.`,
    ' */',
    `export class ${options.className} extends BasePage {`,
    '  constructor(page: Page) {',
    `    super(page, '${options.className}');`,
    '  }',
    ...parts.methods.flatMap(renderOpenMethod),
    ...(parts.signIn ? renderSignInMethod(parts.signIn) : []),
    ...parts.authMethods.flatMap(renderAuthMethod),
    ...parts.flows.flatMap(renderFlowMethod),
    ...parts.endpoints.flatMap(renderEndpoint),
    ...parts.elements.flatMap((a) => [
      '', `  /** ${describeElement(a.element, a.state)} */`, `  get ${a.memberName}(): Locator {`,
      `    return ${locatorExpression(a.element)};`, '  }',
    ]),
    '}',
    '',
  ].join('\n');
}

/**
 * Renders the page object and its contract.
 * @param {PageMap} map
 * @param {PomOptions} options
 * @returns {PomRenderResult}
 */
export function renderPom(map: PageMap, options: PomOptions): PomRenderResult {
  if (map.auth && !options.envHelperImport) throw new Error('envHelperImport is required to render the sign-in the page map records.');
  if (!options.envHelperImport && map.states.some((state) => state.elements.some((element) => element.strategy === 'env'))) {
    throw new Error('envHelperImport is required to render a locator that reads an environment variable.');
  }
  const taken = new Set<string>();
  const methods = openMethods(map, taken);
  const signInName = uniqueName(SIGN_IN_METHOD, taken);
  taken.add(signInName);
  const resumeName = map.auth ? uniqueName(RESUME_SESSION_METHOD, taken) : undefined;
  if (resumeName) taken.add(resumeName);
  const elements = assignElements(map, taken);
  const resolved = resolveSignIn(map.auth, map, elements, signInName);
  const signIn = resolved?.landmark ? { ...resolved, resume: resumeName } : resolved;
  const viaSignIn = signIn ? openViaSignIn(signIn, methods, taken) : undefined;
  const visits = visitMethods(map, taken);
  const navigationByState = new Map([...methods, ...visits].map((method) => [method.state.name, method.name]));
  const authMethods = resolveAuthMethods(map, elements, options, taken);
  const parts: PomParts = {
    methods: [...methods, ...(viaSignIn ? [viaSignIn] : []), ...visits],
    signIn,
    elements,
    authMethods,
    flows: resolveFlows(map, elements, navigationByState, taken),
    endpoints: resolveEndpoints(map, taken, options.autOrigin),
  };
  return {
    contract: buildContract(map, options.className, parts),
    code: renderPomCode(map, options, parts),
    memberBySignature: new Map(elements.map((assigned) => [locatorSignature(assigned.element), assigned.memberName])),
    navigationByState,
    sessionEntryMethods: signIn ? [signIn.name, ...(viaSignIn ? [viaSignIn.name] : [])] : [],
  };
}
