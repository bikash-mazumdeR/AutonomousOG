/**
 * @fileoverview Shared constants for Agent 02 — Test Case Generator.
 */

import * as path from 'path';

// Shared with Agent 03, which reviews the same coverage: one definition, so the two cannot disagree.
export { MIN_TC_BY_RISK, SMOKE_REQUIRED_RISKS, isClientErrorStatus } from '../../core/coverage/coverageMinimums';

export const STAGE_ID = '02-test-case-generator';
export const STAGE_NAME = 'Test Case Generator';
export const STAGE_NUMBER = '02';
export const NEXT_STAGE = '03-test-case-reviewer';
export const SKILL_PATH = path.resolve(__dirname, '../../skills/test-case-generation.md');
export const LEARNINGS_PATH = path.resolve(__dirname, 'LEARNINGS.md');

/** @enum {string} Test case types — values are consumed verbatim by Agents 03/04/05. */
export const TC_TYPE = Object.freeze({
  POSITIVE: 'Positive',
  NEGATIVE: 'Negative',
  EDGE: 'Edge',
  API: 'API',
  PERFORMANCE: 'Performance',
});

/** @enum {string} Priorities accepted by Agent 03. */
export const PRIORITY = Object.freeze({
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
});

/** @enum {string} Normalised feature risk levels. */
export const RISK_LEVEL = Object.freeze({
  CRITICAL: 'CRITICAL',
  HIGH: 'HIGH',
  MEDIUM: 'MEDIUM',
  LOW: 'LOW',
});

export type RiskLevel = keyof typeof RISK_LEVEL;

/** @enum {string} Story testability values from Agent 01. */
export const TESTABILITY = Object.freeze({
  AUTOMATABLE: 'AUTOMATABLE',
  PARTIAL: 'PARTIAL',
  MANUAL_ONLY: 'MANUAL_ONLY',
});


/** UI test types the user selects per run; each selected type needs at least MIN_TC_PER_STORY_PER_TYPE per story. */
export const SELECTABLE_UI_TYPE_TAGS: readonly string[] = Object.freeze(['positive', 'negative', 'edge']);

/** Every selected UI type is generated at least this many times per user story. */
export const MIN_TC_PER_STORY_PER_TYPE = 1;

const DEFAULT_MAX_TC_PER_STORY_PER_TYPE = 4;

/**
 * Upper bound of scenarios per type per story (caps output tokens). Override with AGENT02_MAX_TC_PER_TYPE.
 * A story is never capped below its number of acceptance criteria and business rules, so a large story (one per
 * documented user story) can still cover every criterion.
 * @param {number} [requirementCount] - Acceptance criteria + business rules of the story
 * @returns {number}
 */
export function maxTcPerStoryPerType(requirementCount = 0): number {
  const configured = Number(process.env.AGENT02_MAX_TC_PER_TYPE);
  const base = Number.isInteger(configured) && configured >= MIN_TC_PER_STORY_PER_TYPE ? configured : DEFAULT_MAX_TC_PER_STORY_PER_TYPE;
  return Math.max(base, requirementCount);
}

/**
 * App-agnostic wording of a failure outcome. A @positive scenario asserting one of these verifies
 * @negative behaviour — the classic way an LLM smuggles excluded negatives past the type filter.
 * Negated forms ("no error", "without an error") are stripped before matching.
 */
export const FAILURE_OUTCOME_PATTERN = new RegExp(
  '\\b(?:error|errors|invalid|locked[ -]?out|denied|rejected|forbidden|unauthori[sz]ed|fails?|failed|failure'
  + '|is required|are required|do(?:es)? not match|not (?:redirected|allowed|permitted|logged in|authenticated|granted))\\b',
  'i',
);

/** Negated failure phrases that describe a success outcome ("no error message is displayed"). */
export const NEGATED_FAILURE_PHRASE = /\b(?:no|without(?: an?| any)?|not display(?:ing)?(?: an?| any)?)\s+(?:\w+\s+){0,2}?(?:error|errors|failure)s?\b/gi;

