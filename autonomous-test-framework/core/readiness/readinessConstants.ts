'use strict';

/**
 * @fileoverview Application-agnostic patterns and identifiers for the automation-readiness rules.
 */

/** @enum {string} Identifiers of readiness rules (used to route questions and deduplicate them). */
export const READINESS_RULE = Object.freeze({
  NO_EXPECTED_RESULTS: 'NO_EXPECTED_RESULTS',
  STEP_WITHOUT_EXPECTED_RESULT: 'STEP_WITHOUT_EXPECTED_RESULT',
  REVIEWER_MARKER: 'REVIEWER_MARKER',
  REWRITE_MARKER: 'REWRITE_MARKER',
  VAGUE_EXPECTED_RESULT: 'VAGUE_EXPECTED_RESULT',
  UNQUOTED_TEXT: 'UNQUOTED_TEXT',
  TIMING_WITHOUT_TARGET: 'TIMING_WITHOUT_TARGET',
  UNASSERTABLE_OBSERVATION: 'UNASSERTABLE_OBSERVATION',
  INPUT_WITHOUT_DATA: 'INPUT_WITHOUT_DATA',
  STYLE_WITHOUT_PROPERTY: 'STYLE_WITHOUT_PROPERTY',
  LAYOUT_WITHOUT_MEASURE: 'LAYOUT_WITHOUT_MEASURE',
  CREDENTIAL_LITERAL: 'CREDENTIAL_LITERAL',
  PRECONDITION_MISSING: 'PRECONDITION_MISSING',
  UNRESOLVED_BINDING: 'UNRESOLVED_BINDING',
  UNRESOLVED_REQUEST_BODY: 'UNRESOLVED_REQUEST_BODY',
  API_DETAILS: 'API_DETAILS',
  API_AUTH: 'API_AUTH',
  K6_DETAILS: 'K6_DETAILS',
  K6_SLA: 'K6_SLA',
  CREDENTIAL_ENV_VAR: 'CREDENTIAL_ENV_VAR',
  BROWSER_UNSUPPORTED: 'BROWSER_UNSUPPORTED',
  BROWSER_NOT_CONFIGURED: 'BROWSER_NOT_CONFIGURED',
  AUT_BASE_URL: 'AUT_BASE_URL',
  /** Agent 05: the model's audit of the wording of a test case it could not implement in that run. */
  WORDING_AUDIT: 'WORDING_AUDIT',
  /** Agent 05: discovery was interrupted by the network, the application or the model service, not by the test case. */
  DISCOVERY_INTERRUPTED: 'DISCOVERY_INTERRUPTED',
  /** Agent 05 discovery: an element the step names has no verified locator in the state the step runs in. */
  LOCATOR_NOT_FOUND: 'LOCATOR_NOT_FOUND',
  /** Agent 05 discovery: the planner could not reach the state the step needs from verified elements. */
  STATE_NOT_REACHED: 'STATE_NOT_REACHED',
  /** Agent 05 discovery: the precondition could not be established (wrong auth phase, no verified logout...). */
  PRECONDITION_NOT_ESTABLISHED: 'PRECONDITION_NOT_ESTABLISHED',
  /** Agent 05: a data value the step needs has no resolved value. */
  DATA_VALUE_MISSING: 'DATA_VALUE_MISSING',
  /** Agent 05 discovery: a fixture value does not mean what the step says (a "protected" address that is the login page). */
  FIXTURE_SEMANTIC_MISMATCH: 'FIXTURE_SEMANTIC_MISMATCH',
  /** Agent 05: the body used a helper or operation the test case's capabilities do not grant. */
  CAPABILITY_NOT_GRANTED: 'CAPABILITY_NOT_GRANTED',
  /** The test case needs a capability the harness does not support; it is routed to a manual or API lane. */
  CAPABILITY_UNSUPPORTED: 'CAPABILITY_UNSUPPORTED',
  /** Agent 05: the validator rejected the same body twice for the same reasons: the wording and the rules contradict. */
  VALIDATION_CONTRADICTION: 'VALIDATION_CONTRADICTION',
  /** Agent 05 (warning): one clause of an expected-result line could not be asserted; the rest was. */
  PARTIAL_LINE_UNASSERTED: 'PARTIAL_LINE_UNASSERTED',
  /** Agent 05 (warning): the application's text differs from the quoted text only by case, spacing or punctuation. */
  APPLICATION_DIVERGENCE: 'APPLICATION_DIVERGENCE',
  /** Agent 05: the model reported an expected result it could not implement with the contract. */
  MODEL_EXPECTED_RESULT: 'MODEL_EXPECTED_RESULT',
  /** Agent 05: the model reported an element missing from the contract. */
  MODEL_LOCATOR: 'MODEL_LOCATOR',
  /** Agent 05: the model reported a state missing from the contract. */
  MODEL_STATE: 'MODEL_STATE',
  /** Preflight: an AUT profile field could not be inferred and must be supplied. */
  PROFILE_FIELD: 'PROFILE_FIELD',
} as const);

