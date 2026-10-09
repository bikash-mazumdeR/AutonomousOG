'use strict';

/**
 * @fileoverview Live DOM discovery harness. Opens the application under test with Playwright, inventories
 * interactive and assertable elements, and keeps only locators that resolve to exactly one element.
 * Application-agnostic: every application fact comes from the running application and the AUT profile.
 */

import {
  chromium, errors as playwrightErrors, selectors, Browser, BrowserContext, Page, Locator,
} from '@playwright/test';
import * as path from 'path';
import {
  ACCOUNT_IDENTIFIER_MEMBER, CONTAINER_ROLES, CONTENT_NAMED_ROLES, DISCOVERY_MARK_ATTRIBUTE, DISCOVERY_SETTINGS, DYNAMIC_ID_HEURISTICS,
  ELEMENT_OP, LIVE_REGION_ROLES, OVERLAY_ROLES, PAGE_OP, UPLOAD_OPERATION,
} from '../constants';
import { AuthStrategy, ExtraLocator } from '../../../core/aut/AutProfile';
import { KnownSecret, secretsIn } from '../../../core/aut/knownSecrets';
import {
  ActionVia, AuthPhase, LocatorStrategy, ObservedRequest, ObservedStorageKey, PageElement, PageState, StateOverlay, StateVariant,
  authPhaseOf, stateKey, stateNameFor, toCamel, uniqueName, locatorSignature,
} from './pageMap';
import {
  ActionContext, OBSERVED_ATTRIBUTES, STORAGE_SNAPSHOT_SCRIPT, StorageEntry, observeRequest, observeStorage, storageDiff,
} from './observers';

/** Element facts collected in the browser. */
export interface RawElement {
  tag: string;
  role?: string;
  /** Accessible name as Playwright computes it, so a role locator built from it matches. */
  name?: string;
  testId?: string;
  id?: string;
  label?: string;
  placeholder?: string;
  /**
   * Text of the `<label>` directly before the element when that label is not associated with any control — the way
   * many component libraries lay out a field. The element takes no accessible name from it, so it is addressed
   * through the label's position rather than by role or label.
   */
  besideLabel?: string;
  text?: string;
  inputType?: string;
  /**
   * The element is outside the accessibility tree — `aria-hidden`, or covered by a modal overlay that hides
   * the rest of the page. Role locators cannot reach it; text, placeholder and id locators still can.
   */
  ariaHidden?: boolean;
  /**
   * Plain text with no role of its own — a dialog's description, a toast's message — collected inside an open
   * overlay or a live region only, so a test can assert what that overlay or message says. Addressed by its text.
   */
  staticText?: boolean;
  /** The text sits in a live region: a status message the application shows after an action and removes on its own. */
  live?: boolean;
  /**
   * Static text that shares its element with other content — a bare run of text beside a child element. No element
   * has exactly this text, so it is addressed as the element whose text contains it.
   */
  partialText?: boolean;
}

/** Discovery session options (from the AUT profile). */
export interface DiscoveryOptions {
  baseURL: string;
  testIdAttribute?: string;
  dynamicIdPatterns: RegExp[];
  headless?: boolean;
  /** Profile-declared locators for elements discovery cannot identify by itself. */
  extraLocators?: ExtraLocator[];
  /** How the application authenticates (AUT profile); with 'none', states carry no auth phase. */
  authStrategy?: AuthStrategy;
  /** Secret values no observed attribute may hold. */
  secrets?: KnownSecret[];
}

/** What the page map says about sessions, so a capture can tell which auth phase it is in. */
export interface AuthModel {
  /** Locator signatures of elements only a signed-in page shows (see authLandmarks). */
  landmarks: ReadonlySet<string>;
  /** Path of the sign-in entry page: the signed-out state there is the login state. */
  loginEntryPath?: string;
}

/** Options of one capture. */
export interface CaptureOptions {
  /** The phase the caller knows the browser is in (a sign-in just succeeded), used when the page itself does not say. */
  authPhase?: AuthPhase;
  /** Record the allow-listed DOM attributes of every element (entry pages and the auth probe; costs one call per element). */
  observeAttributes?: boolean;
}

/** What performing an element action established. */
export interface PerformResult {
  via: ActionVia;
  /** The visible label discovery clicked in place of a control it could not reach; belongs to the state as `<name>Text`. */
  surrogate?: PageElement;
}

/** What performing a page action established. */
export interface PageActionResult {
  /** After a Tab press: the verified element that holds focus now, when one of the given elements does. */
  focused?: string;
}

/** Keys after which the focused element is looked up. */
const FOCUS_KEYS: ReadonlySet<string> = new Set(['Tab', 'Shift+Tab']);

/** The key the keyboard fallback toggles a checkbox or radio with. */
const TOGGLE_KEY = 'Space';

/** Roles and input types the keyboard / label / force fallback chain applies to. */
const TOGGLE_ROLES: ReadonlySet<string> = new Set(['checkbox', 'radio', 'switch']);

/** Playwright's message when another element covers the one to click. */
const INTERCEPTED_CLICK = /intercepts pointer events/i;

/** Viewport literal: "<width>x<height>". */
const VIEWPORT_LITERAL = /^(\d+)x(\d+)$/;

/** Suffix of a label surrogate's member name. */
const SURROGATE_SUFFIX = 'Text';

/** HTTP status the application answers with when it is rate limiting (too many sign-in attempts). */
const RATE_LIMITED_STATUS = 429;

/** A candidate locator. */
export interface Candidate {
  strategy: LocatorStrategy;
  args: string[];
}

const ROLE_SUFFIX: Readonly<Record<string, string>> = Object.freeze({
  button: 'Button',
  link: 'Link',
  textbox: 'Input',
  searchbox: 'Input',
  spinbutton: 'Input',
  combobox: 'Select',
  checkbox: 'Checkbox',
  radio: 'Radio',
  heading: 'Heading',
  columnheader: 'ColumnHeader',
  img: 'Image',
  menu: 'Menu',
  menubar: 'Menu',
  menuitem: 'MenuItem',
  menuitemcheckbox: 'MenuItem',
  menuitemradio: 'MenuItem',
  dialog: 'Dialog',
  alertdialog: 'Dialog',
  tab: 'Tab',
  tabpanel: 'Panel',
  option: 'Option',
  switch: 'Switch',
  listbox: 'List',
  list: 'List',
  listitem: 'Item',
  tooltip: 'Tooltip',
  status: 'Status',
});

/** First line of an element's accessibility snapshot: `- <role> "<name>"`, the name optional and quote-escaped. */
const ARIA_SNAPSHOT_HEAD = /^-\s+([a-z]+)(?:\s+"((?:[^"\\]|\\.)*)")?/;

/** Snapshot "roles" that mean the element has no role of its own. */
const NON_ROLES: ReadonlySet<string> = new Set(['text', 'generic']);

/**
 * Role and accessible name of the element an accessibility snapshot was taken from.
 *
 * Playwright's snapshot names elements the way its role locators match them, which a hand-rolled name
 * (label, inner text, alt) does not: a menu item, a dialog titled through `aria-labelledby`, a tab or an
 * option carry names the DOM alone does not show. An empty snapshot means the element is not in the
 * accessibility tree at all.
 * @param {string} snapshot - `locator.ariaSnapshot()` output for exactly one element
 * @returns {{ role: string, name?: string } | null} null when the element has no accessible role
 */
export function parseAriaSnapshotHead(snapshot: string): { role: string; name?: string } | null {
  const head = String(snapshot || '').split('\n').find((line) => line.trim().length > 0) || '';
  const match = ARIA_SNAPSHOT_HEAD.exec(head.trim());
  if (!match || NON_ROLES.has(match[1])) return null;
  const name = match[2] === undefined ? undefined : match[2].replace(/\\(.)/g, '$1');
  return { role: match[1], ...(name ? { name } : {}) };
}

