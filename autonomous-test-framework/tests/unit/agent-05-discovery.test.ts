/**
 * @fileoverview Live DOM discovery against a local, application-neutral static site (no internet needed).
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import {
  DiscoverySession, candidateLocators, elementBaseName, parseAriaSnapshotHead,
} from '../../agents/05-playwright-script-generator/discovery/domDiscovery';
import { discoverFeature } from '../../agents/05-playwright-script-generator/discovery/discoverFeature';
import { emptyPageMap, mergeState } from '../../agents/05-playwright-script-generator/discovery/pageMap';
import { boundTexts } from '../../agents/05-playwright-script-generator/discovery/boundTexts';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { ResolvedAutProfile } from '../../core/aut/AutProfile';
import { ChatFn } from '../../agents/05-playwright-script-generator/types';

jest.setTimeout(120000);

const START_PAGE = `<!doctype html><html><head><title>Sample</title></head><body>
<form data-qa="signin-form" onsubmit="event.preventDefault(); const v = document.querySelector('[data-qa=code]').value; if (!v) { const m = document.querySelector('[data-qa=error]'); m.textContent = 'Access code is required'; m.hidden = false; } else { location.href = '/dashboard.html'; }">
  <label for="code">Access code</label>
  <input id="code" data-qa="code" type="text" />
  <button type="submit" data-qa="submit">Sign in</button>
  <button type="button" id="ember12345">Help</button>
  <p data-qa="error" role="alert" hidden></p>
  <span data-qa="dup">A</span><span data-qa="dup">B</span>
</form></body></html>`;

// A profile dialog with plain-text copy, and a save that raises a short-lived toast while the page keeps mutating,
// so the toast is gone before the page is quiet. The 1px span is the screen-reader copy of the toast.
const PROFILE_PAGE = `<!doctype html><html><body>
<button id="open" onclick="document.getElementById('dlg').hidden = false">Open profile</button>
<div role="dialog" aria-labelledby="dlg-title" id="dlg" hidden>
  <h2 id="dlg-title">My Profile</h2>
  <p>View and edit your account information.</p>
  <div><span>qa@example.test</span></div>
  <button id="save">Save Changes</button>
</div>
<section aria-live="polite" id="toasts"></section>
<script>
document.getElementById('save').onclick = () => setTimeout(() => {
  document.getElementById('toasts').innerHTML = '<li role="status"><div><div>Success</div><div>Profile updated successfully</div></div></li>'
    + '<span role="status" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">Notification SuccessProfile updated successfully</span>';
  document.getElementById('dlg').hidden = true;
  setTimeout(() => { document.getElementById('toasts').innerHTML = ''; }, 1200);
  let tick = 0;
  const churn = setInterval(() => { document.body.dataset.tick = String(tick += 1); if (tick > 40) clearInterval(churn); }, 100);
}, 300);
</script></body></html>`;

const DASHBOARD_PAGE = '<!doctype html><html><body><h1 data-qa="welcome">Welcome</h1></body></html>';

/** A sign-in form: email, password and a submit control that lands on the dashboard. */
const AUTH_PAGE = `<!doctype html><html><body>
<form onsubmit="event.preventDefault(); location.href = '/dashboard.html';">
  <label for="email">Email</label><input id="email" type="email" />
  <label for="password">Password</label><input id="password" type="password" />
  <button type="submit">Sign in</button>
</form></body></html>`;

/** A sign-in form that lands on an account page showing the signed-in email. */
const ACCOUNT_AUTH_PAGE = `<!doctype html><html><body>
<form onsubmit="event.preventDefault(); location.href = '/account.html';">
  <label for="email">Email</label><input id="email" type="email" />
  <label for="password">Password</label><input id="password" type="password" />
  <button type="submit">Sign in</button>
</form></body></html>`;

/** The account page: the email is a role-less text node, as a user menu or account header shows it. */
const ACCOUNT_PAGE = `<!doctype html><html><body>
<h1>Account</h1>
<div>Signed in as <span>qa@example.test</span></div>
<button type="button">Sign out</button>
</body></html>`;

/**
 * The same sign-in form, mounted by script well after the page is interactive — the way a client-rendered login
 * page appears: a control is there at once, the form a beat later. The delay exceeds the DOM-quiet window, so the
 * entry capture holds a partial page.
 */
const LATE_AUTH_PAGE = `<!doctype html><html><body>
<button type="button">Help</button>
<div id="root"></div>
<script>
  setTimeout(() => {
    document.getElementById('root').innerHTML = '<form><label for="email">Email</label><input id="email" type="email" />'
      + '<label for="password">Password</label><input id="password" type="password" /><button type="submit">Sign in</button></form>';
    document.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); location.href = '/dashboard.html'; });
  }, 1500);
</script></body></html>`;

/**
 * A dashboard with a modal user menu and a confirmation dialog, built the way headless-UI libraries build them:
 * the menu and dialog are nameless containers, their entries are `menuitem`s named by their text, the dialog is
 * titled through `aria-labelledby`, and while the menu is open the rest of the page is `aria-hidden`.
 */
const MENU_PAGE = `<!doctype html><html><body>
<div id="app">
  <nav><button type="button">Blogs</button></nav>
  <h1>Dashboard</h1>
  <button type="button" aria-haspopup="menu" aria-expanded="false" onclick="openMenu()">B</button>
</div>
<div id="menu" role="menu" hidden>
  <div role="menuitem" tabindex="-1" onclick="openDialog()">Logout</div>
  <div role="menuitem" tabindex="-1">Profile</div>
</div>
<div id="dialog" role="alertdialog" aria-labelledby="dialog-title" aria-describedby="dialog-desc" hidden>
  <h2 id="dialog-title">Log out?</h2>
  <p id="dialog-desc">Are you sure you want to log out?</p>
  <button type="button">Cancel</button>
  <button type="button">Log out</button>
</div>
<script>
  function openMenu() { document.getElementById('menu').hidden = false; document.getElementById('app').setAttribute('aria-hidden', 'true'); }
  function openDialog() { document.getElementById('menu').hidden = true; document.getElementById('dialog').hidden = false; }
</script></body></html>`;

