'use strict';

/**
 * @fileoverview Gives every gap Agent 05 reports a rule id, and a fix hint where code knows the fix. A gap without a
 * rule id becomes a free-text note at the owning stage that nobody acts on; with one, its answer is applied to the
 * step it is about, and a generatable hint lets the pipeline close it without asking anyone.
 */

import { READINESS_RULE } from '../../../core/readiness/readinessConstants';
import {
  FIX_HINT_KIND, FixHint, MissingItem, MissingKind,
} from '../../../core/readiness/readinessTypes';
import { VALUE_CLASS, classifyPlaceholder } from '../../04-test-data-generator/placeholderIntent';

/** Who noticed the gap: the deterministic code paths of this stage, or the model's NEEDS_CONTEXT reply. */
export type GapOrigin = 'discovery' | 'readiness' | 'validator' | 'model';

/** Rule ids for gaps noticed by code, by kind. */
const CODE_RULES: Readonly<Partial<Record<MissingKind, string>>> = Object.freeze({
  LOCATOR: READINESS_RULE.LOCATOR_NOT_FOUND,
  STATE: READINESS_RULE.STATE_NOT_REACHED,
  PRECONDITION: READINESS_RULE.PRECONDITION_NOT_ESTABLISHED,
  DATA: READINESS_RULE.DATA_VALUE_MISSING,
  EXPECTED_RESULT: READINESS_RULE.VAGUE_EXPECTED_RESULT,
  UNASSERTABLE: READINESS_RULE.UNASSERTABLE_OBSERVATION,
  AUTH: READINESS_RULE.CREDENTIAL_ENV_VAR,
  ENDPOINT: READINESS_RULE.API_DETAILS,
  SLA: READINESS_RULE.K6_SLA,
  AUT_UNREACHABLE: READINESS_RULE.AUT_BASE_URL,
  BROWSER: READINESS_RULE.BROWSER_NOT_CONFIGURED,
});

/** Rule ids for gaps the model reported, by kind; the rest fall back to the code rules. */
const MODEL_RULES: Readonly<Partial<Record<MissingKind, string>>> = Object.freeze({
  LOCATOR: READINESS_RULE.MODEL_LOCATOR,
  STATE: READINESS_RULE.MODEL_STATE,
  EXPECTED_RESULT: READINESS_RULE.MODEL_EXPECTED_RESULT,
  UNASSERTABLE: READINESS_RULE.MODEL_EXPECTED_RESULT,
  AUTH: READINESS_RULE.PRECONDITION_NOT_ESTABLISHED,
  PRECONDITION: READINESS_RULE.PRECONDITION_NOT_ESTABLISHED,
  DATA: READINESS_RULE.DATA_VALUE_MISSING,
});

/** Rules whose gap is about a data token a stage can produce. */
const DATA_TOKEN_RULES: ReadonlySet<string> = new Set([
  READINESS_RULE.CREDENTIAL_ENV_VAR, READINESS_RULE.UNRESOLVED_BINDING, READINESS_RULE.DATA_VALUE_MISSING,
]);

const PLACEHOLDER = /\{\{([a-zA-Z][a-zA-Z0-9]*)\}\}/;
const STEP_IN_DETAIL = /\bStep (\d+)\b/;

/** Facts the classifier can use to fill a fix hint, when the caller has them. */
export interface GapFacts {
  /** Observed `href` of each link discovery saw, by the link's accessible name or text. */
  hrefByName?: ReadonlyMap<string, string>;
}

/**
 * Rule id for a gap by its kind and who noticed it.
 * @param {MissingKind} kind
 * @param {GapOrigin} origin
 * @returns {string}
 */
export function ruleIdFor(kind: MissingKind, origin: GapOrigin): string {
  const modelRule = origin === 'model' ? MODEL_RULES[kind] : undefined;
  return modelRule || CODE_RULES[kind] || READINESS_RULE.VAGUE_EXPECTED_RESULT;
}

