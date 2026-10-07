'use strict';

/**
 * @fileoverview Read-only survey of the running application, taken before any test case exists so the test case
 * generator can name the controls the application really has.
 *
 * Read-only by construction. The survey opens addresses (the profile's entry paths and the same-origin addresses the
 * requirement names), signs in when the profile declares a form sign-in, clicks a control only when the AUT profile
 * lists its exact name in discovery.survey.open, and presses Escape to close what that click opened. It never fills a
 * field outside the sign-in, never clicks anything else, and dismisses every native dialog. Nothing classifies a
 * click as harmless, so the survey takes no decision of its own: the profile's list is the only lever.
 *
 * It fails soft: an application that cannot be reached or signed in to yields no survey and one warning.
 */

import { Dialog } from '@playwright/test';
import { ApplicationSurvey, SurveyPage } from '../../../core/types';
import { ResolvedAutProfile } from '../../../core/aut/AutProfile';
import { surveyPageLabel } from '../../../core/aut/applicationSurvey';
import { DISCOVERY_SETTINGS, SURVEY_SETTINGS } from '../constants';
import { resolveCredentials } from '../discovery/authBootstrap';
import { DiscoverySession, collectRawElements, detectOverlay, toLocator } from '../discovery/domDiscovery';
import {
  PageElement, PageMap, PageState, emptyPageMap, stateKey,
} from '../discovery/pageMap';
import {
  captureAndMerge, captureEntry, goToSignInEntry, signIn,
} from '../discovery/sessionSteps';
import { agentSecrets } from '../secrets/secretGuard';
import {
  buildSurvey, requirementPaths, requirementWords, surveyPageOf, surveyPageSize, withoutBase,
} from './surveyModel';

/** Inputs for surveying one requirement's application. */
export interface SurveyParams {
  profile: ResolvedAutProfile;
  /** analyzedRequirements artifact; the same-origin addresses it names are opened too. */
  analysis: any;
  logger?: any;
  headless?: boolean;
}

/** What a survey run produced: the survey, or none with the warning that says why. */
export interface SurveyOutcome {
  survey: ApplicationSurvey | null;
  warnings: string[];
}

/** Raised inside a run when the application cannot be surveyed; reported as the run's single warning. */
class SurveyUnavailable extends Error {}

/** Everything one survey run accumulates. */
interface SurveyRun {
  session: DiscoverySession;
  map: PageMap;
  pages: SurveyPage[];
  /** Listed controls not opened yet. */
  remaining: string[];
  /** Keys of the states already surveyed. */
  seen: Set<string>;
  warnings: string[];
  /** Messages of native dialogs the last click raised. */
  dialogs: string[];
  /** Set when the profile lets the survey open controls that declare they open something: the requirement's words. */
  declaredFor?: Set<string>;
  /** Names of the controls already opened, a count aside, so none is opened twice. */
  opened: Set<string>;
  logger?: any;
}

const firstLine = (err: any): string => String(err?.message ?? err).split('\n')[0];

/**
 * Whether an element is one entry of a repeated structure — a table row, a list entry, one of several same-shaped
 * cards — so that its name is a record's content rather than part of the page (runs in the browser).
 */
function inRepeatedStructure(el: any, { structural, min }: { structural: boolean; min: number }): boolean {
  const row = el.closest('tr,[role="row"]');
  if (row && !row.closest('thead') && !row.querySelector('th[scope="col"],[role="columnheader"]')) return true;
  // An action or a tab names itself; navigation and menus list places, not records.
  if (structural || el.closest('nav,[role="navigation"],[role="menu"],[role="menubar"],[role="tablist"],[role="toolbar"],header,aside,footer')) return false;
  if (el.closest('li,[role="listitem"],[role="option"],[role="article"],article')) return true;
  const shapeOf = (node: any) => `${node.tagName}|${node.getAttribute('class') || ''}|${(Array.from(node.children) as any[]).map((child) => child.tagName).join(',')}`;
  for (let node = el; node && node.parentElement && node.tagName !== 'BODY'; node = node.parentElement) {
    if (node.children.length === 0) continue;
    const shape = shapeOf(node);
    if ((Array.from(node.parentElement.children) as any[]).filter((sibling) => shapeOf(sibling) === shape).length >= min) return true;
  }
  return false;
}

/**
 * The state without the named elements that sit inside a repeated structure: a record's name is data, which changes
 * with the data and must reach neither the survey file nor a prompt. Fields and page copy are kept as discovery
 * captured them (discovery already leaves record text out of page copy).
 */