/**
 * A page with more controls than discovery keeps for one state, and a dialog rendered after all of them — where a
 * component library portals it. Its fields are laid out as a label followed by an unnamed dropdown trigger.
 */
const BUSY_PAGE = `<!doctype html><html><body>
<div id="app">
  <button type="button" onclick="document.getElementById('dlg').hidden = false; document.getElementById('app').setAttribute('aria-hidden', 'true')">Add item</button>
  ${Array.from({ length: 170 }, (_, i) => `<button type="button">Row ${i + 1}</button>`).join('')}
</div>
<div role="dialog" aria-labelledby="dlg-title" id="dlg" hidden>
  <h2 id="dlg-title">Add item</h2>
  <div><label>State</label><button type="button" role="combobox" aria-expanded="false"><span>Select state</span></button></div>
  <div><label>City</label><button type="button" role="combobox" aria-expanded="false"><span>Select state first</span></button></div>
  <button type="button">Cancel</button>
  <button type="button">Save item</button>
</div></body></html>`;

/**
 * A record list as a data page lays it out: copy that shares its line with a count, a pagination label, a native
 * table header, and the records themselves as same-shaped cards with no role — clicking a card's name opens it.
 */
const RECORDS_PAGE = `<!doctype html><html><body>
<main role="main">
  <h1>Items</h1>
  <p><span>31 items</span> · Manage your items.</p>
  <div><span>Showing 1–5 of 31 items</span></div>
  <table>
    <thead><tr><th>Name</th><th>Stage</th></tr></thead>
    <tbody><tr><td>Row Only Text</td><td>Open</td></tr><tr><td>Another Row</td><td>Open</td></tr></tbody>
  </table>
  <div id="grid">
    ${['Alpha One', 'Beta Two', 'Gamma Three', 'Delta Four', 'Omega Five'].map((name) => `<div class="card" style="cursor:pointer" onclick="document.getElementById('opened').textContent = 'Opened ' + this.querySelector('b').textContent">
      <div><b>${name}</b><span>xxxxxx0001</span></div><div><span>New</span></div></div>`).join('')}
  </div>
  <p id="opened"></p>
</main></body></html>`;

/** An upload as a styled drop zone shows it: the input that takes the file is hidden. */
const UPLOAD_PAGE = `<!doctype html><html><body>
<h1>Import</h1>
<div id="zone"><p>Click to upload a file</p>
  <input type="file" accept=".csv,text/csv" style="display:none" onchange="document.getElementById('picked').textContent = 'Selected ' + this.files[0].name" />
</div>
<p id="picked"></p>
</body></html>`;

const signInCase = (tcKey: string): AutomationTestCase => ({
  tcKey,
  title: 'Valid access code opens the dashboard',
  type: 'Positive',
  priority: 'High',
  labels: [],
  featureId: 'F-01',
  userStoryId: 'US-01',
  requirementRefs: ['AC-1'],
  objective: '',
  precondition: '',
  steps: [
    {
      index: 1, keyword: 'Given', action: 'the user is on the sign-in page', expected: ['The sign-in form is displayed'], testData: '', data: [],
    },
    {
      index: 2, keyword: 'When', action: 'the user signs in with a valid access code', expected: ['The dashboard is displayed'], testData: '{{validCode}}', data: [{ token: '{{validCode}}', fixtureKey: 'validCode' }],
    },
  ],
});

const signInPlans = () => [
  {
    actions: [
      { stepIndex: 2, element: 'codeInput', op: 'fill', value: { binding: '{{validCode}}' } },
      { stepIndex: 2, element: 'submitButton', op: 'click' },
    ],
    stopReason: 'NEEDS_NEW_STATE',
    nextStep: 3,
  },
  { actions: [], stopReason: 'COMPLETE' },
];

describe('Agent 05 discovery — accessible names and candidate locators', () => {
  const options = { testIdAttribute: undefined, dynamicIdPatterns: [] };

  it('reads the role and unescaped name of the element a snapshot was taken from', () => {
    expect(parseAriaSnapshotHead('- menuitem "Logout"')).toEqual({ role: 'menuitem', name: 'Logout' });
    expect(parseAriaSnapshotHead('- alertdialog "Log out?":\n  - heading "Log out?" [level=2]')).toEqual({ role: 'alertdialog', name: 'Log out?' });
    expect(parseAriaSnapshotHead('- heading "Dashboard" [level=1]')).toEqual({ role: 'heading', name: 'Dashboard' });
    expect(parseAriaSnapshotHead('- menuitem "Pro\\"file"')).toEqual({ role: 'menuitem', name: 'Pro"file' });
    expect(parseAriaSnapshotHead('- menu:\n  - menuitem "Logout"')).toEqual({ role: 'menu' });
    expect(parseAriaSnapshotHead('- text: Just text')).toBeNull();
    expect(parseAriaSnapshotHead('')).toBeNull();
  });

  it('addresses a container by role alone before its name, and a named element by role and name', () => {
    expect(candidateLocators({ tag: 'div', role: 'alertdialog', name: 'Log out?' }, options))
      .toEqual([{ strategy: 'role', args: ['alertdialog'] }, { strategy: 'role', args: ['alertdialog', 'Log out?'] }]);
    expect(candidateLocators({ tag: 'select', role: 'combobox' }, options)).toEqual([{ strategy: 'role', args: ['combobox'] }]);
    expect(candidateLocators({ tag: 'div', role: 'menu' }, options)).toEqual([{ strategy: 'role', args: ['menu'] }]);
    expect(candidateLocators({ tag: 'div', role: 'menuitem', name: 'Logout', text: 'Logout' }, options))
      .toEqual([{ strategy: 'role', args: ['menuitem', 'Logout'] }, { strategy: 'text', args: ['Logout'] }]);
  });

  it('never builds a role locator for an element outside the accessibility tree', () => {
    expect(candidateLocators({ tag: 'button', role: 'button', name: 'Blogs', text: 'Blogs', id: 'blogs', ariaHidden: true }, options))
      .toEqual([{ strategy: 'text', args: ['Blogs'] }, { strategy: 'id', args: ['blogs'] }]);
  });

  it('names elements by what identifies them, and nameless containers by their role', () => {
    expect(elementBaseName({ tag: 'div', role: 'menuitem', name: 'Logout' })).toBe('logoutMenuItem');
    expect(elementBaseName({ tag: 'div', role: 'alertdialog', name: 'Log out?' })).toBe('logOutDialog');
    expect(elementBaseName({ tag: 'div', role: 'menu' })).toBe('menu');
    expect(elementBaseName({ tag: 'div', role: 'alertdialog' })).toBe('alertdialog');
    expect(elementBaseName({ tag: 'p', role: 'alert', testId: 'error' })).toBe('errorElement');
    expect(elementBaseName({ tag: 'input', inputType: 'password' })).toBe('input');
  });
});

