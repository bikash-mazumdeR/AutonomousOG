'use strict';

/**
 * @fileoverview Shared constants for Agent 05 — Playwright Script Generator.
 * Application-agnostic: no application-specific values may appear here.
 */

import * as path from 'path';
import { FRAMEWORK_CONFIG } from '../../config/framework.config';
import { CAPABILITY, Capability } from '../../core/capabilities/capabilities';

export const STAGE_ID = '05-playwright-script-generator';
export const STAGE_NAME = 'Playwright Script Generator';
export const STAGE_NUMBER = '05';
export const NEXT_STAGE = '06-automation-reviewer';

export const SKILLS_DIR = path.resolve(__dirname, '../../skills');
export const GENERIC_LEARNINGS_DIR = path.resolve(__dirname, 'learnings');

export type GenerationMode = 'UI' | 'API' | 'K6';

export const SKILL_FILES = Object.freeze({
  SHARED: 'automation-scripting.md',
  WORDING_AUDIT: 'automation-wording-audit.md',
  DISCOVERY: 'automation-discovery.md',
  UI: 'ui-scripting.md',
  API: 'api-scripting.md',
  K6: 'k6-scripting.md',
});

export const GENERIC_LEARNINGS_FILES: Readonly<Record<GenerationMode, string>> = Object.freeze({
  UI: 'ui-learnings.md',
  API: 'api-learnings.md',
  K6: 'k6-learnings.md',
});

/** Generic (application-agnostic) learnings for the discovery navigation planner. */
export const DISCOVERY_LEARNINGS_FILE = 'discovery-learnings.md';

export const PROJECT_LEARNINGS_FILES: Readonly<Record<GenerationMode, string>> = Object.freeze({
  UI: 'agent05-ui.md',
  API: 'agent05-api.md',
  K6: 'agent05-k6.md',
});

export const LLM_SETTINGS = Object.freeze({ TEMPERATURE: 0, MAX_TOKENS: 16384 });

/** Maximum approved test cases per generation call (SPEC_BATCH_SIZE; a malformed value falls back to 6). */
export const MAX_TCS_PER_CALL = Number.isFinite(FRAMEWORK_CONFIG.specBatchSize) && FRAMEWORK_CONFIG.specBatchSize > 0
  ? Math.floor(FRAMEWORK_CONFIG.specBatchSize) : 6;

/** @enum {string} Per-test-case outcome of Agent 05. */
export const TC_OUTCOME = Object.freeze({
  GENERATED: 'GENERATED',
  NEEDS_CONTEXT: 'NEEDS_CONTEXT',
  BLOCKED: 'BLOCKED',
  EXCLUDED: 'EXCLUDED',
  /** Routed out by capability: the test case needs something the harness does not support (never a generation failure). */
  MANUAL: 'MANUAL',
} as const);

export type TcOutcomeStatus = typeof TC_OUTCOME[keyof typeof TC_OUTCOME];

/** Header marker identifying files owned (and regenerated) by Agent 05. */
export const GENERATED_MARKER = '@aria-generated';

/** Fixture / helper identifiers available inside generated test bodies. */
export const PAGE_FIXTURE = 'featurePage';
export const DATA_FIXTURE = 'data';
export const ENV_FUNCTION = 'env';

/** Page-object method that performs the sign-in discovery verified; the framework env helper it reads credentials with. */
export const SIGN_IN_METHOD = 'signIn';
/** Page-object method that returns a still signed-in page to the signed-in state, so tests sharing one page sign in once. */
export const RESUME_SESSION_METHOD = 'resumeSession';
/** Page-object method that performs the failed sign-in the auth probe verified (values that match no account). */
export const FAIL_SIGN_IN_METHOD = 'failSignIn';
/** Page-object method that performs the sign-out discovery verified. */
export const SIGN_OUT_METHOD = 'signOut';
export const POM_ENV_FUNCTION = 'requireEnv';

/**
 * Step index discovery gives a test case's precondition. The precondition is the situation the test starts from —
 * "the user menu is open", "the user has logged out" — so it is planned and performed before step 1, and the actions
 * that established it are handed to the body generator as `preconditionActions`. It never has expected results.
 */
export const PRECONDITION_STEP_INDEX = 0;