async function withoutRecordContent(session: DiscoverySession, state: PageState): Promise<PageState> {
  const kept: PageElement[] = [];
  for (const element of state.elements) {
    const isField = SURVEY_SETTINGS.FIELD_TAGS.includes(element.tag) || SURVEY_SETTINGS.FIELD_ROLES.includes(element.role || '');
    if (!element.role || isField || element.strategy === 'env') {
      kept.push(element);
      continue;
    }
    const options = { structural: SURVEY_SETTINGS.STRUCTURAL_ROLES.includes(element.role), min: DISCOVERY_SETTINGS.REPEATED_SIBLINGS_MIN };
    // eslint-disable-next-line no-await-in-loop -- each element is read from the live page in turn
    const repeated = await toLocator(session.page, element).evaluate(inRepeatedStructure, options).catch(() => true);
    if (!repeated) kept.push(element);
  }
  return { ...state, elements: kept };
}

/** Address of the page as the browser shows it, relative to the base URL. */
function currentAddress(session: DiscoverySession): string {
  const url = new URL(session.page.url());
  return `${url.pathname}${url.search}`;
}

/** A count a control carries after its name — "Filters (1)", "Inbox 3" — which changes with the data. */
const COUNT_SUFFIX = /\s*\(?\d[\d,.]*\)?$/;

const withoutCount = (name: string): string => name.replace(COUNT_SUFFIX, '').trim();

/**
 * The listed control on a state: a verified element of an openable role whose accessible name is the entry, a count
 * after either name aside. The list is the project's pool of controls that are safe to open, on whichever page a
 * requirement leads to: an entry is used where its control is present and ignored everywhere else.
 */
function listedControl(state: PageState, name: string): PageElement | undefined {
  const wanted = withoutCount(name);
  const openable = state.elements.filter((element) => SURVEY_SETTINGS.OPENABLE_ROLES.includes(element.role || ''));
  return openable.find((element) => element.accessibleName === name)
    || openable.find((element) => withoutCount(element.accessibleName || '') === wanted);
}

/**
 * Closes what a listed control opened on the page it was clicked on. Escape first; the page is opened again by its
 * address when what was opened is not an overlay (Escape may not close it) or an overlay is still there afterwards.
 */
async function closeOpened(run: SurveyRun, address: string, base: PageState, opened: PageState): Promise<void> {
  const { session } = run;
  await session.page.keyboard.press(SURVEY_SETTINGS.CLOSE_KEY);
  await session.settle(true);
  const overlay = detectOverlay(await collectRawElements(session.page, run.map.testIdAttribute));
  if (opened.overlay && stateKey({ urlPath: session.currentPath(), overlay }) === stateKey(base)) return;
  await session.goto(address);
}

/**
 * Clicks one listed control and records what it showed. A click that leads to another address is a way to reach
 * that page: the page is surveyed like any other, then the browser returns to where the control was clicked.
 */
async function openControl(run: SurveyRun, base: PageState, basePage: SurveyPage, element: PageElement, name: string): Promise<void> {
  const { session } = run;
  const address = currentAddress(session);
  run.dialogs = [];
  await session.perform(element, 'click');
  if (run.dialogs.length > 0) run.warnings.push(`Survey: "${name}" raised a native dialog, which was dismissed`);
  const opened = await captureAndMerge(session, run.map);
  if (opened.urlPath !== base.urlPath) {
    // eslint-disable-next-line no-use-before-define -- the two functions call each other; the listed controls bound the depth
    await surveyState(run, opened, name);
    await session.goto(address);
    return;
  }
  const page = withoutBase(surveyPageOf(await withoutRecordContent(session, opened), name), basePage);
  if (surveyPageSize(page) > 0) {
    run.pages.push(page);
    run.logger?.info?.('Survey opened a listed control', { control: name, shows: surveyPageLabel(page), names: surveyPageSize(page) });
  } else if (run.dialogs.length === 0) {
    run.warnings.push(`Survey: "${name}" was clicked on ${base.urlPath} and showed nothing new`);
  }
  await closeOpened(run, address, base, opened);
}

/** Whether the control says in its markup that it opens a menu, a popover or a tab, and is not one of a record's own (runs in the browser). */
function declaresItOpens(located: any): boolean {
  // A control verified by its text is located at the text inside it; what it declares is on the control itself
  const el = located.closest('button,[role="button"],[role="tab"],a') || located;
  if (el.closest('tr,li,[role="row"],[role="listitem"],[role="option"],article,[role="article"]') && !el.closest('thead,nav,[role="tablist"]')) return false;
  const popup = el.getAttribute('aria-haspopup');
  if (popup && popup !== 'false') return true;
  if (el.getAttribute('role') === 'tab') return el.getAttribute('aria-selected') !== 'true';
  return el.getAttribute('aria-expanded') === 'false';
}

