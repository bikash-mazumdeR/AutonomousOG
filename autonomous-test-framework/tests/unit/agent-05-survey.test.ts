/**
 * @fileoverview The read-only application survey against a local, application-neutral static site (no internet
 * needed): what it may click, what it records, and how it fails soft.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { runApplicationSurvey } from '../../agents/05-playwright-script-generator/survey/applicationSurvey';
import {
  buildSurvey, requirementPaths, surveyPageOf, withoutBase,
} from '../../agents/05-playwright-script-generator/survey/surveyModel';
import { PageState } from '../../agents/05-playwright-script-generator/discovery/pageMap';
import { ResolvedAutProfile, validateAutProfile } from '../../core/aut/AutProfile';
import {
  saveSurvey, summarizeSurvey, surveyFileFor, surveyNames,
} from '../../core/aut/applicationSurvey';
import { projectPaths } from '../../core/aut/projectPaths';
import { SurveyPage } from '../../core/types';

jest.setTimeout(180000);

const ACCOUNT = { email: 'qa@example.test', password: 'Survey-Pass-1' };

const LOGIN_PAGE = `<!doctype html><html><body>
<h1>Sign in</h1>
<form onsubmit="event.preventDefault(); location.href = '/items';">
  <label for="email">Email</label><input id="email" type="email" />
  <label for="password">Password</label><input id="password" type="password" />
  <button type="submit">Sign in</button>
</form></body></html>`;

/**
 * A record list with every kind of control the survey has to tell apart: a dialog that closes on Escape, one that
 * does not, an inline panel, a native confirm, a link to another page, a disabled control, a destructive control the
 * profile does not list, and the records themselves.
 */
const ITEMS_PAGE = `<!doctype html><html><body>
<nav><a href="/reports">Reports</a></nav>
<h1>Items</h1>
<p>Manage your items.</p>
<div>Signed in as <span>${ACCOUNT.email}</span></div>
<button type="button" onclick="fetch('/hit/add'); document.getElementById('add').hidden = false">Add item</button>
<button type="button" onclick="document.getElementById('sticky').hidden = false">Import</button>
<button type="button" onclick="document.getElementById('panel').hidden = false">Filters (1)</button>
<button type="button" onclick="if (confirm('Archive every item?')) fetch('/hit/archive')">Archive</button>
<button type="button" onclick="fetch('/hit/delete'); document.title = 'deleted'">Delete all items</button>
<button type="button" disabled>Export</button>
<div id="panel" hidden><label for="status">Status</label><select id="status"><option>Open</option></select></div>
<table>
  <thead><tr><th>Name</th><th>Stage</th></tr></thead>
  <tbody>
    <tr><td><a href="/items/1">Alpha One</a></td><td>Open</td></tr>
    <tr><td><a href="/items/2">Beta Two</a></td><td>Open</td></tr>
  </tbody>
</table>
<div role="dialog" aria-labelledby="add-title" id="add" hidden>
  <h2 id="add-title">New item</h2>
  <label for="item-name">Item name</label><input id="item-name" type="text" />
  <button type="button">Save item</button>
</div>
<div role="dialog" aria-labelledby="sticky-title" id="sticky" hidden>
  <h2 id="sticky-title">Import items</h2>
  <p>Choose a file to import.</p>
</div>
<script>
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') document.getElementById('add').hidden = true; });
</script></body></html>`;

/**
 * A page whose controls say in their markup what they do: two menu buttons, a button that opens a confirmation, a
 * plain button and a pair of tabs. Each click is counted, so a test can tell which were clicked.
 */
const DECLARED_PAGE = `<!doctype html><html><body>
<h1>Orders</h1>
<button type="button" aria-haspopup="menu" aria-expanded="false" onclick="fetch('/hit/sort'); document.getElementById('sort-menu').hidden = false"><span>Sort orders</span></button>
<div role="menu" id="sort-menu" hidden><div role="menuitem" tabindex="-1">Newest first</div><div role="menuitem" tabindex="-1">Oldest first</div></div>
<button type="button" aria-haspopup="menu" onclick="fetch('/hit/account')">Account menu</button>
<button type="button" aria-haspopup="dialog" onclick="fetch('/hit/delete')">Delete orders</button>
<button type="button" onclick="fetch('/hit/plain')">Orders summary</button>
<div role="tablist">
  <button type="button" role="tab" aria-selected="true">Open orders</button>
  <button type="button" role="tab" aria-selected="false" onclick="fetch('/hit/tab'); document.getElementById('panel').textContent = 'Closed orders are listed here'">Closed orders</button>
</div>
<p id="panel">Open orders are listed here</p>
<script>
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') document.getElementById('sort-menu').hidden = true; });
</script></body></html>`;

