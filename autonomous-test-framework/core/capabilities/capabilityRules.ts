'use strict';

/**
 * @fileoverview Deterministic capability classifier: reads a test case's wording (and, when known, the observability
 * of the criteria it covers) and lists the capabilities the test needs beyond the page's DOM. Application-agnostic —
 * it looks at the kind of claim a step makes, never at a product. Agent 03 cross-checks Agent 02's tags with it and
 * Agent 05 falls back to it when an artifact carries no tags.
 */

import { ReadinessInput } from '../readiness/readinessTypes';
import {
  CAPABILITY, Capability, CapabilityDemand, uniqueCapabilities,
} from './capabilities';

/** Bump when a pattern changes so stored verdicts can be told apart from fresh ones. */
export const CAPABILITY_CLASSIFIER_VERSION = '1.0.0';

/** Observability of an acceptance criterion, as Agent 01 records it from the requirement's evidence tags. */
export const OBSERVABILITY = Object.freeze({
  UI: 'UI',
  UI_SIMULATED: 'UI_SIMULATED',
  CODE_ONLY: 'CODE_ONLY',
  API: 'API',
  UNKNOWN: 'UNKNOWN',
} as const);

export type Observability = typeof OBSERVABILITY[keyof typeof OBSERVABILITY];

/** Where in the test case a pattern is looked for. */
type Scope = 'precondition' | 'action' | 'expected';

interface CapabilityPattern {
  capability: Capability;
  pattern: RegExp;
  scopes: readonly Scope[];
}

const ALL: readonly Scope[] = ['precondition', 'action', 'expected'];
const OUTCOMES: readonly Scope[] = ['action', 'expected'];

/** A gateway, server or backend as the subject of a response claim; "api" only as a word, not inside a host name. */
const GATEWAY_SUBJECT = '(?:gateway|server|backend|api(?=\\s)|[\\w-]+\\s+call)';

/**
 * Patterns are case-insensitive. Each alternative is anchored on a word that makes the claim about the capability
 * (a request, a response, a storage area, a viewport…) so ordinary UI wording does not match.
 */