/**
 * Page-object member for the element that shows the account identifier the session signed in with (an email or a
 * username in a user menu or account header). Its locator reads the identifier's environment variable at runtime, so
 * the value is never written into the page map, the page object or a test.
 */
export const ACCOUNT_IDENTIFIER_MEMBER = 'accountIdentifierText';

/**
 * Planner operation that requests a known state's address directly — no element, no sign-in, no action — the way a
 * step that says "the user navigates to the dashboard URL" is performed. In a page object it is the state's
 * `visit<State>()` method (or `open<State>()` for an entry state).
 */
export const GOTO_OPERATION = 'goto';

/**
 * Operation of a precondition action the page object performs as one method — the verified sign-out or the failed
 * sign-in discovery recorded — rendered as `await featurePage.<member>()`.
 */
export const METHOD_OPERATION = 'method';

/**
 * Operation that gives a file input its file — Playwright's own method name, so a recorded action renders and is
 * matched in a test body exactly as it was performed. Its value is a path to a fixture file, relative to the
 * directory the tests run from.
 */
export const UPLOAD_OPERATION = 'setInputFiles';

/**
 * Browser-storage accessors generated tests may call for application state that no locator can observe.
 * A body that uses one gets the helper import; the storage key always comes from the approved test case.
 */
export const STORAGE_HELPERS: readonly string[] = Object.freeze(['storedValue', 'storedDaysFromNow', 'storageKeys', 'seedStorage']);

/** Argument position of the storage key in each storage helper; absent when the helper takes no key. */
export const STORAGE_HELPER_KEY_ARG: Readonly<Record<string, number>> = Object.freeze({ storedValue: 1, storedDaysFromNow: 1, seedStorage: 2 });

/** The storage areas a helper may name. */
export const STORAGE_AREAS: readonly string[] = Object.freeze(['local', 'session']);
export const K6_ENV_FUNCTION = 'requireEnv';

/**
 * `page` members a UI test body may use (everything else goes through the page object). Limited to browser-level
 * controls with no page-object equivalent; keyboard, viewport and clock go through the page object's capability
 * delegates so the validator can gate them by the test case's capabilities.
 */
export const UI_PAGE_API: ReadonlySet<string> = new Set(['reload', 'goBack', 'goForward']);

/** How a capability helper is reached from a test body. */
export type CapabilityHelperKind = 'member' | 'function' | 'matcher' | 'browser' | 'endpoint';

/** One helper the harness provides and the capability a test case must carry to use it. */
export interface CapabilityHelper {
  capability: Capability;
  kind: CapabilityHelperKind;
}

/**
 * Validator allow-list: every helper a UI body may use beyond the DOM, and the capability that licenses it. A body
 * that uses one of these for a test case without that capability is rejected (CAPABILITY_NOT_GRANTED). The
 * endpoint members the page object renders from observed requests are gated through `endpoint`. There is no entry
 * for NETWORK_SIMULATE: mocking, delaying or failing a gateway is never done inside a generated test.
 */
export const CAPABILITY_HELPERS: Readonly<Record<string, CapabilityHelper>> = Object.freeze({
  recordRequests: { capability: CAPABILITY.NETWORK_OBSERVE, kind: 'member' },
  storedValue: { capability: CAPABILITY.STORAGE_READ, kind: 'function' },
  storedDaysFromNow: { capability: CAPABILITY.STORAGE_READ, kind: 'function' },
  storageKeys: { capability: CAPABILITY.STORAGE_READ, kind: 'function' },
  seedStorage: { capability: CAPABILITY.STORAGE_SEED, kind: 'function' },
  installClock: { capability: CAPABILITY.CLOCK, kind: 'member' },
  travelDays: { capability: CAPABILITY.CLOCK, kind: 'member' },
  setViewport: { capability: CAPABILITY.VIEWPORT, kind: 'member' },
  pressTab: { capability: CAPABILITY.KEYBOARD_NAV, kind: 'member' },
  pressKey: { capability: CAPABILITY.KEYBOARD_NAV, kind: 'member' },
  toHaveCSS: { capability: CAPABILITY.CSS_STYLE, kind: 'matcher' },
  openNewTab: { capability: CAPABILITY.MULTI_CONTEXT, kind: 'member' },
  newContext: { capability: CAPABILITY.MULTI_CONTEXT, kind: 'browser' },
});