/**
 * Output line declaring a criterion no scenario covers: "# UNCOVERED AC-3: @negative" (only an excluded type could
 * verify it) or "# UNCOVERED AC-3: @code-only" (the criterion is not observable: see NOT_AUTOMATABLE_DECLARATIONS).
 */
export const UNCOVERED_DECLARATION = /^#\s*UNCOVERED\s+((?:AC|BR)-\d+)\s*:\s*@?([a-z][a-z-]*)/i;

/**
 * UNCOVERED declarations for criteria no test can verify through the application: observable only in code or
 * configuration, of unknown observability, or stating a backend fact. They are reported as "not automatable", never
 * as a coverage gap.
 */
export const NOT_AUTOMATABLE_DECLARATIONS: ReadonlySet<string> = new Set(['code-only', 'unknown', 'unobservable']);

/**
 * The Given step a scenario for a simulated-gateway criterion must open with, so the gateway shape it needs is
 * explicit: "Given the gateway is simulated to answer 500 with an empty body". Such a scenario is tagged
 * @cap-network-simulate and routed to manual verification at review; generated tests never mock.
 */
export const SIMULATED_GATEWAY_GIVEN = /^the gateway is simulated to (answer|respond|fail|be unreachable|delay)\b/i;

/** The simulated-gateway Given, as the prompt shows it. */
export const SIMULATED_GATEWAY_GIVEN_FORM = 'Given the gateway is simulated to answer <status> with <body>';


/** Gherkin type tag → test case type. Exactly one per scenario. */
export const TYPE_TAGS: Readonly<Record<string, string>> = Object.freeze({
  positive: TC_TYPE.POSITIVE,
  negative: TC_TYPE.NEGATIVE,
  edge: TC_TYPE.EDGE,
  api: TC_TYPE.API,
  performance: TC_TYPE.PERFORMANCE,
});

/** Gherkin label tag → stored label (Agent 03 matches the "Smoke" spelling). Order is canonical. */
export const LABEL_TAGS: Readonly<Record<string, string>> = Object.freeze({
  smoke: 'Smoke',
  regression: 'Regression',
  functional: 'Functional',
  ui: 'UI',
  security: 'Security',
  accessibility: 'Accessibility',
  'error-handling': 'Error-Handling',
});


export const K6_SCENARIOS: readonly string[] = Object.freeze(['load', 'stress', 'spike', 'soak']);
export const HTTP_METHODS: readonly string[] = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
export const API_INTEGRATION_TYPES: readonly string[] = Object.freeze(['REST_API', 'GRAPHQL']);

/** @enum {string} Prefixes of story-local requirement ids. */
export const REQUIREMENT_REF_PREFIX = Object.freeze({
  AC: 'AC',
  BR: 'BR',
});

/** Structured tag patterns (tags are lower-cased by the parser). */
export const TAG_PATTERN = Object.freeze({
  REQUIREMENT_REF: /^(ac|br)-(\d+)$/,
  INTEGRATION: /^int-[a-z0-9-]+$/,
  METHOD: /^method-([a-z]+)$/,
  STATUS: /^status-(\d{3})$/,
  TC_KEY: /^tc-(?:[a-z0-9]+-)*\d+$/,
  /** A capability the scenario needs beyond the page's DOM: "@cap-network-observe" (core/capabilities). */
  CAPABILITY: /^cap-([a-z-]+)$/,
  /** The automation lane the reviewer routed the test case to, written back on feature files only. */
  LANE: /^lane-([a-z]+)$/,
});

/** Tags written by the feature-file renderer that carry no generation meaning. */
export const IGNORED_TAGS: ReadonlySet<string> = new Set(['obsolete', 'held', 'manual']);