/**
 * Whether a value looks auto-generated and therefore unstable.
 * @param {string} value
 * @param {RegExp[]} patterns - Profile-specific patterns
 * @returns {boolean}
 */
export function isDynamicValue(value: string, patterns: RegExp[]): boolean {
  return [...DYNAMIC_ID_HEURISTICS, ...patterns].some((pattern) => pattern.test(value));
}

/**
 * Candidate locators for an element in preference order.
 *
 * A role locator needs the element in the accessibility tree; while a modal menu or dialog is open the rest of
 * the page is hidden from it, so those elements fall through to their text, placeholder or id. A container
 * (dialog, menu, landmark) is addressed by its role alone first — one `alertdialog` on the page is exactly that
 * element, and the name such a container carries is often borrowed from its trigger or title, which may be
 * account data or copy that changes; the name is kept as the fallback for a page that holds several.
 * @param {RawElement} raw
 * @param {Pick<DiscoveryOptions, 'testIdAttribute'|'dynamicIdPatterns'>} options
 * @returns {Candidate[]}
 */
export function candidateLocators(raw: RawElement, options: Pick<DiscoveryOptions, 'testIdAttribute' | 'dynamicIdPatterns'>): Candidate[] {
  if (raw.staticText) return raw.text ? [{ strategy: raw.partialText ? 'textContains' : 'text', args: [raw.text] }] : [];
  const candidates: Candidate[] = [];
  const role = raw.ariaHidden ? undefined : raw.role;
  if (raw.testId && options.testIdAttribute && !isDynamicValue(raw.testId, options.dynamicIdPatterns)) {
    candidates.push({ strategy: 'testId', args: [raw.testId] });
  }
  if (role && CONTAINER_ROLES.has(role)) candidates.push({ strategy: 'role', args: [role] });
  if (role && raw.name) candidates.push({ strategy: 'role', args: [role, raw.name] });
  if (role && !raw.name && !CONTAINER_ROLES.has(role)) candidates.push({ strategy: 'role', args: [role] });
  if (raw.label) candidates.push({ strategy: 'label', args: [raw.label] });
  if (raw.placeholder) candidates.push({ strategy: 'placeholder', args: [raw.placeholder] });
  if (raw.besideLabel) candidates.push({ strategy: 'css', args: [`label:text-is(${JSON.stringify(raw.besideLabel)}) + ${raw.tag}`] });
  if (raw.text && CONTENT_NAMED_ROLES.has(raw.role || '')) candidates.push({ strategy: 'text', args: [raw.text] });
  if (raw.id && !isDynamicValue(raw.id, options.dynamicIdPatterns)) candidates.push({ strategy: 'id', args: [raw.id] });
  // A file input is usually hidden behind a styled drop zone and named by nothing; a page seldom holds two.
  if (raw.inputType === FILE_INPUT_TYPE) candidates.push({ strategy: 'css', args: [`input[type="${FILE_INPUT_TYPE}"]`] });
  return candidates;
}

/**
 * Escapes a CSS identifier.
 * @param {string} value
 * @returns {string}
 */