/** Page-object member that locates a text the test case says is absent; usable in negative assertions only. */
export const ABSENT_MEMBER = 'absent';

/** Matchers that may be applied to `absent(text)`: each passes only when nothing shows the text. */
export const ABSENT_MATCHERS: ReadonlySet<string> = new Set(['toHaveCount', 'toBeHidden']);

/** Page-object members that navigate (`page.reload()` beside the contract's method members). */
export const RELOAD_METHOD = 'reload';

/** Error prefix for two identical navigation statements in a row (the second one re-opens the page the test is on). */
export const DUPLICATE_NAVIGATION = 'DUPLICATE_NAVIGATION';

export const API_TYPES: ReadonlySet<string> = new Set(['api', 'integration', 'contract']);
export const PERF_TYPES: ReadonlySet<string> = new Set(['performance', 'load', 'stress', 'spike', 'soak']);

export const PLACEHOLDER_PATTERN = /\{\{([a-zA-Z][a-zA-Z0-9]*)\}\}/g;

/** Generic heuristics for auto-generated ids / attribute values that must not become locators. */
export const DYNAMIC_ID_HEURISTICS: readonly RegExp[] = Object.freeze([
  /\d{4,}/, /[a-f0-9]{10,}/i, /^:r[0-9a-z]*:?$/i, /^(ember|react-|mui-|radix-|headlessui-)/i,
]);

/**
 * Positive integer from the environment, or the fallback when the variable is unset, non-numeric or
 * not positive. A malformed override must never silently disable a timeout.
 * @param {string} name - Environment variable name
 * @param {number} fallback
 * @returns {number}
 */
function envInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export const DISCOVERY_SETTINGS = Object.freeze({
  /**
   * Budget for one page load during discovery, overridable with DISCOVERY_NAVIGATION_TIMEOUT_MS.
   * Discovery waits for the load event, so an application whose first load is slow — a large
   * JavaScript bundle, a cold start, a throttled link — needs a larger budget than the default:
   * a page that has not finished rendering yields no elements, and every test case of the
   * feature is parked as NEEDS_CONTEXT.
   */
  // Read on access, not at module load: whether dotenv has populated process.env by then depends
  // on which entry point imported this file first.
  get NAVIGATION_TIMEOUT_MS(): number { return envInt('DISCOVERY_NAVIGATION_TIMEOUT_MS', 30000); },
  ACTION_TIMEOUT_MS: 10000,
  DOM_QUIET_MS: 400,
  DOM_SETTLE_MAX_MS: 5000,
  /** Overall bound on settling after an action; an application that polls never goes fully idle. */
  SETTLE_MAX_MS: 15000,
  /** Time an interaction is given to dispatch its request before in-flight requests are counted. */
  REQUEST_START_GRACE_MS: 800,
  /** Poll interval while in-flight requests drain. */
  IN_FLIGHT_POLL_MS: 100,
  /**
   * Poll interval for status messages while an action settles. A toast lives a few seconds and may be gone
   * by the time the page is quiet, so it is looked for while settling, not only when the state is captured.
   */
  NOTIFICATION_POLL_MS: 200,
  MAX_ELEMENTS_PER_STATE: 150,
  /**
   * Page texts kept for one state, on top of its elements. A separate budget: a page with many controls would
   * otherwise leave no room for the copy a test asserts (a subtitle, a result count, an empty-state line).
   */
  MAX_PAGE_TEXTS_PER_STATE: 60,
  MAX_TEXT_LENGTH: 80,
  /**
   * Same-shaped siblings from which an element counts as one entry of a repeated structure — a card in a grid, a tile
   * in a list. Text inside such an entry is record data, which changes with the data and is never page copy.
   */
  REPEATED_SIBLINGS_MIN: 4,
  PLANNER_ATTEMPTS: 2,
  /**
   * Times a test case is discovered when discovery is interrupted by something that is not about the test case: the
   * network, a page load that timed out, a sign-in form that never rendered, or the model service.
   */
  TRANSIENT_ATTEMPTS: 3,
  /** Pause before such a retry, multiplied by the number of attempts already made. */
  TRANSIENT_RETRY_DELAY_MS: 1500,
  /** Budget for reading one element's accessibility snapshot; an element that vanished must not stall the capture. */
  ARIA_SNAPSHOT_TIMEOUT_MS: 2000,
  /** Poll interval while a client-rendered sign-in form finishes mounting before the bootstrap judges it. */
  SIGN_IN_FORM_POLL_MS: 250,
  /** Viewport height set with a `setViewport` whose step names a width only. */
  DEFAULT_VIEWPORT_HEIGHT: 800,
  /** Verified elements inspected to find the one that holds focus after a Tab press. */
  MAX_FOCUS_SCAN: 60,
  /** How long an auth probe record stays valid before the failed sign-in is performed again (24 h). */
  PROBE_TTL_MS: 24 * 60 * 60 * 1000,
  /** Budget for an alert to disappear after a keystroke, when the probe checks what dismisses it. */
  ALERT_DISMISS_WAIT_MS: 1500,
});