/** The name a control shows: its accessible name, or the text it is addressed by when that is how it was verified. */
const shownName = (element: PageElement): string => element.accessibleName || (element.strategy === 'text' ? element.args[0] : '') || '';

/** The words of a control's name, as requirementWords reads them. */
const nameWordsOf = (name: string): string[] => name.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || [];

/**
 * Opens the controls of a page that declare they open something and that the requirement talks about: every word of
 * the control's name is a word of the requirement. A name the requirement does not use is somebody else's menu, and a
 * name that reads as an action on data is never opened this way.
 */
async function openDeclared(run: SurveyRun, captured: PageState, basePage: SurveyPage): Promise<void> {
  const words = run.declaredFor as Set<string>;
  const candidates = captured.elements.filter((element) => {
    const name = shownName(element);
    const nameWords = nameWordsOf(name);
    return SURVEY_SETTINGS.DECLARED_OPENER_ROLES.includes(element.role || '') && !run.opened.has(withoutCount(name))
      && nameWords.length > 0 && nameWords.every((word) => words.has(word)) && !SURVEY_SETTINGS.NEVER_OPEN_UNLISTED.test(name);
  });
  let openedHere = 0;
  for (const element of candidates) {
    if (openedHere >= SURVEY_SETTINGS.MAX_DECLARED_PER_PAGE) break;
    const name = shownName(element);
    try {
      const locator = toLocator(run.session.page, element);
      // eslint-disable-next-line no-await-in-loop -- one browser page, one control at a time
      if (!(await locator.evaluate(declaresItOpens)) || !(await locator.isEnabled())) continue;
      openedHere += 1;
      run.opened.add(withoutCount(name));
      // eslint-disable-next-line no-await-in-loop
      await openControl(run, captured, basePage, element, name);
    } catch (err: any) {
      run.warnings.push(`Survey: "${name}" could not be opened on ${captured.urlPath}: ${firstLine(err)}`);
      // eslint-disable-next-line no-await-in-loop -- leave the page as it was found before the next control
      await run.session.goto(captured.urlPath).catch(() => undefined);
    }
  }
}

/**
 * Surveys the state the browser is on: records what it shows, then opens each listed control that is present and
 * enabled here and has not been opened yet — and, when the profile allows it, the controls that declare they open
 * something. A state already surveyed is skipped.
 */
async function surveyState(run: SurveyRun, captured: PageState, openedBy?: string): Promise<void> {
  if (run.seen.has(stateKey(captured))) return;
  run.seen.add(stateKey(captured));
  const basePage = surveyPageOf(await withoutRecordContent(run.session, captured), openedBy);
  run.pages.push(basePage);
  for (const name of [...run.remaining]) {
    const element = listedControl(captured, name);
    if (!element || !run.remaining.includes(name)) continue;
    try {
      // eslint-disable-next-line no-await-in-loop -- one browser page, one control at a time
      if (!(await toLocator(run.session.page, element).isEnabled())) continue;
      // Entries that differ only in the count name the same control; it is opened once
      run.remaining = run.remaining.filter((item) => withoutCount(item) !== withoutCount(name));
      run.opened.add(withoutCount(name));
      // eslint-disable-next-line no-await-in-loop
      await openControl(run, captured, basePage, element, name);
    } catch (err: any) {
      run.warnings.push(`Survey: "${name}" could not be opened on ${captured.urlPath}: ${firstLine(err)}`);
      // eslint-disable-next-line no-await-in-loop -- leave the page as it was found before the next control
      await run.session.goto(captured.urlPath).catch(() => undefined);
    }
  }
  // Only on a page itself: what a dialog or menu holds was opened for a look, not to be explored further
  if (run.declaredFor && !captured.overlay) await openDeclared(run, captured, basePage);
}

/** Opens an address and surveys the state it shows; an address that cannot be opened is a warning, not a failure. */
async function surveyAddress(run: SurveyRun, urlPath: string): Promise<void> {
  try {
    await run.session.goto(urlPath);
    await surveyState(run, await captureAndMerge(run.session, run.map));
  } catch (err: any) {
    run.warnings.push(`Survey: ${urlPath} could not be opened: ${firstLine(err)}`);
  }
}