export function cssEscape(value: string): string {
  return value.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

/**
 * Playwright locator for a candidate or page element.
 * @param {Page} page
 * @param {Candidate} candidate
 * @returns {Locator}
 */
/**
 * The account the session signed in with, as discovery knows it: the environment variable and, for the live probe
 * only, its value.
 */
export interface AccountIdentifier {
  envName: string;
  value: string;
}

/**
 * What the page contract says about the account identifier element, so the body generator asserts its presence and
 * never its literal value.
 * @param {string} envName
 * @returns {string}
 */
export function describeAccountIdentifier(envName: string): string {
  return `the account identifier the session signed in with (email or username) as the page shows it, read from `
    + `${envName} at runtime — assert that it is visible; never assert, type or bind its literal value`;
}

export function toLocator(page: Page, candidate: Candidate, env: NodeJS.ProcessEnv = process.env): Locator {
  const [first, second] = candidate.args;
  switch (candidate.strategy) {
    case 'env': {
      const value = env[first];
      if (!value) throw new Error(`Environment variable ${first} is not set; the account identifier locator cannot be resolved.`);
      return page.getByText(value, { exact: true });
    }
    case 'testId': return page.getByTestId(first);
    case 'role': return second === undefined ? page.getByRole(first as any) : page.getByRole(first as any, { name: second, exact: true });
    case 'label': return page.getByLabel(first, { exact: true });
    case 'placeholder': return page.getByPlaceholder(first, { exact: true });
    case 'text': return page.getByText(first, { exact: true });
    case 'textContains': return page.getByText(first);
    case 'css': return page.locator(first);
    default: return page.locator(`#${cssEscape(first)}`);
  }
}

/**
 * Deterministic identifier for an element.
 * @param {RawElement} raw
 * @returns {string}
 */
export function elementBaseName(raw: RawElement): string {
  const source = raw.staticText ? raw.text : raw.testId || raw.label || raw.placeholder || raw.name || raw.besideLabel || raw.id;
  let suffix = raw.staticText ? 'Text' : (ROLE_SUFFIX[raw.role || ''] || 'Element');
  if (raw.inputType === 'password' || (raw.tag === 'input' && !raw.role)) suffix = 'Input';
  // Nothing names it: the role is the identity ("menu", "alertdialog"), not "menuMenu".
  if (!source && raw.inputType === FILE_INPUT_TYPE) return 'fileInput';
  if (!source) return toCamel((raw.role || raw.tag).split(/[^a-zA-Z0-9]+/).filter(Boolean));
  const words = source.split(/[^a-zA-Z0-9]+/).filter(Boolean).slice(0, 5);
  let base = toCamel(words.length > 0 ? words : [raw.role || raw.tag]);
  if (/^[0-9]/.test(base)) base = `element${base}`;
  return base.toLowerCase().endsWith(suffix.toLowerCase()) ? base : `${base}${suffix}`;
}

/**
 * What the page contract says about a static text element, so the body generator knows a status message is
 * transient and asserts it straight after the action that raises it.
 * @param {RawElement} raw
 * @returns {string | undefined}
 */
export function describeStaticText(raw: RawElement): string | undefined {
  if (!raw.staticText) return undefined;
  if (raw.live) {
    return 'status message (toast / notification) the application shows after the action that triggers it and removes on '
      + 'its own a few seconds later — assert it right after that action';
  }
  return raw.partialText ? PARTIAL_TEXT_DESCRIPTION : 'static text';
}

/** What the page contract says about static text that shares its element with other content. */
export const PARTIAL_TEXT_DESCRIPTION = 'static text inside a longer line — the element also holds other text, so assert it '
  + 'with toBeVisible or toContainText, never toHaveText';

/** What the page contract says about an element located by a value the test data binds. */
export const BOUND_TEXT_DESCRIPTION = 'text that is a value bound in the test data, as the page shows it — the record the test '
  + 'data names; it can be clicked to open that record';

/** `type` of an input that takes a file. */
const FILE_INPUT_TYPE = 'file';

/**
 * What the page contract says about a file input, so the planner and the body generator give it a file instead of
 * clicking it: it is usually hidden behind a styled drop zone.
 * @param {RawElement} raw
 * @returns {string | undefined}
 */
export function describeFileInput(raw: RawElement): string | undefined {
  return raw.inputType === FILE_INPUT_TYPE
    ? `file input, usually hidden behind a styled drop zone — give it a file with ${UPLOAD_OPERATION}(<bound file path>); never click it or assert it visible`
    : undefined;
}

/** A collected element plus the mark that addresses it for its accessibility snapshot. */
interface MarkedElement extends RawElement {
  mark: number;
}

/**
 * The overlay that defines the current state: the open dialog or menu of highest precedence, the last one in
 * document order when several of that role are open (a later portal is stacked on top).
 * @param {RawElement[]} raws - Elements collected from the page, in document order
 * @returns {StateOverlay | undefined}
 */
export function detectOverlay(raws: RawElement[]): StateOverlay | undefined {
  for (const role of OVERLAY_ROLES) {
    const open = raws.filter((raw) => raw.role === role && !raw.ariaHidden);
    if (open.length > 0) {
      const top = open[open.length - 1];
      return { role, ...(top.name ? { name: top.name } : {}) };
    }
  }
  return undefined;
}

/**
 * Inventories the DOM (runs in the browser): every interactive or assertable element with the facts a locator
 * can be built from. Each kept element is stamped with the discovery mark so it can be addressed afterwards.
 * @param {Page} page
 * @param {string} [testIdAttribute]
 * @returns {Promise<MarkedElement[]>}
 */
/**
 * The elements the inventory collects by themselves: interactive, landmark, heading and test-id elements.
 * @param {string} [testIdAttribute]
 * @returns {string} CSS selector list
 */
function inventorySelector(testIdAttribute?: string): string {
  return [
    'input:not([type="hidden"])', 'textarea', 'select', 'button', 'a[href]', '[role]',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'th', 'img[alt]', '[aria-live]', testIdAttribute ? `[${testIdAttribute}]` : '',
  ].filter(Boolean).join(',');
}

async function inventoryDom(page: Page, testIdAttribute?: string): Promise<MarkedElement[]> {
  return page.evaluate(({
    attr, selector, mark, maxText, maxElements, contentNamedRoles, overlaySelector,
  }) => {
    const win: any = globalThis as any;
    const doc: any = win.document;
    const clean = (value: any) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
    const implicitRole = (el: any, tag: string, type: string): string | undefined => {
      if (el.getAttribute('role')) return el.getAttribute('role');
      if (tag === 'button' || (tag === 'input' && ['submit', 'button', 'reset'].includes(type))) return 'button';
      if (tag === 'a') return 'link';
      if (tag === 'select') return 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'input' && ['checkbox', 'radio'].includes(type)) return type;
      if (tag === 'input' && ['text', 'email', 'tel', 'url'].includes(type)) return 'textbox';
      if (tag === 'input' && type === 'search') return 'searchbox';
      if (tag === 'input' && type === 'number') return 'spinbutton';
      if (/^h[1-6]$/.test(tag)) return 'heading';
      if (tag === 'th') return 'columnheader';
      if (tag === 'img') return 'img';
      return undefined;
    };
    const isVisible = (el: any) => {
      const rect = el.getBoundingClientRect();
      const style = win.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const testIdOf = (el: any) => (attr ? clean(el.getAttribute(attr)) : '');
    // A file input is collected even when hidden: the application shows a drop zone in its place and the input is
    // still what takes the file.
    const takesFile = (el: any) => el.tagName === 'INPUT' && clean(el.getAttribute('type')).toLowerCase() === 'file';
    const collectable = (Array.from(doc.querySelectorAll(selector)) as any[]).filter((el) => testIdOf(el) || isVisible(el) || takesFile(el));
    // An open overlay is usually rendered at the end of the document, after everything it covers. Its elements are
    // the ones the state is about, so they are kept first: a busy page behind it must not use up the budget.
    const inOverlay = (el: any) => !!el.closest(overlaySelector);
    const kept = new Set([...collectable.filter(inOverlay), ...collectable.filter((el) => !inOverlay(el))].slice(0, maxElements));
    // A label that names no control (no `for`, no control inside it) but sits directly before one
    const labelBefore = (el: any) => {
      const previous = el.previousElementSibling;
      return previous && previous.tagName === 'LABEL' && !previous.control ? clean(previous.innerText) : '';
    };
    const results: any[] = [];
    for (const el of collectable) {
      if (!kept.has(el)) continue;
      const testId = testIdOf(el);
      const tag = el.tagName.toLowerCase();
      const type = clean(el.getAttribute('type')).toLowerCase() || 'text';
      const role = implicitRole(el, tag, type);
      const label = clean(el.labels?.[0]?.innerText) || clean(el.getAttribute('aria-label'));
      const text = contentNamedRoles.includes(role || '') ? clean(el.innerText || el.value).slice(0, maxText) : '';
      el.setAttribute(mark, String(results.length));
      results.push({
        mark: results.length,
        tag,
        role,
        name: label || text || clean(el.getAttribute('alt')) || undefined,
        testId: testId || undefined,
        id: clean(el.id) || undefined,
        label: label || undefined,
        placeholder: clean(el.getAttribute('placeholder')) || undefined,
        besideLabel: (!label && labelBefore(el)) || undefined,
        text: text || undefined,
        inputType: tag === 'input' ? type : undefined,
      });
    }
    return results;
  }, {
    attr: testIdAttribute || '',
    selector: inventorySelector(testIdAttribute),
    mark: DISCOVERY_MARK_ATTRIBUTE,
    maxText: DISCOVERY_SETTINGS.MAX_TEXT_LENGTH,
    maxElements: DISCOVERY_SETTINGS.MAX_ELEMENTS_PER_STATE,
    contentNamedRoles: [...CONTENT_NAMED_ROLES],
    overlaySelector: OVERLAY_ROLES.map((role) => `[role="${role}"]`).join(','),
  });
}

/**
 * Inventories plain text the element inventory cannot see (runs in the browser): the text of the topmost open
 * overlay (a dialog's description, a menu's account line), of the page itself when no overlay is open (a subtitle, a
 * count, a pagination label) and of every visible live region (a toast's title and message). Text inside an element
 * the inventory already addresses (a button, a link, a heading) is left to that element, and a visually hidden
 * announcer — the 1px copy screen readers read out — is not text a user sees.
 *
 * Page text is copy, not data: text inside a repeated structure — a table row, a list entry, one of several
 * same-shaped cards — belongs to a record and is left out, so no record's content reaches the page map.
 * Marks nothing: it also runs while an action settles, and a DOM mutation would restart the quiet window.
 * @param {Page} page
 * @param {string} [testIdAttribute]
 * @param {boolean} [liveOnly] - Live regions only (the settle-time poll)
 * @param {number} [pageBudget] - Page texts kept when no overlay is open; 0 leaves the page out
 * @returns {Promise<MarkedElement[]>}
 */
async function inventoryStaticText(page: Page, testIdAttribute?: string, liveOnly = false, pageBudget = 0): Promise<MarkedElement[]> {
  return page.evaluate(({
    selector, overlayRoles, liveRoles, containerRoles, maxText, liveOnly: onlyLive, pageBudget: budget, repeatedMin,
  }) => {
    const win: any = globalThis as any;
    const doc: any = win.document;
    const clean = (value: any) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
    const seen = (el: any) => {
      const rect = el.getBoundingClientRect();
      const style = win.getComputedStyle(el);
      return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const containers: Array<{ el: any; live: boolean; page?: boolean }> = [];
    if (!onlyLive) {
      const overlay = overlayRoles
        .map((role: string) => (Array.from(doc.querySelectorAll(`[role="${role}"]`)) as any[]).filter(seen).pop())
        .find(Boolean);
      if (overlay) containers.push({ el: overlay, live: false });
      // No overlay is open: the page itself is what the state shows.
      else if (budget > 0 && doc.body) containers.push({ el: doc.body, live: false, page: true });
    }
    const liveSelector = [...liveRoles.map((role: string) => `[role="${role}"]`), '[aria-live="polite"]', '[aria-live="assertive"]'].join(',');
    (Array.from(doc.querySelectorAll(liveSelector)) as any[]).filter(seen).forEach((el) => containers.push({ el, live: true }));
    // On the page, a landmark or other container role groups content without addressing its text.
    const groupsOnly = (el: any) => containerRoles.includes(el.getAttribute('role') || '');
    const addressedBy = (el: any, inPage: boolean) => {
      let holder = el.closest(selector);
      while (inPage && holder && groupsOnly(holder)) holder = holder.parentElement ? holder.parentElement.closest(selector) : null;
      return holder;
    };
    const shapeOf = (el: any) => `${el.tagName}|${el.getAttribute('class') || ''}|${(Array.from(el.children) as any[]).map((child) => child.tagName).join(',')}`;
    const entryOfMany = new Map<any, boolean>();
    const isEntryOfMany = (el: any) => {
      if (!entryOfMany.has(el)) {
        const shape = shapeOf(el);
        // An entry has structure of its own; plain sibling paragraphs or labels are copy, however many there are.
        const alike = el.parentElement && el.children.length > 0
          ? (Array.from(el.parentElement.children) as any[]).filter((sibling) => shapeOf(sibling) === shape).length : 0;
        entryOfMany.set(el, alike >= repeatedMin || ['row', 'listitem', 'option', 'article'].includes(el.getAttribute('role') || '')
          || (/^(TR|LI)$/.test(el.tagName) && !el.closest('thead')));
      }
      return entryOfMany.get(el) as boolean;
    };
    // A caption names a field or a column, whatever it is laid out in; everything else inside a repeated entry is data.
    const inRepeated = (el: any, container: any) => {
      if (el.closest('label,legend,caption')) return false;
      for (let node = el; node && node !== container; node = node.parentElement) if (isEntryOfMany(node)) return true;
      return false;
    };
    // The text an element holds beside its child elements, without the separators that join it to them.
    const ownTexts = (el: any) => (Array.from(el.childNodes) as any[])
      .filter((node) => node.nodeType === 3)
      .map((node) => clean(node.textContent).replace(/^[\s·•|–—-]+|[\s·•|–—-]+$/g, ''))
      .filter((text) => /[\p{L}\p{N}]/u.test(text));
    const taken = new Set<any>();
    const results: any[] = [];
    for (const { el: container, live, page: inPage } of containers) {
      let kept = 0;
      // A live region that is itself the message (no child elements) holds its text directly.
      if (live && container.children.length === 0 && !taken.has(container)) {
        const own = clean(container.innerText);
        if (own && own.length <= maxText) {
          taken.add(container);
          results.push({ mark: -1, tag: container.tagName.toLowerCase(), text: own, staticText: true, live: true });
        }
        continue;
      }
      for (const el of Array.from(container.querySelectorAll('*')) as any[]) {
        if (inPage && kept >= budget) break;
        if (taken.has(el) || el.closest('svg') || !seen(el)) continue;
        const holder = addressedBy(el, !!inPage);
        // Text inside an element the inventory addresses belongs to it; a live region's own [role] does not count.
        if (holder && holder !== container && container.contains(holder)) continue;
        if (inPage && (el.closest(liveSelector) || inRepeated(el, container))) continue;
        // A leaf's text is the element's whole text; text beside child elements is only part of it (never in a live
        // region, whose message is read as a whole).
        const partial = el.children.length > 0;
        if (partial && live) continue;
        const texts = (partial ? ownTexts(el) : [clean(el.innerText)]).filter((text) => text && text.length <= maxText);
        if (texts.length === 0) continue;
        taken.add(el);
        kept += texts.length;
        texts.forEach((text) => results.push({
          mark: -1, tag: el.tagName.toLowerCase(), text, staticText: true, ...(live ? { live: true } : {}), ...(partial ? { partialText: true } : {}),
        }));
      }
    }
    return results;
  }, {
    selector: inventorySelector(testIdAttribute),
    overlayRoles: [...OVERLAY_ROLES],
    liveRoles: [...LIVE_REGION_ROLES],
    containerRoles: [...CONTAINER_ROLES],
    maxText: DISCOVERY_SETTINGS.MAX_TEXT_LENGTH,
    liveOnly,
    pageBudget,
    repeatedMin: DISCOVERY_SETTINGS.REPEATED_SIBLINGS_MIN,
  });
}

/**
 * Replaces each roled element's DOM-derived role and name with the ones Playwright's accessibility tree reports,
 * and flags elements the tree does not contain. Role-less elements are left alone: their snapshot would describe
 * their first accessible descendant, not themselves.
 * @param {Page} page
 * @param {MarkedElement[]} elements
 */
async function annotateAccessibleNames(page: Page, elements: MarkedElement[]): Promise<void> {
  await Promise.all(elements.filter((raw) => raw.role).map(async (raw) => {
    const locator = page.locator(`[${DISCOVERY_MARK_ATTRIBUTE}="${raw.mark}"]`);
    const snapshot = await locator.ariaSnapshot({ timeout: DISCOVERY_SETTINGS.ARIA_SNAPSHOT_TIMEOUT_MS }).catch(() => '');
    const head = parseAriaSnapshotHead(snapshot);
    if (!head) {
      raw.ariaHidden = true;
      return;
    }
    raw.role = head.role;
    if (head.name) raw.name = head.name;
  }));
}

/**
 * Collects element facts from the current page.
 *
 * The DOM supplies the facts a locator is built from (tag, type, id, label, placeholder, test id); Playwright's
 * accessibility tree supplies the role and accessible name, so a menu item, a dialog, a tab or an option is named
 * exactly as `getByRole` will match it. The marks stamped during the inventory are removed before returning.
 * @param {Page} page
 * @param {string} [testIdAttribute]
 * @returns {Promise<RawElement[]>}
 */
export async function collectRawElements(page: Page, testIdAttribute?: string): Promise<RawElement[]> {
  const elements = await inventoryDom(page, testIdAttribute);
  const marked = [...elements, ...await inventoryStaticText(page, testIdAttribute, false, DISCOVERY_SETTINGS.MAX_PAGE_TEXTS_PER_STATE)];
  try {
    await annotateAccessibleNames(page, marked);
  } finally {
    await page.evaluate((mark) => {
      (globalThis as any).document.querySelectorAll(`[${mark}]`).forEach((el: any) => el.removeAttribute(mark));
    }, DISCOVERY_MARK_ATTRIBUTE).catch(() => undefined);
  }
  return marked.map(({ mark, ...raw }) => raw);
}

/**
 * The status messages the page shows right now (live-region text only). Cheap and mark-free, so it can poll while an
 * action settles.
 * @param {Page} page
 * @param {string} [testIdAttribute]
 * @returns {Promise<RawElement[]>}
 */
export async function collectStatusMessages(page: Page, testIdAttribute?: string): Promise<RawElement[]> {
  return (await inventoryStaticText(page, testIdAttribute, true)).map(({ mark, ...raw }) => raw);
}

/**
 * The transient variant the collected elements show: an alert is visible (a sign-in failure banner, a validation
 * summary). Status toasts do not make a variant: they come and go with any action.
 * @param {RawElement[]} raws
 * @returns {StateVariant | undefined}
 */
export function variantOf(raws: RawElement[]): StateVariant | undefined {
  return raws.some((raw) => raw.role === 'alert' && !raw.ariaHidden && !raw.staticText) ? { alert: true } : undefined;
}

/** Whether an element is a checkbox, radio or switch, which the fallback chain applies to. */
function isToggle(element: PageElement): boolean {
  return TOGGLE_ROLES.has(element.role || '') || TOGGLE_ROLES.has(element.inputType || '');
}

/** Whether the control shows the state the operation asked for (a click only needs the control to be readable). */
async function toggleSatisfied(locator: Locator, op: string): Promise<boolean> {
  const checked = await locator.isChecked().catch(() => undefined);
  if (checked === undefined) return false;
  if (op === ELEMENT_OP.CHECK) return checked;
  if (op === ELEMENT_OP.UNCHECK) return !checked;
  return true;
}

/**
 * Width and height of a viewport literal.
 * @param {string | undefined} value - "<width>x<height>"
 * @returns {{ width: number, height: number }}
 */
export function parseViewport(value: string | undefined): { width: number; height: number } {
  const match = VIEWPORT_LITERAL.exec(String(value || ''));
  if (!match) throw new Error(`Page operation "${PAGE_OP.SET_VIEWPORT}" requires a value of the form <width>x<height>`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * The forced form of a click, check or uncheck (discovery only): Playwright's forced action first, and when the
 * control cannot even be hit at its own coordinates (clipped to nothing), a DOM-level click on the element itself.
 */
async function performForced(locator: Locator, op: string): Promise<void> {
  try {
    if (op === ELEMENT_OP.CHECK) await locator.check({ force: true });
    else if (op === ELEMENT_OP.UNCHECK) await locator.uncheck({ force: true });
    else await locator.click({ force: true });
  } catch {
    await locator.evaluate((el: any, wanted: string) => {
      const toggle = wanted === 'check' ? !el.checked : wanted === 'uncheck' ? el.checked : true;
      if (toggle) el.click();
    }, op);
    if ((op === ELEMENT_OP.CHECK && !(await locator.isChecked())) || (op === ELEMENT_OP.UNCHECK && (await locator.isChecked()))) {
      throw new Error(`Forced ${op} did not change the control's state`);
    }
  }
}

/** Performs an element operation directly; `force` is the last resort of the fallback chain (discovery only). */
async function performDirect(locator: Locator, op: string, value: string | undefined, force = false): Promise<void> {
  if (force) return performForced(locator, op);
  const options = {};
  switch (op) {
    case ELEMENT_OP.FILL: await locator.fill(value as string); break;
    case ELEMENT_OP.CLEAR: await locator.clear(); break;
    case ELEMENT_OP.CLICK: await locator.click(options); break;
    case ELEMENT_OP.DBLCLICK: await locator.dblclick(); break;
    case ELEMENT_OP.HOVER: await locator.hover(); break;
    case ELEMENT_OP.FOCUS: await locator.focus(); break;
    case ELEMENT_OP.CHECK: await locator.check(options); break;
    case ELEMENT_OP.UNCHECK: await locator.uncheck(options); break;
    case ELEMENT_OP.SELECT_OPTION: await locator.selectOption(value as string); break;
    case ELEMENT_OP.PRESS: await locator.press(value as string); break;
    // A relative path is resolved from the directory the tests run from, as the generated test resolves it
    case UPLOAD_OPERATION: await locator.setInputFiles(path.resolve(value as string)); break;
    default: throw new Error(`Unsupported discovery operation "${op}"`);
  }
}

/** A live browser session used for discovery. */
export class DiscoverySession {
  private _context: BrowserContext;

  /** Current page. */
  page: Page;

  /** Requests the current page has started but not finished. */
  private _inFlight = 0;
  private _accountIdentifier?: AccountIdentifier;
  /** Values the test data binds that a state may show as text (see setBoundTexts). */
  private _boundTexts: string[] = [];
  /** Status messages verified while the last action settled, for the state captured next. */
  private _statusMessages: PageElement[] = [];
  /** What the page map says about sessions; empty landmarks until a sign-in was recorded. */
  private _authModel: AuthModel = { landmarks: new Set() };
  /** Auth phase of the last page-level (non-overlay) capture; an overlay belongs to the page under it. */
  private _pagePhase?: AuthPhase;
  /** Name of the state the browser is in, for the record of what an action triggered. */
  private _stateName = '';
  private _actionContext: ActionContext = { state: '', op: 'none' };
  private readonly _observedRequests = new Map<string, ObservedRequest>();
  private readonly _observedStorage = new Map<string, ObservedStorageKey>();
  private _rateLimited = false;
  /** Live-region texts the last capture found (a toast, an alert), for the trace's verified texts. */
  private _liveTexts: string[] = [];
  /** Pages behind the current one when a new tab was opened. */
  private _pages: Page[] = [];

  private constructor(private readonly _options: DiscoveryOptions, private readonly _browser: Browser, context: BrowserContext, page: Page) {
    this._context = context;
    this.page = page;
    this._trackRequests(page);
  }

  /**
   * Tells discovery what the page map knows about sessions, so each capture can tell its auth phase.
   * @param {AuthModel} model
   */
  setAuthModel(model: AuthModel): void {
    this._authModel = model;
  }

  /**
   * Tells discovery which state the browser is in now, so what an action triggers is recorded against it.
   * @param {string} name
   */
  setStateName(name: string): void {
    this._stateName = name;
  }

  /** Live-region texts the last capture found, consumed once. */
  takeLiveTexts(): string[] {
    const texts = this._liveTexts;
    this._liveTexts = [];
    return texts;
  }

  /** Requests the application sent during this session, by shape. */
  observedRequests(): ObservedRequest[] {
    return [...this._observedRequests.values()];
  }

  /** Storage keys the application wrote during this session. */
  observedStorage(): ObservedStorageKey[] {
    return [...this._observedStorage.values()];
  }

  /** Whether the application answered a request with 429 since the flag was last taken. */
  takeRateLimited(): boolean {
    const flagged = this._rateLimited;
    this._rateLimited = false;
    return flagged;
  }

  /**
   * Launches a browser session.
   * @param {DiscoveryOptions} options
   * @returns {Promise<DiscoverySession>}
   */
  static async open(options: DiscoveryOptions): Promise<DiscoverySession> {
    if (options.testIdAttribute) selectors.setTestIdAttribute(options.testIdAttribute);
    const browser = await chromium.launch({ headless: options.headless !== false });
    const { context, page } = await DiscoverySession._newContext(browser, options);
    return new DiscoverySession(options, browser, context, page);
  }

  private static async _newContext(browser: Browser, options: DiscoveryOptions): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext({ baseURL: options.baseURL, ignoreHTTPSErrors: true });
    context.setDefaultTimeout(DISCOVERY_SETTINGS.ACTION_TIMEOUT_MS);
    context.setDefaultNavigationTimeout(DISCOVERY_SETTINGS.NAVIGATION_TIMEOUT_MS);
    return { context, page: await context.newPage() };
  }

  /**
   * Tells discovery which account the session signed in with, so a state that shows that identifier (a user menu,
   * an account header) gets a locator for it. The locator reads the variable at runtime; the value never enters
   * the page map.
   * @param {AccountIdentifier | undefined} identifier
   */
  setAccountIdentifier(identifier: AccountIdentifier | undefined): void {
    this._accountIdentifier = identifier;
  }

  /**
   * Tells discovery which values the test data binds, so a state that shows one of them exactly once — the name on a
   * record's card or row, which no role or label addresses — gets a locator for it and the record can be opened.
   * Only these texts are taken from inside a repeated structure: every other record's content stays out of the page
   * map. Never pass a value read from the environment.
   * @param {string[]} texts
   */
  setBoundTexts(texts: string[]): void {
    this._boundTexts = [...new Set(texts.map((text) => text.trim()).filter(Boolean))];
  }

  /** Starts a fresh browser context (clean cookies/storage). */
  async reset(): Promise<void> {
    await this._context.close();
    const { context, page } = await DiscoverySession._newContext(this._browser, this._options);
    this._context = context;
    this.page = page;
    this._statusMessages = [];
    this._liveTexts = [];
    this._pages = [];
    this._pagePhase = undefined;
    this._trackRequests(page);
  }

  /**
   * Navigates to a relative path.
   * @param {string} pathname
   */
  async goto(pathname: string): Promise<void> {
    // 'commit', not 'load' or 'domcontentloaded': both events are gated on the parser finishing, so
    // an application served behind one large blocking script does not fire them until that script
    // has fully arrived — minutes after the page is interactive, or never on a degraded link. The
    // page would then time out with an empty map, reported as "no verifiable elements" on an
    // application that had in fact rendered. Readiness is judged by what the document contains.
    this._statusMessages = [];
    await this.page.goto(pathname, { waitUntil: 'commit' });
    await this._waitForInteractiveDom();
    await this.settle();
  }

  /**
   * Resolves once the document holds something discovery could verify, or the navigation budget
   * runs out. Bounded and non-throwing: a page that legitimately renders nothing is captured as the
   * empty state it is, and the test cases that needed an element report that precisely.
   *
   * "Something to verify" is whatever the inventory collects, headings and test ids included: a page whose only
   * content is a heading has rendered, and waiting for a control it will never show costs the whole budget.
   */
  private async _waitForInteractiveDom(): Promise<void> {
    try {
      await this.page.waitForFunction(
        (selector) => (globalThis as any).document.querySelectorAll(selector).length > 0,
        inventorySelector(this._options.testIdAttribute),
        { timeout: DISCOVERY_SETTINGS.NAVIGATION_TIMEOUT_MS },
      );
    } catch {
      // Nothing interactive appeared in time; capture whatever is there.
    }
  }

  /** Current URL path. */
  currentPath(): string {
    return new URL(this.page.url()).pathname;
  }

  /**
   * Waits until in-flight requests drain and the DOM stops changing (both bounded).
   *
   * A client-rendered application leaves the DOM quiet while a submit request is in flight — the button reads
   * "Signing in…" and nothing mutates — so DOM quiet alone captures the transient state instead of the one the action
   * leads to. `waitForLoadState('networkidle')` does not close the gap either: the request is dispatched a beat after
   * the click, so the idle window opens and closes before the request exists. Requests are therefore counted directly,
   * and an interaction is first given time to issue one.
   * @param {boolean} [afterInteraction] - Whether an interaction that may issue a request has just been performed
   */
  async settle(afterInteraction = false): Promise<void> {
    const deadline = Date.now() + DISCOVERY_SETTINGS.SETTLE_MAX_MS;
    try {
      if (afterInteraction) await this.page.waitForTimeout(DISCOVERY_SETTINGS.REQUEST_START_GRACE_MS);
      while (Date.now() < deadline) {
        // eslint-disable-next-line no-await-in-loop -- the page is polled until it is quiet
        while (this._inFlight > 0 && Date.now() < deadline) await this.page.waitForTimeout(DISCOVERY_SETTINGS.IN_FLIGHT_POLL_MS);
        // eslint-disable-next-line no-await-in-loop
        await this._waitForDomQuiet();
        if (this._inFlight === 0) return;
      }
    } catch {
      // A navigation replaced the document while settling; wait for the new one to hold content.
      await this._waitForInteractiveDom();
    }
  }

  /**
   * Counts requests the current page has started but not finished, and records the shape of each application call
   * (read-only observation: nothing is intercepted or answered).
   */
  private _trackRequests(page: Page): void {
    this._inFlight = 0;
    const settled = () => { this._inFlight = Math.max(0, this._inFlight - 1); };
    page.on('request', (request) => {
      this._inFlight += 1;
      observeRequest(this._observedRequests, request, this._actionContext);
    });
    page.on('requestfinished', settled);
    page.on('requestfailed', settled);
    page.on('response', (response) => { if (response.status() === RATE_LIMITED_STATUS) this._rateLimited = true; });
  }

  /** Resolves once the DOM has stopped mutating for a quiet window (bounded). */
  private async _waitForDomQuiet(): Promise<void> {
    await this.page.evaluate(({ quietMs, maxMs }) => new Promise<void>((resolve) => {
        const win: any = globalThis as any;
        let quietTimer: any;
        let observer: any;
        const finish = () => {
          observer?.disconnect();
          win.clearTimeout(quietTimer);
          resolve();
        };
        const hardTimer = win.setTimeout(finish, maxMs);
        const restart = () => {
          win.clearTimeout(quietTimer);
          quietTimer = win.setTimeout(() => { win.clearTimeout(hardTimer); finish(); }, quietMs);
        };
        observer = new win.MutationObserver(restart);
        observer.observe(win.document.documentElement, {
          subtree: true, childList: true, attributes: true, characterData: true,
        });
        restart();
    }), { quietMs: DISCOVERY_SETTINGS.DOM_QUIET_MS, maxMs: DISCOVERY_SETTINGS.DOM_SETTLE_MAX_MS });
  }

  /**
   * Captures the current state with verified unique locators. The state is identified by the URL and the modal
   * overlay open on it; a known state with the same identity keeps its name, any other name stays taken.
   * @param {ReadonlyArray<PageState>} knownStates - States already in the page map
   * @param {string} [entryPath] - Set when the state is reachable by direct navigation
   * @param {boolean} [reloadVerify] - Re-verify locators after a reload (entry states only)
   * @returns {Promise<PageState>}
   */
  async captureState(knownStates: ReadonlyArray<PageState>, entryPath?: string, reloadVerify = false, options: CaptureOptions = {}): Promise<PageState> {
    const urlPath = this.currentPath();
    const raws = this._withoutAccountIdentifier(await collectRawElements(this.page, this._options.testIdAttribute));
    const overlay = detectOverlay(raws);
    const variant = variantOf(raws);
    this._liveTexts = [...this._statusMessages.map((element) => element.args[0]), ...raws.filter((raw) => raw.live && raw.text).map((raw) => raw.text as string)];
    let elements = await this._verifyElements(raws, overlay !== undefined);
    elements = [...elements, ...this._takeStatusMessages(elements)];
    elements = [...elements, ...await this._verifyExtraLocators(elements)];
    elements = [...elements, ...await this._verifyAccountIdentifier(elements)];
    elements = [...elements, ...await this._verifyBoundTexts(elements, overlay !== undefined)];
    if (reloadVerify) elements = await this._reloadVerified(elements);
    if (options.observeAttributes) await this._observeAttributes(elements);
    const authPhase = this._phaseOf(elements, overlay, options.authPhase);
    const identity = { urlPath, overlay, authPhase, variant };
    const key = stateKey(identity);
    const taken = new Set(knownStates.filter((state) => stateKey(state) !== key).map((state) => state.name));
    const name = stateNameFor(urlPath, overlay, taken, { authPhase, variant, loginEntryPath: this._authModel.loginEntryPath });
    return {
      name, urlPath, entryPath, ...(overlay ? { overlay } : {}), ...(authPhase ? { authPhase } : {}), ...(variant ? { variant } : {}), elements,
    };
  }

  /** The elements whose locator is still unique after a reload (entry states only). */
  private async _reloadVerified(elements: PageElement[]): Promise<PageElement[]> {
    await this.page.reload({ waitUntil: 'commit' });
    await this._waitForInteractiveDom();
    await this.settle();
    const stable: PageElement[] = [];
    for (const element of elements) {
      // eslint-disable-next-line no-await-in-loop -- each locator is verified against the live page in turn
      if (await this._isUnique(element)) stable.push(element);
    }
    return stable;
  }

  /**
   * The auth phase of a capture: what its elements say (a sign-in form, a signed-in landmark), else what the caller
   * knows. An overlay belongs to the page under it and takes that page's phase. Nothing with auth strategy 'none'.
   */
  private _phaseOf(elements: PageElement[], overlay: StateOverlay | undefined, hint?: AuthPhase): AuthPhase | undefined {
    if (this._options.authStrategy === 'none') return undefined;
    const own = authPhaseOf(elements, this._authModel.landmarks);
    if (overlay) return own ?? this._pagePhase;
    this._pagePhase = own ?? hint;
    return this._pagePhase;
  }

  /** Records the allow-listed DOM attributes of each element; a value holding a secret is left out. */
  private async _observeAttributes(elements: PageElement[]): Promise<void> {
    const secrets = this._options.secrets || [];
    for (const element of elements) {
      // eslint-disable-next-line no-await-in-loop -- one element at a time against the live page
      const attributes = await toLocator(this.page, element).evaluate(
        (el: any, names: string[]) => Object.fromEntries(names.map((name) => [name, el.getAttribute(name)]).filter(([, value]) => value !== null)),
        [...OBSERVED_ATTRIBUTES],
        { timeout: DISCOVERY_SETTINGS.ARIA_SNAPSHOT_TIMEOUT_MS },
      ).catch(() => ({} as Record<string, string>));
      const safe: Record<string, string> = Object.fromEntries(Object.entries(attributes)
        .map(([name, value]) => [name, String(value)] as [string, string])
        .filter(([, value]) => secretsIn(value, secrets).length === 0));
      if (Object.keys(safe).length > 0) element.observed = { attributes: safe };
    }
  }

  /**
   * Drops every element whose locator facts hold the signed-in account's identifier — static text, or a link or button
   * named by it: it is account data the environment provides, so it is addressed through its variable (see
   * _verifyAccountIdentifier) and never written into the page map.
   */
  private _withoutAccountIdentifier(raws: RawElement[]): RawElement[] {
    const identifier = this._accountIdentifier?.value;
    if (!identifier) return raws;
    return raws.filter((raw) => ![raw.text, raw.name, raw.label, raw.placeholder, raw.testId, raw.id].some((fact) => fact?.includes(identifier)));
  }

  /** The status messages seen while the last action settled that this capture did not find itself; consumed once. */
  private _takeStatusMessages(found: PageElement[]): PageElement[] {
    const known = new Set(found.map((element) => locatorSignature(element)));
    const taken = new Set(found.map((element) => element.name));
    const messages = this._statusMessages.filter((element) => !known.has(locatorSignature(element)));
    this._statusMessages = [];
    return messages.map((element) => {
      const name = uniqueName(element.name, taken);
      taken.add(name);
      return { ...element, name };
    });
  }

  /** Verifies the status messages the page shows now and keeps the new ones for the next capture. Never throws. */
  private async _pollStatusMessages(): Promise<void> {
    try {
      const raws = this._withoutAccountIdentifier(await collectStatusMessages(this.page, this._options.testIdAttribute));
      const known = new Set(this._statusMessages.map((element) => locatorSignature(element)));
      const fresh = raws.filter((raw) => !known.has(locatorSignature({ strategy: 'text', args: [raw.text as string] })));
      this._statusMessages.push(...await this._verifyElements(fresh));
    } catch {
      // The document was replaced mid-poll; the next poll or the capture sees the new one.
    }
  }

  /**
   * Settles after an action while polling for status messages: a toast raised by the action can vanish before the
   * page is quiet, so waiting for quiet and then capturing would miss it.
   */
  private async _settleWatchingStatus(): Promise<void> {
    let settling = true;
    const poll = (async () => {
      while (settling) {
        // eslint-disable-next-line no-await-in-loop -- one poll at a time, against the live page
        await this._pollStatusMessages();
        // eslint-disable-next-line no-await-in-loop
        await this.page.waitForTimeout(DISCOVERY_SETTINGS.NOTIFICATION_POLL_MS).catch(() => undefined);
      }
    })();
    try {
      await this.settle(true);
    } finally {
      settling = false;
      await poll;
    }
    await this._pollStatusMessages();
  }

  private async _isUnique(candidate: Candidate): Promise<boolean> {
    try {
      return (await toLocator(this.page, candidate).count()) === 1;
    } catch {
      return false;
    }
  }

  /**
   * The element whose text is the account identifier the session signed in with, when the current state shows it
   * exactly once and no verified element already addresses it by that text (a link named by the email, say).
   * @param {PageElement[]} found
   * @returns {Promise<PageElement[]>}
   */
  private async _verifyAccountIdentifier(found: PageElement[]): Promise<PageElement[]> {
    const identifier = this._accountIdentifier;
    if (!identifier) return [];
    if (found.some((element) => element.accessibleName === identifier.value || element.args.includes(identifier.value))) return [];
    const candidate: Candidate = { strategy: 'env', args: [identifier.envName] };
    if (!(await this._isUnique(candidate))) return [];
    const tag = await toLocator(this.page, candidate).evaluate((el: any) => el.tagName.toLowerCase()).catch(() => 'element');
    const name = uniqueName(ACCOUNT_IDENTIFIER_MEMBER, new Set(found.map((element) => element.name)));
    return [{
      name, strategy: 'env', args: [identifier.envName], tag, description: describeAccountIdentifier(identifier.envName),
    }];
  }

  /**
   * The elements whose text is a value the test data binds, when the current state shows that text exactly once and no
   * verified element already addresses it (a heading or a button named by it, say).
   * @param {PageElement[]} found
   * @param {boolean} modal - An overlay is open: text on the page behind it belongs to the state underneath
   * @returns {Promise<PageElement[]>}
   */
  private async _verifyBoundTexts(found: PageElement[], modal: boolean): Promise<PageElement[]> {
    const taken = new Set(found.map((element) => element.name));
    const overlaySelector = OVERLAY_ROLES.map((role) => `[role="${role}"]`).join(',');
    const elements: PageElement[] = [];
    for (const text of this._boundTexts) {
      if (found.some((element) => element.accessibleName === text || element.args.includes(text))) continue;
      const candidate: Candidate = { strategy: 'text', args: [text] };
      // eslint-disable-next-line no-await-in-loop -- each text is verified against the live page in turn
      if (!(await this._isUnique(candidate))) continue;
      // eslint-disable-next-line no-await-in-loop
      const facts = await toLocator(this.page, candidate).evaluate((el: any, selector: string) => {
        const rect = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), shown: rect.width > 0 && rect.height > 0, inOverlay: !!el.closest(selector) };
      }, overlaySelector).catch(() => undefined);
      if (!facts || !facts.shown || (modal && !facts.inOverlay)) continue;
      const name = uniqueName(elementBaseName({ tag: facts.tag, text, staticText: true }), taken);
      taken.add(name);
      elements.push({
        name, strategy: 'text', args: [text], tag: facts.tag, description: BOUND_TEXT_DESCRIPTION,
      });
    }
    return elements;
  }

  /** Profile-declared locators that match exactly one element in the current state (absent ones are skipped). */
  private async _verifyExtraLocators(found: PageElement[]): Promise<PageElement[]> {
    const taken = new Set(found.map((element) => element.name));
    const elements: PageElement[] = [];
    for (const extra of this._options.extraLocators || []) {
      const candidate: Candidate = { strategy: 'css', args: [extra.css] };
      // eslint-disable-next-line no-await-in-loop -- each locator is verified against the live page in turn
      if (!(await this._isUnique(candidate))) continue;
      // eslint-disable-next-line no-await-in-loop
      const tag = await toLocator(this.page, candidate).evaluate((el: any) => el.tagName.toLowerCase()).catch(() => 'element');
      const name = uniqueName(extra.name, taken);
      taken.add(name);
      elements.push({
        name, strategy: 'css', args: [extra.css], tag, ...(extra.description ? { description: extra.description } : {}),
      });
    }
    return elements;
  }

  /**
   * Verifies one unique locator per element.
   * @param {RawElement[]} raws
   * @param {boolean} [modal] - An overlay is open: elements it hides from the accessibility tree are inert behind it
   *   and belong to the state underneath, so they are left out of this one
   */
  private async _verifyElements(raws: RawElement[], modal = false): Promise<PageElement[]> {
    const taken = new Set<string>();
    const seen = new Set<string>();
    const elements: PageElement[] = [];
    for (const raw of raws) {
      if (modal && raw.ariaHidden) continue;
      for (const candidate of candidateLocators(raw, this._options)) {
        const signature = locatorSignature(candidate);
        if (seen.has(signature)) break;
        if (!(await this._isUnique(candidate))) continue;
        seen.add(signature);
        const name = uniqueName(elementBaseName(raw), taken);
        taken.add(name);
        const description = describeStaticText(raw) ?? describeFileInput(raw);
        elements.push({
          name, strategy: candidate.strategy, args: candidate.args, tag: raw.tag, role: raw.role, accessibleName: raw.name, inputType: raw.inputType,
          ...(description ? { description } : {}),
        });
        break;
      }
    }
    return elements;
  }

  /**
   * Performs an action on a verified element. When the direct way times out on a checkbox or radio — the input is
   * visually hidden behind a styled control — the action is tried through the keyboard, then through the control's
   * visible label, then by force; the result says which way worked. A forced action is for discovery only: a
   * generated test cannot repeat it, so the caller reports the test case.
   * @param {PageElement} element
   * @param {string} op
   * @param {string} [value]
   * @returns {Promise<PerformResult>}
   */
  async perform(element: PageElement, op: string, value?: string): Promise<PerformResult> {
    const locator = toLocator(this.page, element);
    const needsValue: string[] = [ELEMENT_OP.FILL, ELEMENT_OP.SELECT_OPTION, ELEMENT_OP.PRESS, UPLOAD_OPERATION];
    if (needsValue.includes(op) && value === undefined) throw new Error(`Operation "${op}" on ${element.name} requires a value`);
    this._actionContext = { state: this._stateName, element: element.name, op };
    const before = await this._storageSnapshot();
    let result: PerformResult = { via: 'direct' };
    try {
      await performDirect(locator, op, value);
    } catch (err) {
      result = await this._performFallback(err, locator, element, op);
    }
    await this._settleWatchingStatus();
    await this._recordStorageWrites(before);
    return result;
  }

  /** The fallback chain for an action the direct way could not perform; rethrows what no fallback covers. */
  private async _performFallback(err: unknown, locator: Locator, element: PageElement, op: string): Promise<PerformResult> {
    const timedOut = err instanceof playwrightErrors.TimeoutError;
    const message = String((err as any)?.message ?? err);
    if (timedOut && isToggle(element) && [ELEMENT_OP.CHECK, ELEMENT_OP.UNCHECK, ELEMENT_OP.CLICK].includes(op as any)) {
      if (await this._toggleByKeyboard(locator, op)) return { via: 'keyboard' };
      const surrogate = await this._toggleByLabel(locator, element, op);
      if (surrogate) return { via: 'label', surrogate };
      await performDirect(locator, op, undefined, true);
      return { via: 'force' };
    }
    if (op === ELEMENT_OP.CLICK && INTERCEPTED_CLICK.test(message)) {
      await locator.scrollIntoViewIfNeeded().catch(() => undefined);
      try {
        await locator.click();
        return { via: 'direct' };
      } catch {
        await locator.click({ force: true });
        return { via: 'force' };
      }
    }
    throw err;
  }

  /** Focuses the control and presses Space; true when the control then shows the state the operation asked for. */
  private async _toggleByKeyboard(locator: Locator, op: string): Promise<boolean> {
    try {
      await locator.focus();
      await this.page.keyboard.press(TOGGLE_KEY);
    } catch {
      return false;
    }
    return toggleSatisfied(locator, op);
  }

  /** Clicks the control's associated label when its text addresses exactly one element; returns that label as a surrogate. */
  private async _toggleByLabel(locator: Locator, element: PageElement, op: string): Promise<PageElement | undefined> {
    const text = await locator.evaluate((el: any) => String(el.labels?.[0]?.innerText || '').replace(/\s+/g, ' ').trim()).catch(() => '');
    if (!text) return undefined;
    const candidate: Candidate = { strategy: 'text', args: [text] };
    if (!(await this._isUnique(candidate))) return undefined;
    try {
      await toLocator(this.page, candidate).click();
    } catch {
      return undefined;
    }
    if (!(await toggleSatisfied(locator, op))) return undefined;
    return {
      name: `${element.name}${SURROGATE_SUFFIX}`, strategy: 'text', args: [text], tag: 'label', description: `visible label of ${element.name}; clicking it toggles the control`,
    };
  }

  /**
   * Performs a page-level operation: a navigation, a key press, a viewport change, or opening / closing a tab.
   * @param {string} op - A PAGE_OP value
   * @param {string} [value] - The key name (pressKey) or "<width>x<height>" (setViewport)
   * @param {ReadonlyArray<PageElement>} [elements] - Verified elements of the current state, scanned for focus after a Tab press
   * @returns {Promise<PageActionResult>}
   */
  async performPage(op: string, value?: string, elements: ReadonlyArray<PageElement> = []): Promise<PageActionResult> {
    this._actionContext = { state: this._stateName, op };
    if (op === PAGE_OP.PRESS_KEY) return this._pressKey(value, elements);
    if (op === PAGE_OP.SET_VIEWPORT) {
      await this.page.setViewportSize(parseViewport(value));
      await this.settle();
      return {};
    }
    if (op === PAGE_OP.OPEN_NEW_TAB) return this._openNewTab();
    if (op === PAGE_OP.CLOSE_TAB) return this._closeTab();
    // 'commit' for the same reason as goto(): the lifecycle events are gated on a blocking script.
    if (op === PAGE_OP.RELOAD) await this.page.reload({ waitUntil: 'commit' });
    else if (op === PAGE_OP.GO_BACK) await this.page.goBack({ waitUntil: 'commit' });
    else if (op === PAGE_OP.GO_FORWARD) await this.page.goForward({ waitUntil: 'commit' });
    else throw new Error(`Unsupported page operation "${op}"`);
    await this._waitForInteractiveDom();
    await this.settle();
    return {};
  }

  private async _pressKey(key: string | undefined, elements: ReadonlyArray<PageElement>): Promise<PageActionResult> {
    if (!key) throw new Error(`Page operation "${PAGE_OP.PRESS_KEY}" requires a key name`);
    await this.page.keyboard.press(key);
    await this._settleWatchingStatus();
    if (!FOCUS_KEYS.has(key)) return {};
    const focused = await this._focusedElement(elements);
    return focused ? { focused } : {};
  }

  /** The verified element that holds focus, among the first MAX_FOCUS_SCAN given. */
  private async _focusedElement(elements: ReadonlyArray<PageElement>): Promise<string | undefined> {
    for (const element of elements.slice(0, DISCOVERY_SETTINGS.MAX_FOCUS_SCAN)) {
      // eslint-disable-next-line no-await-in-loop -- one element at a time against the live page
      const focused = await toLocator(this.page, element)
        .evaluateAll((els: any[]) => els.length === 1 && els[0] === (globalThis as any).document.activeElement)
        .catch(() => false);
      if (focused) return element.name;
    }
    return undefined;
  }

  /** Opens a new tab in the same context and makes it the current page; the previous page is kept to return to. */
  private async _openNewTab(): Promise<PageActionResult> {
    const page = await this._context.newPage();
    this._pages.push(this.page);
    this.page = page;
    this._statusMessages = [];
    this._trackRequests(page);
    return {};
  }

  /** Closes the current tab and returns to the one it was opened from. */
  private async _closeTab(): Promise<PageActionResult> {
    const previous = this._pages.pop();
    if (!previous) throw new Error(`Page operation "${PAGE_OP.CLOSE_TAB}" needs a tab opened with "${PAGE_OP.OPEN_NEW_TAB}" first`);
    await this.page.close().catch(() => undefined);
    this.page = previous;
    this._statusMessages = [];
    await this.settle();
    return {};
  }

  /** Storage keys, kinds and lengths as the page holds them now; empty when the page cannot be asked (mid-navigation). */
  private async _storageSnapshot(): Promise<StorageEntry[]> {
    return this.page.evaluate(`(${STORAGE_SNAPSHOT_SCRIPT})()`).then((entries) => (Array.isArray(entries) ? entries : [])).catch(() => []);
  }

  /** Records the storage keys the last action wrote, against that action. */
  private async _recordStorageWrites(before: StorageEntry[]): Promise<void> {
    const after = await this._storageSnapshot();
    observeStorage(this._observedStorage, storageDiff(before, after), this._actionContext);
  }

  /** Closes the browser. */
  async close(): Promise<void> {
    await this._browser.close();
  }
}