const REPORTS_PAGE = '<!doctype html><html><body><h1>Reports</h1><button type="button">Run report</button></body></html>';

const state = (elements: PageState['elements'], overlay?: PageState['overlay']): PageState => ({
  name: 'items', urlPath: '/items', ...(overlay ? { overlay } : {}), elements,
});

describe('Application survey — the survey as data', () => {
  const elements: PageState['elements'] = [
    { name: 'itemsHeading', strategy: 'role', args: ['heading', 'Items'], tag: 'h1', role: 'heading', accessibleName: 'Items' },
    { name: 'addItemButton', strategy: 'role', args: ['button', 'Add item'], tag: 'button', role: 'button', accessibleName: 'Add item' },
    { name: 'emailInput', strategy: 'label', args: ['Email'], tag: 'input', role: 'textbox', accessibleName: 'Email', inputType: 'email' },
    { name: 'stateSelect', strategy: 'css', args: ['label:text-is("State") + button'], tag: 'button', role: 'combobox', accessibleName: 'Select state' },
    { name: 'manageText', strategy: 'text', args: ['Manage your items.'], tag: 'p', description: 'static text' },
    { name: 'accountIdentifier', strategy: 'env', args: ['SAMPLE_EMAIL'], tag: 'span' },
    { name: 'navigation', strategy: 'role', args: ['navigation'], tag: 'nav', role: 'navigation' },
    { name: 'ownerLink', strategy: 'role', args: ['link', ACCOUNT.email], tag: 'a', role: 'link', accessibleName: ACCOUNT.email },
  ];

  it('keeps the names a user sees, grouped by what carries them, and nothing addressed through the environment', () => {
    const page = surveyPageOf(state(elements, { role: 'dialog', name: 'New item' }), 'Add item');
    expect(page).toEqual({
      urlPath: '/items',
      overlay: { role: 'dialog', name: 'New item' },
      openedBy: 'Add item',
      headings: ['Items'],
      controls: [{ role: 'button', name: 'Add item' }, { role: 'link', name: ACCOUNT.email }],
      fields: [{ name: 'Email', kind: 'email' }, { name: 'State', kind: 'combobox' }],
      texts: ['Manage your items.'],
    });
    expect(JSON.stringify(page)).not.toContain('SAMPLE_EMAIL');
  });

  it('drops every name holding a secret value and fingerprints the content, not the capture time', () => {
    const secrets = [{ value: ACCOUNT.email, placeholder: '{{validEmail}}' }];
    const parts = { baseOrigin: 'http://127.0.0.1:1', pages: [surveyPageOf(state(elements))], notOpened: ['Export'] };
    const first = buildSurvey(parts, secrets, new Date('2026-01-01T00:00:00Z'));
    const second = buildSurvey(parts, secrets, new Date('2026-02-02T00:00:00Z'));
    expect(JSON.stringify(first)).not.toContain(ACCOUNT.email);
    expect(first.capturedAt).not.toBe(second.capturedAt);
    expect(first.fingerprint).toBe(second.fingerprint);
    expect(buildSurvey({ ...parts, notOpened: [] }, secrets).fingerprint).not.toBe(first.fingerprint);
    expect(surveyNames(first)).toEqual(['Items', 'Add item', 'Email', 'State', 'Manage your items.']);
    expect(summarizeSurvey(first)).toEqual({
      capturedAt: first.capturedAt, pages: ['/items'], notOpened: ['Export'], fingerprint: first.fingerprint,
    });
  });

  it('records for an opened view only what the click added to the page', () => {
    const base: SurveyPage = surveyPageOf(state(elements));
    const opened = surveyPageOf(state([...elements, {
      name: 'statusSelect', strategy: 'label', args: ['Status'], tag: 'select', role: 'combobox', accessibleName: 'Status',
    }]), 'Filters (1)');
    expect(withoutBase(opened, base)).toEqual({
      urlPath: '/items', openedBy: 'Filters (1)', headings: [], controls: [], fields: [{ name: 'Status', kind: 'combobox' }], texts: [],
    });
  });

  it('finds the same-origin addresses a requirement names in its test data and criteria', () => {
    const analysis = {
      features: [{
        id: 'F-01',
        name: 'Items Feature',
        userStories: [{
          id: 'US-01',
          acceptanceCriteria: ['Opening http://127.0.0.1:4000/items/archive shows the archive.', 'See https://other.example.test/help for help.'],
          testDataValues: [{ name: 'itemsUrl', value: 'http://127.0.0.1:4000/items?view=list' }, { name: 'secret', sensitive: true }],
        }],
      }],
    };
    expect(requirementPaths(analysis, 'http://127.0.0.1:4000/')).toEqual(['/items', '/items/archive']);
    expect(requirementPaths(analysis, null)).toEqual([]);
  });

  it('follows the requirement it is given: addresses anywhere in the analysis, never one with a record placeholder', () => {
    // Another requirement keeps its addresses in other places; the survey knows no page of its own.
    const analysis = {
      features: [{
        id: 'F-01',
        description: 'Reports live at http://127.0.0.1:4000/reports.',
        userStories: [{
          id: 'US-01',
          acceptanceCriteria: ['A report opens at http://127.0.0.1:4000/reports/{reportId}.'],
          businessRules: [{ id: 'BR-1', text: 'Exports are listed on http://127.0.0.1:4000/reports/exports\\' }],
          testDataValues: [],
        }],
      }],
      stateTransitions: [{ from: 'draft', to: 'sent', trigger: 'Send on http://127.0.0.1:4000/reports/outbox' }],
      integrationPoints: [{ id: 'IP-1', endpoint: 'http://127.0.0.1:4000/reports/:id/share' }],
      // A human's answer is part of the requirement; the address the question only guessed is not.
      ambiguities: [{ question: 'Is the history at http://127.0.0.1:4000/reports/guessed?', resolution: 'http://127.0.0.1:4000/reports/history' }],
    };
    expect(requirementPaths(analysis, 'http://127.0.0.1:4000/')).toEqual(['/reports', '/reports/exports', '/reports/outbox', '/reports/history']);
  });

  it('saves a survey under the standard stem of the requirement, in the directory it is given', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-survey-'));
    try {
      const analysis = { features: [{ id: 'F-01', name: 'Items Feature' }] };
      const file = surveyFileFor('sample', analysis, tmp);
      const survey = buildSurvey({ baseOrigin: 'http://127.0.0.1:1', pages: [], notOpened: [] }, []);
      saveSurvey(file, survey);
      expect(path.basename(file)).toBe('Items.json');
      expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual(survey);
      expect(surveyFileFor('sample', analysis)).toBe(path.join(projectPaths('sample').surveyDir, 'Items.json'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Application survey — profile settings', () => {
  const profile = (survey: unknown) => ({
    projectId: 'sample',
    displayName: 'Sample',
    baseUrlEnv: 'SAMPLE_BASE_URL',
    browsers: ['chromium'],
    discovery: { entryPaths: ['/'], maxDepth: 2, executeTestSteps: false, ...(survey === undefined ? {} : { survey }) },
    auth: { strategy: 'none' },
    secretsEnvVars: [],
    couplingGuardTokens: [],
  });

  it('accepts a profile with or without a survey block and rejects a malformed one', () => {
    expect(validateAutProfile(profile(undefined))).toEqual([]);
    expect(validateAutProfile(profile({ enabled: true, open: ['Add item'] }))).toEqual([]);
    expect(validateAutProfile(profile({ enabled: false }))).toEqual([]);
    expect(validateAutProfile(profile({ open: ['Add item'] }))).toEqual(['discovery.survey.enabled must be a boolean']);
    expect(validateAutProfile(profile({ enabled: true, open: ['Add item', ' '] }))).toEqual(['discovery.survey.open must be an array of non-empty control names']);
    expect(validateAutProfile(profile('yes'))).toEqual(['discovery.survey must be an object']);
  });
});

describe('Application survey — against the running application', () => {
  let server: http.Server;
  let baseURL: string;
  const hits: Record<string, number> = {};
  const ENV = { email: 'SURVEY_SAMPLE_EMAIL', password: 'SURVEY_SAMPLE_PASSWORD' };

  const profile = (overrides: Partial<ResolvedAutProfile> = {}): ResolvedAutProfile => ({
    projectId: 'sample',
    slug: 'sample',
    displayName: 'Sample',
    baseUrlEnv: 'SAMPLE_BASE_URL',
    baseURL,
    browsers: ['chromium'],
    discovery: {
      entryPaths: ['/login'],
      maxDepth: 2,
      executeTestSteps: false,
      survey: { enabled: true, open: ['Import', 'Add item', 'Filters (1)', 'Archive', 'Export', 'Missing', 'Reports'] },
    },
    auth: { strategy: 'form', credentialEnvVars: { validEmail: ENV.email, validPassword: ENV.password } },
    secretsEnvVars: [ENV.email, ENV.password],
    couplingGuardTokens: [],
    ...overrides,
  });

  beforeAll(async () => {
    process.env[ENV.email] = ACCOUNT.email;
    process.env[ENV.password] = ACCOUNT.password;
    server = http.createServer((req, res) => {
      const url = req.url || '/';
      if (url.startsWith('/hit/')) hits[url.slice(5)] = (hits[url.slice(5)] || 0) + 1;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (url.startsWith('/items')) res.end(ITEMS_PAGE);
      else if (url.startsWith('/reports')) res.end(REPORTS_PAGE);
      else if (url.startsWith('/declared')) res.end(DECLARED_PAGE);
      else res.end(LOGIN_PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    delete process.env[ENV.email];
    delete process.env[ENV.password];
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('opens a control that declares it opens something only when the profile allows it and the requirement talks about it', async () => {
    const base = profile();
    const declared = (openDeclared: boolean) => profile({
      auth: { strategy: 'none' },
      discovery: { ...base.discovery, entryPaths: ['/declared'], survey: { enabled: true, open: [], openDeclared } },
    });
    const analysis = { features: [{ id: 'F-01', description: 'The user can sort orders, switch between open orders and closed orders, delete orders and read the orders summary.' }] };
    const clicks = () => ({ sort: hits.sort || 0, tab: hits.tab || 0, account: hits.account || 0, delete: hits.delete || 0, plain: hits.plain || 0 });

    const off = await runApplicationSurvey({ profile: declared(false), analysis });
    expect(off.survey?.pages.map((p) => p.openedBy)).toEqual([undefined]);
    expect(clicks()).toEqual({ sort: 0, tab: 0, account: 0, delete: 0, plain: 0 });

    const { survey, warnings } = await runApplicationSurvey({ profile: declared(true), analysis });
    if (!survey) throw new Error(`no survey: ${warnings.join('; ')}`);
    // The menu button and the unselected tab were opened, once each. Not opened: a menu the requirement does not
    // mention, a control named for deleting whatever it declares, and a plain button that declares nothing.
    expect(clicks()).toEqual({ sort: 1, tab: 1, account: 0, delete: 0, plain: 0 });
    const menu = survey.pages.find((p) => p.openedBy === 'Sort orders') as SurveyPage;
    expect(menu.controls.map((control) => control.name)).toEqual(expect.arrayContaining(['Newest first', 'Oldest first']));
    expect(survey.pages.find((p) => p.openedBy === 'Closed orders')?.texts).toContain('Closed orders are listed here');
    // The click counter is shared by the tests of this block; this page's counts are not theirs.
    ['sort', 'tab', 'account', 'delete', 'plain'].forEach((key) => { delete hits[key]; });
  });

  it('opens a listed control whatever count it carries today, so the list does not go stale with the data', async () => {
    const base = profile();
    const counted = profile({ discovery: { ...base.discovery, survey: { enabled: true, open: ['Filters', 'Filters (7)'] } } });
    const { survey, warnings } = await runApplicationSurvey({ profile: counted, analysis: { features: [] } });
    if (!survey) throw new Error(`no survey: ${warnings.join('; ')}`);
    // The page shows "Filters (1)": the entry without a count opens it, and the entry with another count is the same
    // control, so it is neither opened a second time nor reported as missing.
    expect(survey.pages.filter((p) => (p.openedBy || '').startsWith('Filters')).map((p) => p.openedBy)).toEqual(['Filters']);
    expect(survey.notOpened).toEqual([]);
  });

  it('opens only the listed controls, records what they show and leaves everything else untouched', async () => {
    const { survey, warnings } = await runApplicationSurvey({ profile: profile(), analysis: { features: [] } });
    if (!survey) throw new Error(`no survey: ${warnings.join('; ')}`);
    const page = (match: (candidate: SurveyPage) => boolean) => survey.pages.find(match) as SurveyPage;
    const login = page((p) => p.urlPath === '/login');
    const items = page((p) => p.urlPath === '/items' && !p.openedBy);
    const dialog = page((p) => p.openedBy === 'Add item');
    const sticky = page((p) => p.openedBy === 'Import');
    const panel = page((p) => p.openedBy === 'Filters (1)');
    const reports = page((p) => p.urlPath === '/reports');

    // A listed control was clicked exactly once; the destructive one the profile does not list never was.
    expect(hits).toEqual({ add: 1 });
    // The native confirm was dismissed, so what it guarded did not happen.
    expect(warnings).toContain('Survey: "Archive" raised a native dialog, which was dismissed');

    expect(login.fields).toEqual([{ name: 'Email', kind: 'email' }, { name: 'Password', kind: 'password' }]);
    expect(items.headings).toEqual(['Items']);
    expect(items.controls).toEqual(expect.arrayContaining([
      { role: 'button', name: 'Add item' }, { role: 'button', name: 'Delete all items' }, { role: 'link', name: 'Reports' }, { role: 'columnheader', name: 'Name' },
    ]));
    expect(items.texts).toContain('Manage your items.');
    // An overlay is captured as its own view and closed again: the next control was opened on the page itself.
    expect(dialog).toMatchObject({ urlPath: '/items', overlay: { role: 'dialog', name: 'New item' }, headings: ['New item'], fields: [{ name: 'Item name', kind: 'text' }] });
    expect(dialog.controls).toEqual([{ role: 'button', name: 'Save item' }]);
    // A dialog Escape does not close is left by opening the page again, so it never leaks into the next capture.
    expect(sticky).toMatchObject({ overlay: { role: 'dialog', name: 'Import items' }, texts: ['Choose a file to import.'] });
    expect(dialog.texts).not.toContain('Choose a file to import.');
    // What a control shows without an overlay is recorded as what the click added.
    expect(panel).toMatchObject({ urlPath: '/items', headings: [], controls: [], fields: [{ name: 'Status', kind: 'combobox' }] });
    expect(panel.overlay).toBeUndefined();
    // A listed control that leads to another address reaches that page; the survey then returns.
    expect(reports).toMatchObject({ openedBy: 'Reports', headings: ['Reports'], controls: [{ role: 'button', name: 'Run report' }] });

    // Disabled or absent on every surveyed page.
    expect(survey.notOpened).toEqual(['Export', 'Missing']);
    // No record content, no account identifier, no secret.
    const saved = JSON.stringify(survey);
    ['Alpha One', 'Beta Two', ACCOUNT.email, ACCOUNT.password].forEach((value) => expect(saved).not.toContain(value));
    expect(survey.baseOrigin).toBe(baseURL);
    expect(survey.fingerprint).toMatch(/^[0-9a-f]{12}$/);
  });

  it('runs no survey, and says nothing, when the profile does not enable one', async () => {
    const { discovery } = profile();
    expect(await runApplicationSurvey({ profile: profile({ discovery: { ...discovery, survey: undefined } }), analysis: {} })).toEqual({ survey: null, warnings: [] });
    expect(await runApplicationSurvey({ profile: profile({ discovery: { ...discovery, survey: { enabled: false, open: ['Add item'] } } }), analysis: {} }))
      .toEqual({ survey: null, warnings: [] });
  });

  it('fails soft with one warning when the base URL is missing, the application is down or the sign-in fails', async () => {
    const noUrl = await runApplicationSurvey({ profile: profile({ baseURL: null }), analysis: {} });
    expect(noUrl.survey).toBeNull();
    expect(noUrl.warnings).toEqual(['Application survey skipped — environment variable SAMPLE_BASE_URL is not set. Test cases were generated from the requirement alone.']);

    const down = await runApplicationSurvey({ profile: profile({ baseURL: 'http://127.0.0.1:9' }), analysis: {} });
    expect(down.survey).toBeNull();
    expect(down.warnings).toHaveLength(1);
    expect(down.warnings[0]).toMatch(/^Application survey skipped — the application could not be surveyed: /);

    delete process.env[ENV.password];
    try {
      const signedOut = await runApplicationSurvey({ profile: profile(), analysis: {} });
      expect(signedOut.survey).toBeNull();
      expect(signedOut.warnings).toEqual([`Application survey skipped — credential environment variable(s) not set: ${ENV.password}. Test cases were generated from the requirement alone.`]);
    } finally {
      process.env[ENV.password] = ACCOUNT.password;
    }
    expect(hits).toEqual({ add: 1 });
  });
});