export const TEST_DATA_LINE = /^with test data\s+"(.*)"$/i;
export const PLACEHOLDER_TOKEN = /\{\{[^{}]*\}\}/g;
export const VALID_PLACEHOLDER = /^\{\{[a-zA-Z][a-zA-Z0-9]*\}\}$/;

/** Agent 03 raises a BLOCKER for names shorter than 10 characters. */
export const TITLE_LENGTH = Object.freeze({ MIN: 10, MAX: 120 });

/** Out-of-scope phrases shorter than this are too generic to match safely. */
export const MIN_OUT_OF_SCOPE_PHRASE_LENGTH = 12;

/** Temperature 0 + a fixed seed keep generation reproducible for identical inputs. */
export const LLM_SETTINGS = Object.freeze({
  TEMPERATURE: 0,
  SEED: 42,
  MAX_TOKENS: 8192,
});

export const MAX_REJECTION_FEEDBACK_IN_PROMPT = 5;

/** Memory improvement rules with this appliesTo value apply to every stage. */
export const ALL_STAGES = 'ALL';

/** CLI/UI skip option → excluded type tag. */
export const SKIP_OPTIONS: Readonly<Record<string, string>> = Object.freeze({
  'skip-positive': 'positive',
  'skip-negative': 'negative',
  'skip-edge': 'edge',
  'skip-api': 'api',
  'skip-perf': 'performance',
});

/** Run option that turns the application survey off for one run (--no-survey). */
export const NO_SURVEY_OPTION = 'no-survey';

/** How the application survey is presented to the model. */
export const SURVEY_PROMPT = Object.freeze({
  /** Hard cap on the survey lines sent with one story; the least relevant names are dropped first. */
  MAX_LINES: 120,
  /** Marker of the skill lines that apply only with a survey: `<!-- type:survey -->` (see prompts/systemPrompt.ts). */
  SKILL_MARKER: 'survey',
  SECTION_TITLE: 'APPLICATION SURVEY — names the running application shows; for step ACTIONS only',
  RULES: Object.freeze([
    'Rule 1: in a Given/When ACTION, name a control exactly as it is listed here, in double quotes.',
    'Rule 2: NEVER take the wording of a Then expected result from this survey. Expected results come only from the '
      + 'acceptance criteria and business rules above, in their wording.',
    'Rule 3: when a criterion names something this survey does not list, write the step as the requirement states it. '
      + 'The survey shows only the pages it opened; a name missing here is not proof that it does not exist.',
  ]) as readonly string[],
});

/**
 * Shortest quoted text that counts as wording taken from the survey when it turns up in an expected result. Shorter
 * text ("OK", "No") occurs inside too many names to say where it came from.
 */
export const MIN_SURVEY_WORDING_LENGTH = 4;

/** How the names a requirement quotes are compared with the surveyed pages. */
export const DIFFERENCE_MATCH = Object.freeze({
  /** Least share of words (shared / all distinct) for a surveyed name to be offered as the closest match. */
  CLOSEST_MIN_OVERLAP: 0.33,
  /** A quoted text longer than this is a sentence — a message or a description — not the name of a control. */
  MAX_NAME_WORDS: 6,
  MAX_NAME_LENGTH: 60,
});

/** Limits of the answers the application survey may suggest for an open question (analysis/surveyAnswers.ts). */
export const SURVEY_SUGGESTION = Object.freeze({
  /**
   * Kinds of question the survey can speak to: what something is called and where it is. Never an expected result,
   * a data value or a credential — what should happen is the requirement's to say. Questions about a state or a
   * precondition are left out too: they quote the names of discovered states, not names a page shows.
   */
  KINDS: Object.freeze(['LOCATOR', 'ELEMENT_IDENTIFICATION']) as readonly string[],
  MAX_NAME_LENGTH: 60,
  MAX_NAME_WORDS: 6,
  /** Names looked up for one question, and places listed for one name. */
  MAX_NAMES: 4,
  MAX_PLACES: 3,
});