/** Environment variable the CLI sets for --reprobe: run the auth probe again whatever its record's age. */
export const DISCOVERY_REPROBE_ENV = 'ARIA_DISCOVERY_REPROBE';

/** Element operations the discovery planner may use (Playwright method names, so a recorded action renders as performed). */
export const ELEMENT_OP = Object.freeze({
  FILL: 'fill',
  CLEAR: 'clear',
  CLICK: 'click',
  DBLCLICK: 'dblclick',
  HOVER: 'hover',
  FOCUS: 'focus',
  CHECK: 'check',
  UNCHECK: 'uncheck',
  SELECT_OPTION: 'selectOption',
  PRESS: 'press',
  SET_INPUT_FILES: UPLOAD_OPERATION,
} as const);

/** Page operations the discovery planner may use; they take no element. */
export const PAGE_OP = Object.freeze({
  RELOAD: 'reload',
  GO_BACK: 'goBack',
  GO_FORWARD: 'goForward',
  PRESS_KEY: 'pressKey',
  SET_VIEWPORT: 'setViewport',
  OPEN_NEW_TAB: 'openNewTab',
  CLOSE_TAB: 'closeTab',
} as const);

/**
 * Fixture keys (non-secret) of the two values the auth probe signs in with: an identifier that matches no account
 * and a throwaway password. A generated test performs the same failed sign-in through the page object.
 */
export const PROBE_FIXTURE_KEYS = Object.freeze({ IDENTIFIER: 'ariaProbeInvalidEmail', PASSWORD: 'ariaProbeInvalidPassword' } as const);

/** Prefix of the probe's identifier and password; the suffix is a per-run seed. */
export const PROBE_VALUE_PREFIX = 'aria_probe_';
/** Domain of the probe's identifier (reserved, never resolves). */
export const PROBE_IDENTIFIER_DOMAIN = 'example.invalid';

/**
 * The literal a planner types for a step that says "a value" / "any value" / "some text" without binding one, and
 * the fixture key it is recorded under so the generated test can reference it.
 */
export const ARBITRARY_SAMPLE = 'aria sample';
export const SAMPLE_FIXTURE_KEY = 'ariaSampleValue';
/** The literal a planner types for a step that says the field holds whitespace or spaces only. */
export const WHITESPACE_SAMPLE = '   ';

/**
 * Attribute discovery stamps on the elements it inventories so each can be addressed for its accessibility
 * snapshot; removed again before the capture ends.
 */
export const DISCOVERY_MARK_ATTRIBUTE = 'data-aria-discovery';

/**
 * Roles whose accessible name is their visible content, so that text also addresses them (`getByText`).
 * Everything else names itself by label, attribute or reference and is never matched by text.
 */
export const CONTENT_NAMED_ROLES: ReadonlySet<string> = new Set([
  'button', 'link', 'heading', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'tab', 'treeitem',
  'cell', 'gridcell', 'columnheader', 'rowheader', 'switch', 'listitem',
]);

/**
 * Roles whose open instance makes the page a different state at the same URL, in order of precedence when several
 * are open at once (a confirmation raised from a menu sits above the menu).
 */
export const OVERLAY_ROLES: readonly string[] = Object.freeze(['alertdialog', 'dialog', 'menu']);

/**
 * Roles of live regions: a status message, toast or alert the application announces after an action. Elements with
 * aria-live="polite" or "assertive" are live regions too, whatever their role.
 */