export const CAPABILITY_PATTERNS: readonly CapabilityPattern[] = Object.freeze([
  {
    capability: CAPABILITY.NETWORK_OBSERVE,
    scopes: OUTCOMES,
    pattern: new RegExp([
      '\\b(?:exactly\\s+)?(?:one|two|three|\\d+|no|a single)\\s+(?:requests?|POST|GET|PUT|PATCH|DELETE)\\b',
      '\\brequests?\\s+(?:is|are)\\s+(?:sent|made|issued)\\b',
      '\\bissues?\\s+(?:[\\w-]+\\s+){0,2}(?:GET|POST|PUT|PATCH|DELETE|requests?)\\b',
      '\\bsent to the (?:gateway|server|backend|endpoint)\\b',
      '\\bno (?:gateway |network |api |http )?requests?\\b',
      '\\bbearer token\\b',
      '\\brequest (?:body|header|payload)\\b',
      '\\b(?:POST|GET|PUT|PATCH|DELETE)\\s+(?:https?:\\/\\/\\S+|\\/\\S+)',
      '\\bform is not submitted\\b',
    ].join('|'), 'i'),
  },
  {
    capability: CAPABILITY.NETWORK_SIMULATE,
    scopes: ALL,
    pattern: new RegExp([
      `\\b${GATEWAY_SUBJECT}\\b[^.]{0,80}?\\b(?:returns?|responds?|answers?|replies|rejects?|is unreachable|fails?|times? out|is simulated|simulated)\\b`,
      '\\b(?:non-2xx|2xx|[45]\\d\\d)\\b[^.]{0,40}?\\b(?:response|body)\\b',
      '\\b(?:empty body|non-JSON body|malformed response|network failure|network error|offline|unreachable)\\b',
      '\\b(?:in[- ]flight|while the request is pending|request is pending)\\b',
      '\\bsimulat(?:e|ed|ing|ion)\\b',
    ].join('|'), 'i'),
  },
  {
    capability: CAPABILITY.STORAGE_READ,
    scopes: ['expected'],
    pattern: /\b(?:local ?storage|session ?storage|browser storage|cookies?|indexeddb)\b|\b(?:nothing|token|value|record|session) (?:is|are|gets?) (?:stored|persisted|written)\b|\bnothing is stored\b|\bstorage (?:contains|holds|has|is empty|is cleared)\b|\bstored keys?\b/i,
  },
  {
    capability: CAPABILITY.STORAGE_SEED,
    scopes: ['precondition'],
    pattern: /\b(?:set|seed|write|back-?dated?|inject|place|plant|with|whose|holds?|contains?)\b[^.]{0,60}\b(?:local ?storage|session ?storage|cookie)\b|\b(?:local ?storage|session ?storage|cookie)\b[^.]{0,60}\b(?:in the past|expired|back-?dated)\b|\bremembered session\b[^.]*\b(?:past|expired)\b/i,
  },
  {
    capability: CAPABILITY.CLOCK,
    scopes: ALL,
    pattern: /\b\d+\s*(?:day|hour|minute)s?\s+(?:ahead|in the future|from now|later)\b|\b(?:past its expiry|expired session|has expired|expires after \d+|\d+-day expiry|in the past|time travel|advance the clock|clock is advanced)\b/i,
  },
  {
    capability: CAPABILITY.VIEWPORT,
    scopes: ALL,
    pattern: /\b(?:viewport|resizes?d?|breakpoints?|responsive|stacked above|two columns|side by side|horizontal (?:scroll|overflow)|on mobile|on tablet|narrow(?:er)? (?:screen|window)|\d{3,4}\s?px (?:or wider|or narrower|wide)|width (?:of|below|above|under|over) \d{3,4})\b/i,
  },
  {
    capability: CAPABILITY.KEYBOARD_NAV,
    scopes: OUTCOMES,
    pattern: /\b(?:tab order|tabs? through|tab sequence|focus order|shift\s*\+\s*tab|press(?:es|ing)?\s+(?:the\s+)?(?:Tab|Escape|Esc|Space|Arrow\w*)\b)/i,
  },
  {
    capability: CAPABILITY.CSS_STYLE,
    scopes: ['expected'],
    pattern: /#[0-9a-f]{3}(?:[0-9a-f]{3})?\b|\brgba?\(|\bcolou?r(?:ed|s)?\b|\b(?:in|is|are|to|turns?|becomes?)\s+(?:red|green|blue|yellow|orange|amber|purple|pink|gr[ae]y|black|white|navy|teal)\b|\b(?:full-width|faded|cursor|not-allowed|underlined?|on hover|hover|animation|shake|gradient|rounded|max-width|font|bold|navy|teal|pink|light blue|dark red|styled|styling|cent(?:ered|red)|(?:left|right|top|bottom)[- ]aligned|evenly spaced)\b/i,
  },
  {
    capability: CAPABILITY.MULTI_CONTEXT,
    scopes: ALL,
    pattern: /\b(?:new tab|second tab|another tab|new window|incognito|private window|second browser|two sessions|simultaneous(?:ly)?|in parallel)\b/i,
  },
  {
    capability: CAPABILITY.EXTERNAL,
    scopes: ['expected'],
    pattern: /\b(?:e-?mail (?:is )?(?:sent|received|delivered)|inbox|opens the mail client|mail client|sms|push notification|file is downloaded|downloads? (?:the )?file|download (?:starts|begins))\b/i,
  },
  {
    capability: CAPABILITY.UNOBSERVABLE,
    scopes: ['expected'],
    pattern: /\b(?:database|db record|server logs?|log files?|audit log|console (?:warning|error|log)|hashed|encrypted|in memory|back-?off|retry schedule|cached (?:in|to) memory|internally|screen ?readers?|assistive technolog(?:y|ies))\b/i,
  },
]);

/** Accessibility facts the DOM exposes; a line about assistive technology that names one of these is assertable. */
export const A11Y_ATTRIBUTE = /\b(?:alt text|aria-[a-z]+|role\s*=|hidden from assistive|programmatically associated|label(?:led)? for|accessible name)\b/i;