describe('Agent 05 discovery — test data a page may show as text', () => {
  const tc = (data: AutomationTestCase['steps'][number]['data']): AutomationTestCase => ({ ...signInCase('TC-001'), steps: [{ ...signInCase('TC-001').steps[0], data }] });

  it('keeps bound fixture values that read as a line of text and leaves out addresses, secrets and long text', () => {
    const bindings = [
      { token: '{{recordName}}', fixtureKey: 'recordName' }, { token: '{{pageUrl}}', fixtureKey: 'pageUrl' }, { token: '{{note}}', fixtureKey: 'note' },
      { token: '{{apiToken}}', fixtureKey: 'apiToken' }, { token: '{{validPassword}}', envVar: 'SAMPLE_PASSWORD' }, { token: '{{count}}', fixtureKey: 'count' },
    ];
    const fixture = {
      recordName: '  QA  Record One ', pageUrl: 'https://app.example.test/items', note: 'x'.repeat(200), apiToken: 'tok-s3cret-value', count: 24, unbound: 'Never Bound',
    };
    expect(boundTexts([tc(bindings)], fixture, [{ value: 's3cret', placeholder: '{{apiToken}}' }])).toEqual(['QA Record One']);
  });
});

describe('Agent 05 live DOM discovery', () => {
  let server: http.Server;
  let baseURL: string;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-discovery-'));

  const profile = (): ResolvedAutProfile => ({
    projectId: 'sample',
    slug: 'sample',
    displayName: 'Sample',
    baseUrlEnv: 'SAMPLE_BASE_URL',
    baseURL,
    testIdAttribute: 'data-qa',
    browsers: ['chromium'],
    discovery: { entryPaths: ['/'], maxDepth: 2, executeTestSteps: true },
    auth: { strategy: 'none' },
    secretsEnvVars: [],
    couplingGuardTokens: [],
  });

  const discover = (featureId: string, testCases: AutomationTestCase[], plans: unknown[]) => {
    const chat: ChatFn = jest.fn(async () => JSON.stringify(plans.shift()));
    return discoverFeature({
      featureId, testCases, profile: profile(), pageMapFile: path.join(tmp, `${featureId}.json`), fixtureValues: { validCode: 'ABC123' }, plannerSystemPrompt: 'planner', chat, logger: console,
    });
  };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (req.url?.startsWith('/dashboard')) res.end(DASHBOARD_PAGE);
      else if (req.url?.startsWith('/menu')) res.end(MENU_PAGE);
      else if (req.url?.startsWith('/busy')) res.end(BUSY_PAGE);
      else if (req.url?.startsWith('/records')) res.end(RECORDS_PAGE);
      else if (req.url?.startsWith('/upload')) res.end(UPLOAD_PAGE);
      else if (req.url?.startsWith('/profile')) res.end(PROFILE_PAGE);
      else if (req.url?.startsWith('/late-auth')) res.end(LATE_AUTH_PAGE);
      else if (req.url?.startsWith('/account-auth')) res.end(ACCOUNT_AUTH_PAGE);
      else if (req.url?.startsWith('/account')) res.end(ACCOUNT_PAGE);
      else if (req.url?.startsWith('/auth')) res.end(AUTH_PAGE);
      else res.end(START_PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('keeps only unique, stable locators in preference order', async () => {
    const session = await DiscoverySession.open({ baseURL, testIdAttribute: 'data-qa', dynamicIdPatterns: [] });
    try {
      await session.goto('/');
      const state = await session.captureState([], '/', true);
      const byName = Object.fromEntries(state.elements.map((e) => [e.name, e]));
      expect(state.name).toBe('start');
      expect(byName.codeInput).toMatchObject({ strategy: 'testId', args: ['code'] });
      expect(byName.submitButton).toMatchObject({ strategy: 'testId', args: ['submit'] });
      expect(byName.errorElement).toMatchObject({ strategy: 'testId', args: ['error'] });
      expect(byName.helpButton).toMatchObject({ strategy: 'role', args: ['button', 'Help'] });
      expect(state.elements.some((e) => e.args.includes('dup'))).toBe(false);
      expect(state.elements.some((e) => e.args.includes('ember12345'))).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('captures an open menu and an open dialog as their own states, with their own elements', async () => {
    const session = await DiscoverySession.open({ baseURL, dynamicIdPatterns: [] });
    const map = emptyPageMap('F-05');
    try {
      await session.goto('/menu.html');
      const dashboard = mergeState(map, await session.captureState(map.states, '/menu.html'));
      const onDashboard = Object.fromEntries(dashboard.elements.map((e) => [e.name, e]));
      expect([dashboard.name, dashboard.overlay]).toEqual(['menu', undefined]);
      expect(onDashboard.bButton).toMatchObject({ strategy: 'role', args: ['button', 'B'] });
      expect(onDashboard.blogsButton).toMatchObject({ strategy: 'role', args: ['button', 'Blogs'] });
      expect(onDashboard.menu).toBeUndefined();

      await session.perform(onDashboard.bButton, 'click');
      const menuOpen = mergeState(map, await session.captureState(map.states));
      const withMenu = Object.fromEntries(menuOpen.elements.map((e) => [e.name, e]));
      expect([menuOpen.name, menuOpen.overlay]).toEqual(['menuMenu', { role: 'menu' }]);
      expect(withMenu.menu).toMatchObject({ strategy: 'role', args: ['menu'], role: 'menu' });
      expect(withMenu.logoutMenuItem).toMatchObject({ strategy: 'role', args: ['menuitem', 'Logout'], accessibleName: 'Logout' });
      expect(withMenu.profileMenuItem).toMatchObject({ strategy: 'role', args: ['menuitem', 'Profile'] });
      // The page behind the modal menu is aria-hidden and inert: it belongs to the state underneath, not to this one.
      expect(withMenu.blogsButton).toBeUndefined();
      expect(withMenu.bButton).toBeUndefined();

      await session.perform(withMenu.logoutMenuItem, 'click');
      const dialogOpen = mergeState(map, await session.captureState(map.states));
      const withDialog = Object.fromEntries(dialogOpen.elements.map((e) => [e.name, e]));
      expect([dialogOpen.name, dialogOpen.overlay]).toEqual(['menuLogOutDialog', { role: 'alertdialog', name: 'Log out?' }]);
      expect(withDialog.logOutDialog).toMatchObject({ strategy: 'role', args: ['alertdialog'], accessibleName: 'Log out?' });
      expect(withDialog.logOutHeading).toMatchObject({ strategy: 'role', args: ['heading', 'Log out?'] });
      expect(withDialog.cancelButton).toMatchObject({ strategy: 'role', args: ['button', 'Cancel'] });
      expect(withDialog.logOutButton).toMatchObject({ strategy: 'role', args: ['button', 'Log out'] });

      // Three states at one address, and the entry state keeps its identity and its elements.
      expect(map.states.map((s) => [s.name, s.urlPath, s.entryPath])).toEqual([
        ['menu', '/menu.html', '/menu.html'], ['menuMenu', '/menu.html', undefined], ['menuLogOutDialog', '/menu.html', undefined],
      ]);
      expect(map.states[0].elements.map((e) => e.name)).toContain('blogsButton');
    } finally {
      await session.close();
    }
  });

  it("captures an overlay's plain text, never the signed-in account's identifier as a literal", async () => {
    process.env.SAMPLE_EMAIL = 'qa@example.test';
    const session = await DiscoverySession.open({ baseURL, dynamicIdPatterns: [] });
    const map = emptyPageMap('F-10');
    try {
      session.setAccountIdentifier({ envName: 'SAMPLE_EMAIL', value: 'qa@example.test' });
      await session.goto('/profile.html');
      const page = mergeState(map, await session.captureState(map.states, '/profile.html'));
      await session.perform(page.elements.find((e) => e.name === 'openProfileButton')!, 'click');
      const dialog = mergeState(map, await session.captureState(map.states));
      const byName = Object.fromEntries(dialog.elements.map((e) => [e.name, e]));
      expect(dialog.overlay).toEqual({ role: 'dialog', name: 'My Profile' });
      expect(byName.viewAndEditYourAccountText).toMatchObject({ strategy: 'text', args: ['View and edit your account information.'], tag: 'p', description: 'static text' });
      // The heading already addresses its own text, and the account's email is reached through its variable only.
      expect(dialog.elements.filter((e) => e.args.includes('My Profile')).map((e) => e.strategy)).toEqual(['role']);
      expect(byName.accountIdentifierText).toMatchObject({ strategy: 'env', args: ['SAMPLE_EMAIL'] });
      expect(JSON.stringify(dialog)).not.toContain('qa@example.test');
    } finally {
      await session.close();
    }
  });

  it('keeps a toast the action raised even when it is gone before the page is quiet', async () => {
    const session = await DiscoverySession.open({ baseURL, dynamicIdPatterns: [] });
    const map = emptyPageMap('F-11');
    try {
      await session.goto('/profile.html');
      mergeState(map, await session.captureState(map.states, '/profile.html'));
      await session.perform({ name: 'openProfileButton', strategy: 'role', args: ['button', 'Open profile'], tag: 'button' }, 'click');
      await session.perform({ name: 'saveChangesButton', strategy: 'role', args: ['button', 'Save Changes'], tag: 'button' }, 'click');
      const after = mergeState(map, await session.captureState(map.states));
      const byName = Object.fromEntries(after.elements.map((e) => [e.name, e]));
      // The toast is no longer on the page, yet its title and message are verified members of the state it led to.
      expect(await session.page.getByText('Profile updated successfully').count()).toBe(0);
      expect(after.overlay).toBeUndefined();
      expect(byName.profileUpdatedSuccessfullyText).toMatchObject({
        strategy: 'text', args: ['Profile updated successfully'], description: expect.stringContaining('status message'),
      });
      expect(byName.successText).toMatchObject({ strategy: 'text', args: ['Success'] });
      // The visually hidden screen-reader copy is not text a user sees.
      expect(after.elements.some((e) => e.args.some((arg) => arg.startsWith('Notification')))).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('reaches deeper states by executing planned steps and records the verified actions as a trace', async () => {
    const result = await discover('F-01', [signInCase('TC-001')], signInPlans());

    expect(result.issues.size).toBe(0);
    expect(result.pageMap.states.map((s) => [s.name, s.urlPath, s.entryPath])).toEqual([['start', '/', '/'], ['dashboard', '/dashboard.html', undefined]]);
    expect(result.pageMap.states[1].elements.map((e) => e.name)).toContain('welcomeHeading');
    expect(result.pageMap.version).toBe(3);
    expect(result.pageMap.traces).toEqual([{
      tcKey: 'TC-001',
      runs: [{
        state: 'start',
        reachedState: 'dashboard',
        actions: [
          { stepIndex: 2, state: 'start', element: 'codeInput', op: 'fill', value: { binding: '{{validCode}}' } },
          { stepIndex: 2, state: 'start', element: 'submitButton', op: 'click' },
        ],
      }],
      stateAfterStep: { 1: 'start', 2: 'dashboard' },
    }]);
    expect(result.pageMap.flows).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(tmp, 'F-01.json'), 'utf-8')).states).toHaveLength(2);
  });

  it('turns an action sequence two test cases performed identically into one verified flow', async () => {
    const result = await discover('F-03', [signInCase('TC-001'), signInCase('TC-002')], [...signInPlans(), ...signInPlans()]);

    expect(result.issues.size).toBe(0);
    expect(result.pageMap.flows).toEqual([expect.objectContaining({
      name: 'startClickSubmitButtonFlow',
      state: 'start',
      usedBy: ['TC-001', 'TC-002'],
      actions: [{ element: 'codeInput', op: 'fill', param: 'codeInput' }, { element: 'submitButton', op: 'click' }],
    })]);
  });

  it('records the sign-in it performed so the page object can reach the states behind it', async () => {
    process.env.SAMPLE_EMAIL = 'qa@example.test';
    process.env.SAMPLE_PASSWORD = 's3cret';
    const result = await discoverFeature({
      featureId: 'F-04',
      testCases: [],
      profile: {
        ...profile(),
        testIdAttribute: undefined,
        discovery: { entryPaths: ['/auth.html'], maxDepth: 1, executeTestSteps: false },
        auth: { strategy: 'form', credentialEnvVars: { validEmail: 'SAMPLE_EMAIL', validPassword: 'SAMPLE_PASSWORD' } },
      },
      pageMapFile: path.join(tmp, 'F-04.json'),
      fixtureValues: {},
      plannerSystemPrompt: 'planner',
      chat: jest.fn(),
      logger: console,
      authenticate: true,
    });

    expect(result.pageMap.states.map((s) => [s.name, s.authPhase])).toEqual([['auth', 'signedOut'], ['dashboard', 'signedIn']]);
    expect(result.pageMap.auth).toMatchObject({
      loginState: 'auth', signedInState: 'dashboard', identifier: 'emailInput', password: 'passwordInput', submit: 'signInButton', identifierEnv: 'SAMPLE_EMAIL', passwordEnv: 'SAMPLE_PASSWORD',
    });
    // The auth probe ran once the sign-in was recorded: this sample form accepts any values, so no failed sign-in
    // can be recorded, and the values the probe typed never reach the map
    expect(result.pageMap.auth?.probe).toBeUndefined();
    expect(JSON.stringify(result.pageMap)).not.toContain('aria_probe_');
    expect(JSON.stringify(result.pageMap)).not.toContain('s3cret');
  });

  it('waits for a sign-in form that mounts after the entry capture instead of judging the partial page', async () => {
    process.env.SAMPLE_EMAIL = 'qa@example.test';
    process.env.SAMPLE_PASSWORD = 's3cret';
    const warn = jest.fn();
    const result = await discoverFeature({
      featureId: 'F-05',
      testCases: [],
      profile: {
        ...profile(),
        testIdAttribute: undefined,
        discovery: { entryPaths: ['/late-auth.html'], maxDepth: 1, executeTestSteps: false },
        auth: { strategy: 'form', credentialEnvVars: { validEmail: 'SAMPLE_EMAIL', validPassword: 'SAMPLE_PASSWORD' } },
      },
      pageMapFile: path.join(tmp, 'F-05.json'),
      fixtureValues: {},
      plannerSystemPrompt: 'planner',
      chat: jest.fn(),
      logger: { ...console, warn },
      authenticate: true,
    });

    // The sample form accepts any values, which the auth probe reports; nothing else may warn
    expect(warn.mock.calls.filter(([message]) => !/Auth probe/.test(String(message)))).toEqual([]);
    expect(result.pageMap.states.map((s) => s.name)).toEqual(['lateAuth', 'dashboard']);
    expect(result.pageMap.auth).toMatchObject({ loginState: 'lateAuth', signedInState: 'dashboard', identifier: 'emailInput', password: 'passwordInput', submit: 'signInButton' });
    const login = result.pageMap.states.find((s) => s.name === 'lateAuth');
    expect(login?.elements.map((e) => e.name)).toEqual(expect.arrayContaining(['helpButton', 'emailInput', 'passwordInput', 'signInButton']));
  });

  it('establishes a precondition as step 0 and records the actions and the state it led to', async () => {
    const menuCase: AutomationTestCase = {
      ...signInCase('TC-006'),
      precondition: 'the user menu is open',
      steps: [{
        index: 1, keyword: 'When', action: 'the user clicks Logout in the user menu', expected: ['The "Log out?" dialog is displayed'], testData: '', data: [],
      }],
    };
    const plans = [
      { actions: [{ stepIndex: 0, element: 'bButton', op: 'click' }], stopReason: 'NEEDS_NEW_STATE', nextStep: 1 },
      { actions: [{ stepIndex: 1, element: 'logoutMenuItem', op: 'click' }], stopReason: 'COMPLETE' },
    ];
    const chat: ChatFn = jest.fn(async (messages) => {
      // The planner is handed the precondition as step 0.
      const request = JSON.parse(String(messages[messages.length - 1].content));
      expect(request.testCase.steps[0]).toMatchObject({ index: 0, action: 'Precondition: the user menu is open', expected: [] });
      return JSON.stringify(plans.shift());
    });
    const result = await discoverFeature({
      featureId: 'F-07',
      testCases: [menuCase],
      profile: { ...profile(), testIdAttribute: undefined, discovery: { entryPaths: ['/menu.html'], maxDepth: 1, executeTestSteps: true } },
      pageMapFile: path.join(tmp, 'F-07.json'),
      fixtureValues: {},
      plannerSystemPrompt: 'planner',
      chat,
      logger: console,
    });

    expect(result.issues.size).toBe(0);
    expect(result.pageMap.traces).toEqual([{
      tcKey: 'TC-006',
      runs: [
        { state: 'menu', reachedState: 'menuMenu', actions: [{ stepIndex: 0, state: 'menu', element: 'bButton', op: 'click' }] },
        { state: 'menuMenu', reachedState: 'menuLogOutDialog', actions: [{ stepIndex: 1, state: 'menuMenu', element: 'logoutMenuItem', op: 'click' }] },
      ],
      stateAfterStep: { 0: 'menuMenu', 1: 'menuLogOutDialog' },
    }]);
    expect(result.pageMap.flows).toEqual([]);
  });

  it('performs a goto step by requesting the known state\'s address and records its target', async () => {
    const gotoCase: AutomationTestCase = {
      ...signInCase('TC-011'),
      precondition: '',
      steps: [{
        index: 1, keyword: 'When', action: 'the user navigates to the dashboard address', expected: ['The Welcome heading is displayed'], testData: '', data: [],
      }],
    };
    const plans = [{ actions: [{ stepIndex: 1, op: 'goto', state: 'dashboard' }], stopReason: 'COMPLETE' }];
    const chat: ChatFn = jest.fn(async () => JSON.stringify(plans.shift()));
    const result = await discoverFeature({
      featureId: 'F-09',
      testCases: [gotoCase],
      profile: { ...profile(), discovery: { entryPaths: ['/', '/dashboard.html'], maxDepth: 1, executeTestSteps: true } },
      pageMapFile: path.join(tmp, 'F-09.json'),
      fixtureValues: {},
      plannerSystemPrompt: 'planner',
      chat,
      logger: console,
    });

    expect(result.issues.size).toBe(0);
    expect(result.pageMap.traces).toEqual([{
      tcKey: 'TC-011',
      runs: [{ state: 'start', reachedState: 'dashboard', actions: [{ stepIndex: 1, state: 'start', op: 'goto', target: 'dashboard' }] }],
      stateAfterStep: { 1: 'dashboard' },
    }]);
  });

  it('opens an address the test data names once signed in, so a step that navigates to it has a state to request', async () => {
    process.env.SAMPLE_EMAIL = 'qa@example.test';
    process.env.SAMPLE_PASSWORD = 's3cret';
    const addressCase: AutomationTestCase = {
      ...signInCase('TC-012'),
      precondition: 'the user has an authenticated session',
      steps: [{
        index: 1, keyword: 'Given', action: 'the user navigates to {{profilePageUrl}}', expected: ['The Open profile button is displayed'], testData: '', data: [{ token: '{{profilePageUrl}}', fixtureKey: 'profilePageUrl' }],
      }],
    };
    const plans = [{ actions: [{ stepIndex: 1, op: 'goto', state: 'profile' }], stopReason: 'COMPLETE' }];
    const requests: any[] = [];
    const chat: ChatFn = jest.fn(async (messages) => {
      requests.push(JSON.parse(String(messages[messages.length - 1].content)));
      return JSON.stringify(plans.shift());
    });
    const result = await discoverFeature({
      featureId: 'F-10',
      testCases: [addressCase],
      profile: {
        ...profile(),
        testIdAttribute: undefined,
        discovery: { entryPaths: ['/auth.html'], maxDepth: 1, executeTestSteps: true },
        auth: { strategy: 'form', credentialEnvVars: { validEmail: 'SAMPLE_EMAIL', validPassword: 'SAMPLE_PASSWORD' } },
      },
      pageMapFile: path.join(tmp, 'F-10.json'),
      // An address on another origin is not the application under test and is never opened.
      fixtureValues: { profilePageUrl: `${baseURL}/profile.html`, elsewhereUrl: 'https://elsewhere.example.test/x' },
      plannerSystemPrompt: 'planner',
      chat,
      logger: console,
      authenticate: true,
    });

    expect(result.issues.size).toBe(0);
    expect(result.pageMap.states.map((s) => s.name)).toEqual(['auth', 'dashboard', 'profile']);
    // The page is addressed directly, not through an entry path: the page object renders it as a visit method.
    expect(result.pageMap.states.find((s) => s.name === 'profile')).toMatchObject({ urlPath: '/profile.html', entryPath: undefined });
    expect(requests[0].addresses).toEqual([{ binding: '{{profilePageUrl}}', urlPath: '/profile.html', state: 'profile' }]);
    expect(result.pageMap.traces).toEqual([{
      tcKey: 'TC-012',
      runs: [{ state: 'dashboard', reachedState: 'profile', actions: [{ stepIndex: 1, state: 'dashboard', op: 'goto', target: 'profile' }] }],
      stateAfterStep: { 0: 'dashboard', 1: 'profile' },
    }]);
  });

  it('keeps every control of an open dialog however many the page behind it holds, and addresses an unnamed field by its label', async () => {
    const session = await DiscoverySession.open({ baseURL, dynamicIdPatterns: [] });
    try {
      await session.goto('/busy.html');
      await session.page.getByRole('button', { name: 'Add item', exact: true }).click();
      const state = await session.captureState([]);

      expect(state.overlay).toEqual({ role: 'dialog', name: 'Add item' });
      // The dialog comes after 171 page buttons, more than one state keeps; none of its controls is lost to them.
      expect(state.elements.map((e) => e.name)).toEqual(expect.arrayContaining(['addItemDialog', 'cancelButton', 'saveItemButton', 'stateSelect', 'citySelect']));
      // Two dropdown triggers with no accessible name: neither is unique by role, each is by the label before it.
      expect(state.elements.find((e) => e.name === 'stateSelect')).toMatchObject({ strategy: 'css', args: ['label:text-is("State") + button'], role: 'combobox' });
      expect(state.elements.find((e) => e.name === 'citySelect')).toMatchObject({ strategy: 'css', args: ['label:text-is("City") + button'] });
      expect(state.elements.some((e) => /^rowd+Button$/.test(e.name))).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('captures the copy of a page with no overlay open, and leaves the content of its records out', async () => {
    const session = await DiscoverySession.open({ baseURL, dynamicIdPatterns: [] });
    try {
      await session.goto('/records.html');
      const state = await session.captureState([]);
      const byArg = (text: string) => state.elements.find((e) => e.args.includes(text));

      expect(state.overlay).toBeUndefined();
      expect(byArg('31 items')).toMatchObject({ strategy: 'text', tag: 'span', description: 'static text' });
      expect(byArg('Showing 1–5 of 31 items')).toMatchObject({ strategy: 'text' });
      // Text that shares its line with a count has no element of its own: it is the element that contains it.
      expect(byArg('Manage your items.')).toMatchObject({
        name: 'manageYourItemsText', strategy: 'textContains', tag: 'p', description: expect.stringContaining('never toHaveText'),
      });
      // A native table header is a column header, addressed by its role.
      expect(state.elements.find((e) => e.name === 'nameColumnHeader')).toMatchObject({ strategy: 'role', args: ['columnheader', 'Name'] });
      // Rows and same-shaped cards are records: none of their content is in the state.
      const text = JSON.stringify(state.elements);
      ['Row Only Text', 'Another Row', 'Alpha One', 'Omega Five', 'xxxxxx0001'].forEach((data) => expect(text).not.toContain(data));
    } finally {
      await session.close();
    }
  });

  it('addresses the one record the test data names by its text, so a card with no role can be opened', async () => {
    const session = await DiscoverySession.open({ baseURL, dynamicIdPatterns: [] });
    try {
      // "New" is shown by every card and "Items" is already the heading: neither becomes a second element.
      session.setBoundTexts(['Gamma Three', 'New', 'Items', 'Not On The Page']);
      await session.goto('/records.html');
      const state = await session.captureState([]);
      const record = state.elements.find((e) => e.args.includes('Gamma Three'));

      expect(record).toMatchObject({
        name: 'gammaThreeText', strategy: 'text', args: ['Gamma Three'], tag: 'b', description: expect.stringContaining('bound in the test data'),
      });
      expect(state.elements.filter((e) => e.args.includes('New') || e.args.includes('Not On The Page'))).toEqual([]);
      expect(state.elements.filter((e) => e.args.includes('Items')).map((e) => e.strategy)).toEqual(['role']);
      expect(JSON.stringify(state.elements)).not.toContain('Alpha One');

      await session.perform(record!, 'click');
      const opened = await session.captureState([]);
      expect(opened.elements.some((e) => e.args.includes('Opened Gamma Three'))).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('gives a hidden file input its file, and reports a file that does not exist as missing data', async () => {
    const file = path.join(tmp, 'items.csv');
    fs.writeFileSync(file, 'name,phone\nQA One,5550001\n');
    const uploadCase = (tcKey: string): AutomationTestCase => ({
      ...signInCase(tcKey),
      steps: [{
        index: 1, keyword: 'When', action: 'the user uploads {{itemsFile}}', expected: ['The file name is displayed'], testData: '', data: [{ token: '{{itemsFile}}', fixtureKey: 'itemsFile' }],
      }],
    });
    const run = (tcKey: string, featureId: string, itemsFile: string) => discoverFeature({
      featureId,
      testCases: [uploadCase(tcKey)],
      profile: { ...profile(), discovery: { entryPaths: ['/upload.html'], maxDepth: 1, executeTestSteps: true } },
      pageMapFile: path.join(tmp, `${featureId}.json`),
      fixtureValues: { itemsFile },
      plannerSystemPrompt: 'planner',
      chat: jest.fn(async () => JSON.stringify({ actions: [{ stepIndex: 1, element: 'fileInput', op: 'setInputFiles', value: { binding: '{{itemsFile}}' } }], stopReason: 'COMPLETE' })),
      logger: console,
    });

    const result = await run('TC-013', 'F-12', file);
    const upload = result.pageMap.states.find((s) => s.name === 'upload');
    expect(result.issues.size).toBe(0);
    expect(upload?.elements.find((e) => e.name === 'fileInput')).toMatchObject({
      strategy: 'css', args: ['input[type="file"]'], inputType: 'file', description: expect.stringContaining('setInputFiles'),
    });
    expect(result.pageMap.traces?.[0].runs[0].actions).toEqual([{
      stepIndex: 1, state: 'upload', element: 'fileInput', op: 'setInputFiles', value: { binding: '{{itemsFile}}' },
    }]);
    // The application received the file: the page now shows its name.
    expect(upload?.elements.some((e) => e.args.includes('Selected items.csv'))).toBe(true);

    const missing = await run('TC-014', 'F-13', path.join(tmp, 'absent.csv'));
    expect(missing.issues.get('TC-014')).toEqual([expect.objectContaining({ kind: 'DATA', detail: expect.stringContaining('does not exist') })]);
  });

  it('addresses the signed-in account identifier through its environment variable, never its value', async () => {
    process.env.SAMPLE_EMAIL = 'qa@example.test';
    process.env.SAMPLE_PASSWORD = 's3cret';
    const result = await discoverFeature({
      featureId: 'F-08',
      testCases: [],
      profile: {
        ...profile(),
        testIdAttribute: undefined,
        discovery: { entryPaths: ['/account-auth.html'], maxDepth: 1, executeTestSteps: false },
        auth: { strategy: 'form', credentialEnvVars: { validEmail: 'SAMPLE_EMAIL', validPassword: 'SAMPLE_PASSWORD' } },
      },
      pageMapFile: path.join(tmp, 'F-08.json'),
      fixtureValues: {},
      plannerSystemPrompt: 'planner',
      chat: jest.fn(),
      logger: console,
      authenticate: true,
    });

    const account = result.pageMap.states.find((s) => s.name === 'account');
    expect(account?.elements.find((e) => e.name === 'accountIdentifierText')).toMatchObject({
      strategy: 'env', args: ['SAMPLE_EMAIL'], tag: 'span', description: expect.stringContaining('read from SAMPLE_EMAIL at runtime'),
    });
    // The login state shows no identifier, and no page-map text carries the account's email.
    expect(result.pageMap.states.find((s) => s.name === 'accountAuth')?.elements.some((e) => e.strategy === 'env')).toBe(false);
    expect(JSON.stringify(result.pageMap)).not.toContain('qa@example.test');
  });

  it('executes only the named test cases on a scoped run, keeping the traces and flows of the others', async () => {
    const pageMapFile = path.join(tmp, 'F-20.json');
    const run = (testCases: AutomationTestCase[], crawlKeys: string[] | undefined, plans: unknown[], aut = profile()) => {
      const chat = jest.fn(async () => JSON.stringify(plans.shift()));
      return discoverFeature({
        featureId: 'F-20', testCases, profile: aut, pageMapFile, fixtureValues: { validCode: 'ABC123' }, plannerSystemPrompt: 'planner', chat, logger: console, crawlKeys,
      }).then((result) => ({ result, chat }));
    };
    const full = await run([signInCase('TC-001'), signInCase('TC-002'), signInCase('TC-009')], undefined, [...signInPlans(), ...signInPlans(), ...signInPlans()]);
    const stored = full.result.pageMap.traces || [];
    expect(stored.map((trace) => trace.tcKey)).toEqual(['TC-001', 'TC-002', 'TC-009']);

    // TC-009 is no longer approved, TC-003 is new: only TC-003 is executed
    const approved = [signInCase('TC-001'), signInCase('TC-002'), signInCase('TC-003')];
    const scoped = await run(approved, ['TC-003'], signInPlans());
    expect(scoped.chat).toHaveBeenCalledTimes(2);
    expect(scoped.result.issues.size).toBe(0);
    expect(scoped.result.pageMap.traces?.map((trace) => trace.tcKey)).toEqual(['TC-001', 'TC-002', 'TC-003']);
    expect(scoped.result.pageMap.traces?.slice(0, 2)).toEqual(stored.slice(0, 2));
    expect(scoped.result.pageMap.flows).toEqual([expect.objectContaining({ name: 'startClickSubmitButtonFlow', usedBy: ['TC-001', 'TC-002', 'TC-003'] })]);
    expect(JSON.parse(fs.readFileSync(pageMapFile, 'utf-8')).traces.map((trace: any) => trace.tcKey)).toEqual(['TC-001', 'TC-002', 'TC-003']);

    // Nothing to execute: the stored map is the discovery, so the application is not even opened
    const offline = await run(approved, [], [], { ...profile(), baseURL: 'http://127.0.0.1:9' });
    expect(offline.chat).not.toHaveBeenCalled();
    expect(offline.result.issues.size).toBe(0);
    expect(offline.result.pageMap.traces).toEqual(scoped.result.pageMap.traces);
    expect(offline.result.pageMap.flows).toEqual(scoped.result.pageMap.flows);
  });

  it('drops the stored trace of a named test case whose steps can no longer be executed, and reports only that one', async () => {
    const pageMapFile = path.join(tmp, 'F-21.json');
    const run = (crawlKeys: string[] | undefined, plans: unknown[]) => discoverFeature({
      featureId: 'F-21', testCases: [signInCase('TC-001'), signInCase('TC-002')], profile: profile(), pageMapFile, fixtureValues: { validCode: 'ABC123' }, plannerSystemPrompt: 'planner', chat: jest.fn(async () => JSON.stringify(plans.shift())), logger: console, crawlKeys,
    });
    await run(undefined, [...signInPlans(), ...signInPlans()]);
    const result = await run(['TC-002'], [{ actions: [], stopReason: 'NOT_ACHIEVABLE', nextStep: 2, detail: 'no access code field' }]);
    expect([...result.issues.keys()]).toEqual(['TC-002']);
    expect(result.pageMap.traces?.map((trace) => trace.tcKey)).toEqual(['TC-001']);
  });

  it('reports unreachable applications as NEEDS_CONTEXT instead of guessing', async () => {
    const tc = { tcKey: 'TC-009', steps: [] } as unknown as AutomationTestCase;
    const result = await discoverFeature({
      featureId: 'F-02',
      testCases: [tc],
      profile: {
        projectId: 'sample', slug: 'sample', displayName: 'Sample', baseUrlEnv: 'SAMPLE_BASE_URL', baseURL: null, browsers: ['chromium'], discovery: { entryPaths: ['/'], maxDepth: 1, executeTestSteps: false }, auth: { strategy: 'none' }, secretsEnvVars: [], couplingGuardTokens: [],
      },
      pageMapFile: path.join(tmp, 'F-02.json'),
      fixtureValues: {},
      plannerSystemPrompt: 'planner',
      chat: jest.fn(),
      logger: console,
    });
    expect(result.issues.get('TC-009')).toEqual([{ kind: 'AUT_UNREACHABLE', detail: 'Environment variable SAMPLE_BASE_URL is not set.' }]);
  });
});