export const K6_SCENARIOS: readonly string[] = Object.freeze(['load', 'stress', 'spike', 'soak']);
export const HTTP_METHODS: readonly string[] = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
export const SLA_PATTERN = /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b/i;
export const REVIEWER_CLARIFICATION_MARKER = /\[REQUIRES CLARIFICATION/i;
export const REVIEWER_REWRITE_MARKER = /\[REWRITTEN-BY-AGENT-03\]/i;

/** Concrete observables: quoted text, a URL path, a data placeholder, a number with a unit, or a hex colour. */
export const QUOTED_TEXT = /"[^"]+"|'[^']+'|“[^”]+”|‘[^’]+’/;
export const URL_PATH = /(?:^|[\s("'])\/[A-Za-z0-9._~\-/]+/;
export const PLACEHOLDER_TOKEN = /\{\{[a-zA-Z][a-zA-Z0-9]*\}\}/;
export const NUMBER_WITH_UNIT = /\b\d+(?:\.\d+)?\s*(?:ms|milliseconds?|s|secs?|seconds?|minutes?|px|characters?|chars?|items?|rows?|results?|times?)\b|\b\d+(?:\.\d+)?\s*%/i;
export const HEX_COLOUR = /#[0-9a-f]{3}(?:[0-9a-f]{3})?\b/i;

/** Outcome wording that states no observable result on its own. */
export const VAGUE_OUTCOME = /\b(properly|correctly|as expected|appropriately|successfully|works|working|is handled|fast|quickly|if applicable)\b/i;

/** Nouns whose expected result is a piece of text that has to be quoted exactly. */
export const TEXT_NOUNS = /\b(message|error|text(?!-)|label|title|heading|notification|toast|alert|dialog|banner|tooltip|warning)\b/i;

/** Elements that carry no text of their own; "an error icon is displayed" has nothing to quote. */
export const NON_TEXT_ELEMENT_NOUNS = /\b(icons?|images?|imgs?|logos?|spinners?|loaders?|avatars?|badges?|checkbox(?:es)?|radio buttons?|toggles?|switch(?:es)?|progress bars?|charts?|graphs?|thumbnails?|svgs?)\b/i;

/** The verb that ends the subject of an expected result ("<subject> is displayed …"). */
export const SUBJECT_VERB = /\b(is|are|was|were|appears?|shows?|displays?|becomes?|remains?|stays?|should|must|will|gets?)\b/i;

/** Words that start a phrase qualifying the subject ("an error message with an icon", "the banner below the form"). */
export const SUBJECT_QUALIFIER = /\b(?:with|alongside|next to|beside|near|inside|within|in|on|under|below|above|of|for|containing)\b/i;

/** An element going away: asserted by its absence, so there is no text to quote. */
export const ABSENCE_OUTCOME = /\b(no longer (?:displayed|shown|visible|present)|(?:is|are) not (?:displayed|shown|visible|present)|disappears?|(?:is|are|gets?) (?:hidden|removed|dismissed|cleared)|not rendered)\b/i;

/** An element state asserted without text (masked input, disabled button, checked box). */
export const ELEMENT_STATE = /\b(masked|enabled|disabled|checked|unchecked|focused|read-?only|editable|empty)\b/i;

/** A time limit, and the UI targets that make a time limit observable. */
export const TIMING_CLAUSE = /\bwithin\s+\d+(?:\.\d+)?\s*(?:ms|milliseconds?|s|secs?|seconds?)\b/i;
export const UI_TARGET_NOUNS = /\b(page|screen|view|dialog|message|button|field|input|element|list|banner|heading|form|table|link|image|icon)\b/i;

/** Observations a browser-level UI test cannot make. */
/** Local storage: the one unsupported-looking subject the storage helpers can actually poll, by key. */
export const LOCAL_STORAGE = /\blocal ?storage\b/i;

/** Accessibility facts the DOM exposes; a line about assistive technology that names one is assertable after all. */
export const A11Y_ATTRIBUTE = /\b(?:alt text|aria-[a-z]+|role\s*=|hidden from assistive|programmatically associated|label(?:led)? for|accessible name)\b/i;

export const UNSUPPORTED_OBSERVATION = /\b(local ?storage|session ?storage|cookies?|database|db record|e-?mail (?:is )?sent|inbox|server logs?|log files?|backend|audit log|screen ?readers?|assistive technolog(?:y|ies)|(?:native|browser)(?: browser)? tooltips?)\b/i;

/** A colour: an exact value, a named colour an element is shown in, or the word itself. */
export const EXACT_COLOUR = /#[0-9a-f]{3}(?:[0-9a-f]{3})?\b|\brgba?\(/i;
export const COLOUR_STATEMENT = /\bcolou?r(?:ed|s)?\b|\b(?:in|is|are|to|turns?|becomes?)\s+(?:red|green|blue|yellow|orange|amber|purple|pink|gr[ae]y|black|white)\b/i;

/** The CSS property a colour is verified on; "colour" alone names none ("styled with colour #E2453C"). */
export const COLOUR_PROPERTY = /\b(?:background|border|outline|fill|stroke|text|font)(?:[- ]colou?r)?\b|\bcolor\s*(?:property|:)/i;

/** Layout wording that names no property and no measure ("the form is centered on the page"). */
export const LAYOUT_OUTCOME = /\b(?:cent(?:ered|red)|(?:left|right|top|bottom|cent(?:er|re))?[- ]?aligned|evenly spaced)\b/i;

/**
 * A quoted literal a step presents as a credential the application accepts ("the valid password 'admin'"). Such a value
 * is account data: it belongs to the environment, behind a placeholder, never to the test case text.
 */
export const CREDENTIAL_LITERAL = /\b(?:valid|registered|working|correct|existing|real|actual)\s+(?:[a-z-]+\s+){0,2}?(?:e-?mail(?: address)?|password|passcode|username|user name|credentials?|token|api key)\b[^.{}"'“‘]{0,40}("[^"]+"|'[^']+'|“[^”]+”|‘[^’]+’)/i;

/** Actions that enter a value. */
export const INPUT_VERBS = /\b(enters?|types?|fills?|inputs?|selects?|chooses?|uploads?|pastes?)\b/i;