export const LIVE_REGION_ROLES: readonly string[] = Object.freeze(['status', 'alert', 'log']);

/**
 * Roles that are addressable by role alone (`getByRole('alertdialog')`) when the page holds exactly one: overlays,
 * landmarks and composite widgets. They typically carry no accessible name, which is why a role + name locator
 * cannot capture them, yet a test must reach them to assert what they show or to scope its own assertions.
 */
export const CONTAINER_ROLES: ReadonlySet<string> = new Set([
  'dialog', 'alertdialog', 'menu', 'menubar', 'alert', 'status', 'log', 'tooltip', 'navigation', 'main', 'banner',
  'contentinfo', 'complementary', 'search', 'form', 'region', 'tablist', 'tabpanel', 'toolbar', 'tree', 'grid',
  'table', 'list', 'listbox', 'radiogroup', 'progressbar',
]);

/**
 * The read-only application survey. It may click only the controls the AUT profile lists (discovery.survey.open),
 * and only when the control has one of these roles: a checkbox or a switch changes state when clicked, so it is
 * never opened even when listed.
 */
export const SURVEY_SETTINGS = Object.freeze({
  OPENABLE_ROLES: Object.freeze(['button', 'link', 'tab', 'menuitem']) as readonly string[],
  /** Roles of a control that may declare it opens something (discovery.survey.openDeclared). */
  DECLARED_OPENER_ROLES: Object.freeze(['button', 'tab']) as readonly string[],
  /** Declared openers opened on one page: the survey is a look around, not a crawl of every menu. */
  MAX_DECLARED_PER_PAGE: 8,
  /**
   * A control named for something that changes data or ends the session is never opened on the strength of its
   * markup alone, whatever it declares. It can still be listed by name in the profile by someone who knows it is safe.
   */
  NEVER_OPEN_UNLISTED: /\b(?:delete|remove|discard|destroy|erase|clear|reset|sign\s?out|log\s?out|logout|pay|purchase|buy|submit|send|confirm|approve|reject|assign|save|import|export|upload)\b/i,
  /** Key that closes what a listed control opened. */
  CLOSE_KEY: 'Escape',
  /** Roles whose name is a form field. */
  FIELD_ROLES: Object.freeze(['textbox', 'searchbox', 'spinbutton', 'combobox', 'checkbox', 'radio', 'switch', 'listbox', 'slider']) as readonly string[],
  /** Tags that are a form field whatever their role. */
  FIELD_TAGS: Object.freeze(['input', 'textarea', 'select']) as readonly string[],
  /** Roles that group content and name no control a step could act on. */
  IGNORED_ROLES: Object.freeze(['dialog', 'alertdialog', 'menu', 'menubar', 'navigation', 'main', 'banner', 'contentinfo',
    'complementary', 'search', 'form', 'region', 'tablist', 'tabpanel', 'toolbar', 'tree', 'grid', 'table', 'list',
    'listbox', 'radiogroup', 'progressbar', 'row', 'rowgroup', 'group', 'presentation', 'none']) as readonly string[],
  /**
   * Roles that name an action or a place rather than a record, kept wherever they sit. Every other named element is
   * left out when it is one entry of a repeated structure, where its name is a record's content.
   */
  STRUCTURAL_ROLES: Object.freeze(['button', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'columnheader']) as readonly string[],
});

/** Verified flows: a run of at least MIN_ACTIONS actions that at least MIN_USERS test cases performed identically. */
export const FLOW_SETTINGS = Object.freeze({
  MIN_USERS: 2,
  MIN_ACTIONS: 2,
  NAME_SUFFIX: 'Flow',
});

/** Minimum number of tests in a spec before leading statements they all share are moved into beforeEach. */
export const HOOK_MIN_TESTS = 2;

/** Minimum number of tests that start by signing in before they share one signed-in page instead of signing in each. */
export const SESSION_MIN_TESTS = 2;

/**
 * Review label that keeps a test case out of the shared signed-in session: it gets a fresh page and its own sign-in,
 * so what earlier tests did in the session cannot change its outcome. Matched case-insensitively, ignoring separators.
 */
export const ISOLATED_SESSION_LABEL = 'Isolated Session';

/** Minimum length of a state-name word that must appear in an expected result before its URL path may be asserted. */
export const MIN_STATE_WORD_LENGTH = 3;