/** The placeholder a gap is about, from its subject or its detail. */
function placeholderOf(item: MissingItem): string | undefined {
  const match = `${item.subject || ''}\n${item.detail || ''}`.match(PLACEHOLDER);
  return match ? match[0] : undefined;
}

/**
 * A data fix hint for a placeholder whose words say it is a deliberate input ("invalidPassword", "wrongEmail"): the
 * test data stage can generate such a value without asking anyone, whatever the gap said.
 */
function dataFixHint(item: MissingItem): FixHint | undefined {
  if (!item.ruleId || !DATA_TOKEN_RULES.has(item.ruleId)) return undefined;
  const token = placeholderOf(item);
  const name = token?.match(PLACEHOLDER)?.[1];
  if (!name || classifyPlaceholder(name) !== VALUE_CLASS.GENERATABLE) return undefined;
  return {
    kind: FIX_HINT_KIND.DATA, binding: token, generatable: true, source: 'agent04', suggestion: `Generate a value for ${token}: its name says it is a deliberate input.`,
  };
}

/** A locator fix hint when discovery observed a link with the name the gap gives. */
function hrefFixHint(item: MissingItem, facts: GapFacts): FixHint | undefined {
  if (!facts.hrefByName || !item.names?.length) return undefined;
  const name = item.names.find((candidate) => facts.hrefByName?.has(candidate));
  const href = name ? facts.hrefByName.get(name) : undefined;
  if (!name || !href) return undefined;
  return {
    kind: FIX_HINT_KIND.LOCATOR, generatable: true, source: 'discovery', value: { name, href }, suggestion: `Discovery observed a link "${name}" with href ${href}.`,
  };
}

/**
 * The gap with a rule id (kept when it has one), a step index taken from its detail when it names a step, and a
 * fix hint where code knows the fix.
 * @param {MissingItem} item
 * @param {GapOrigin} origin
 * @param {GapFacts} [facts]
 * @returns {MissingItem}
 */
export function classifyGap(item: MissingItem, origin: GapOrigin, facts: GapFacts = {}): MissingItem {
  const step = item.stepIndex ?? (item.detail?.match(STEP_IN_DETAIL) ? Number(item.detail.match(STEP_IN_DETAIL)?.[1]) : undefined);
  const classified: MissingItem = {
    ...item,
    ruleId: item.ruleId || ruleIdFor(item.kind, origin),
    ...(step !== undefined && item.stepIndex === undefined ? { stepIndex: step } : {}),
  };
  const fixHint = classified.fixHint || dataFixHint(classified) || hrefFixHint(classified, facts);
  return fixHint ? { ...classified, fixHint } : classified;
}

/**
 * Classifies every gap of a list.
 * @param {MissingItem[]} items
 * @param {GapOrigin} origin
 * @param {GapFacts} [facts]
 * @returns {MissingItem[]}
 */
export function classifyGaps(items: readonly MissingItem[], origin: GapOrigin, facts: GapFacts = {}): MissingItem[] {
  return items.map((item) => classifyGap(item, origin, facts));
}

/**
 * Observed hrefs by link name, from a page map's elements, for `hrefFixHint`.
 * @param {Array<{ elements: Array<{ accessibleName?: string; args?: string[]; observed?: { attributes: Record<string, string> } }> }>} states
 * @returns {Map<string, string>}
 */
export function hrefFactsFrom(states: ReadonlyArray<{ elements: ReadonlyArray<{ accessibleName?: string; args?: string[]; observed?: { attributes: Record<string, string> } }> }>): Map<string, string> {
  const hrefByName = new Map<string, string>();
  for (const state of states) {
    for (const element of state.elements) {
      const href = element.observed?.attributes?.href;
      if (!href) continue;
      [element.accessibleName, ...(element.args || [])].filter((name): name is string => !!name).forEach((name) => {
        if (!hrefByName.has(name)) hrefByName.set(name, href);
      });
    }
  }
  return hrefByName;
}