/** Line-level demand for one scope of one step. */
function demandsIn(text: string, scope: Scope, stepIndex: number | undefined, out: CapabilityDemand[]): void {
  if (!text) return;
  for (const { capability, pattern, scopes } of CAPABILITY_PATTERNS) {
    if (!scopes.includes(scope)) continue;
    const match = text.match(pattern);
    if (!match) continue;
    if (capability === CAPABILITY.UNOBSERVABLE && A11Y_ATTRIBUTE.test(text) && /assistive|screen ?reader/i.test(match[0])) continue;
    out.push({ capability, stepIndex, evidence: match[0], source: 'RULE' });
  }
}

/** Facts beyond the readiness input the classifier can use when they are known. */
export interface ClassifyOptions {
  /** Test case type as Agent 02 records it (UI | API | K6). */
  type?: string;
  /** Story-local requirement refs the test case covers ("AC-5"). */
  requirementRefs?: readonly string[];
  /** Observability of each criterion, from Agent 01's evidence tags. */
  criteriaObservability?: ReadonlyMap<string, Observability> | Record<string, Observability>;
}

function observabilityOf(ref: string, source: ClassifyOptions['criteriaObservability']): Observability | undefined {
  if (!source) return undefined;
  return source instanceof Map ? source.get(ref) : (source as Record<string, Observability>)[ref];
}

/**
 * Capability demands a test case's wording and criteria make, in step order. Returns an empty list for a test case
 * that needs only the DOM.
 * @param {ReadinessInput} input - The test case as the readiness rules see it
 * @param {ClassifyOptions} [options]
 * @returns {CapabilityDemand[]}
 */
export function classifyCapabilityDemands(input: ReadinessInput, options: ClassifyOptions = {}): CapabilityDemand[] {
  const demands: CapabilityDemand[] = [];
  if (String(options.type || '').toUpperCase() === 'API') {
    demands.push({ capability: CAPABILITY.API_DIRECT, evidence: 'type: API', source: 'RULE' });
  }
  demandsIn(input.precondition || '', 'precondition', 0, demands);
  for (const step of input.steps || []) {
    demandsIn(step.action, 'action', step.index, demands);
    for (const line of step.expected || []) demandsIn(line, 'expected', step.index, demands);
  }
  const refs = options.requirementRefs || [];
  const observed = refs
    .map((ref) => ({ ref, observability: observabilityOf(ref, options.criteriaObservability) }))
    .filter((r): r is { ref: string; observability: Observability } => !!r.observability);
  for (const { ref, observability } of observed) {
    if (observability === OBSERVABILITY.UI_SIMULATED) {
      demands.push({ capability: CAPABILITY.NETWORK_SIMULATE, evidence: `${ref} is UI_SIMULATED`, source: 'EVIDENCE' });
    } else if (observability === OBSERVABILITY.API && String(options.type || '').toUpperCase() !== 'API') {
      demands.push({ capability: CAPABILITY.NETWORK_OBSERVE, evidence: `${ref} is API`, source: 'EVIDENCE' });
    }
  }
  if (observed.length > 0 && observed.every((r) => r.observability === OBSERVABILITY.CODE_ONLY)) {
    demands.push({ capability: CAPABILITY.UNOBSERVABLE, evidence: `${observed.map((r) => r.ref).join(', ')} CODE_ONLY`, source: 'EVIDENCE' });
  }
  return demands;
}

/**
 * The distinct capabilities behind a list of demands, UI_DOM first.
 * @param {CapabilityDemand[]} demands
 * @returns {Capability[]}
 */
export function capabilitiesOf(demands: readonly CapabilityDemand[]): Capability[] {
  return uniqueCapabilities(demands.map((d) => d.capability));
}

/**
 * Steps whose wording demands a capability, for messages ("step 2 needs NETWORK_SIMULATE").
 * @param {CapabilityDemand[]} demands
 * @param {Capability} capability
 * @returns {number[]}
 */
export function stepsDemanding(demands: readonly CapabilityDemand[], capability: Capability): number[] {
  return [...new Set(demands.filter((d) => d.capability === capability && d.stepIndex !== undefined).map((d) => d.stepIndex as number))].sort((a, b) => a - b);
}