/** Whether the profile declares a form sign-in with credentials to perform it. */
function signsIn(profile: ResolvedAutProfile): boolean {
  return profile.auth.strategy === 'form' && Object.keys(profile.auth.credentialEnvVars || {}).length > 0;
}

/** Signs in from the entry state that holds the form and surveys the page the sign-in lands on. */
async function signInAndSurvey(run: SurveyRun, profile: ResolvedAutProfile): Promise<void> {
  const { missing } = resolveCredentials(profile.auth.credentialEnvVars || {}, process.env);
  if (missing.length > 0) throw new SurveyUnavailable(`credential environment variable(s) not set: ${missing.join(', ')}`);
  const from = await goToSignInEntry(run.session, run.map, profile.discovery.entryPaths);
  const outcome = from ? await signIn(run.session, run.map, profile, from) : { reason: 'no entry page was captured' };
  if (!outcome.state) throw new SurveyUnavailable(`sign-in failed: ${outcome.reason}`);
  await surveyState(run, outcome.state);
}

/** The part of a survey that needs the application. */
async function surveyLive(run: SurveyRun, params: SurveyParams): Promise<void> {
  const { profile } = params;
  // A native confirm() or alert() blocks the page; it is dismissed, never accepted. Leaving a page is allowed.
  run.session.page.on('dialog', (dialog: Dialog) => {
    run.dialogs.push(dialog.message());
    (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()).catch(() => undefined);
  });
  for (const entryPath of profile.discovery.entryPaths) {
    // eslint-disable-next-line no-await-in-loop -- one browser page, sequential navigation
    await surveyState(run, await captureEntry(run.session, run.map, entryPath, params.logger));
  }
  const paths = requirementPaths(params.analysis, profile.baseURL);
  if (signsIn(profile)) {
    await signInAndSurvey(run, profile);
    // An entry path behind the login form showed the form while signed out; it shows its own page now.
    paths.unshift(...profile.discovery.entryPaths);
  }
  for (const urlPath of [...new Set(paths)]) {
    // eslint-disable-next-line no-await-in-loop
    await surveyAddress(run, urlPath);
  }
}

/**
 * Surveys the application a requirement is about. Never throws and never writes anything: the caller decides where
 * the survey is kept.
 * @param {SurveyParams} params
 * @returns {Promise<SurveyOutcome>} `survey` is null when the profile does not enable the survey (no warning) or the
 *   application could not be surveyed (one warning)
 */
export async function runApplicationSurvey(params: SurveyParams): Promise<SurveyOutcome> {
  const { profile } = params;
  const settings = profile.discovery.survey;
  if (!settings?.enabled) return { survey: null, warnings: [] };
  const skipped = (reason: string): SurveyOutcome => ({
    survey: null, warnings: [`Application survey skipped — ${reason}. Test cases were generated from the requirement alone.`],
  });
  if (!profile.baseURL) return skipped(`environment variable ${profile.baseUrlEnv} is not set`);

  let session: DiscoverySession | null = null;
  try {
    session = await DiscoverySession.open({
      baseURL: profile.baseURL,
      testIdAttribute: profile.testIdAttribute,
      dynamicIdPatterns: (profile.discovery.dynamicIdPatterns || []).map((pattern) => new RegExp(pattern)),
      headless: params.headless,
      extraLocators: [],
    });
    const run: SurveyRun = {
      session,
      map: emptyPageMap('survey', profile.testIdAttribute),
      pages: [],
      remaining: [...new Set((settings.open || []).map((name) => name.trim()).filter(Boolean))],
      seen: new Set(),
      warnings: [],
      dialogs: [],
      opened: new Set(),
      ...(settings.openDeclared ? { declaredFor: requirementWords(params.analysis) } : {}),
      logger: params.logger,
    };
    await surveyLive(run, params);
    const survey = buildSurvey({ baseOrigin: new URL(profile.baseURL).origin, pages: run.pages, notOpened: run.remaining }, agentSecrets(profile));
    params.logger?.info?.('Application survey captured', { pages: survey.pages.length, notOpened: survey.notOpened, fingerprint: survey.fingerprint });
    return { survey, warnings: run.warnings };
  } catch (err: any) {
    params.logger?.warn?.('Application survey failed', { error: firstLine(err) });
    return skipped(err instanceof SurveyUnavailable ? err.message : `the application could not be surveyed: ${firstLine(err)}`);
  } finally {
    await session?.close().catch(() => undefined);
  }
}
