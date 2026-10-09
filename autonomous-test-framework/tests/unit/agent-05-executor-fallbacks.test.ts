/**
 * @fileoverview The discovery executor's fallback chain against a local page: a visually hidden checkbox is toggled
 * through the keyboard, then through its label, then by force — and the way that worked is recorded. New operations
 * (clear, focus, pressKey, setViewport, openNewTab, closeTab) and the focus record after a Tab press.
 */

import * as http from 'http';
import { AddressInfo } from 'net';
import { DiscoverySession, parseViewport } from '../../agents/05-playwright-script-generator/discovery/domDiscovery';
import { discoverFeature } from '../../agents/05-playwright-script-generator/discovery/discoverFeature';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { ResolvedAutProfile } from '../../core/aut/AutProfile';
import { READINESS_RULE } from '../../core/readiness/readinessConstants';
import { CAPABILITY } from '../../core/capabilities/capabilities';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.setTimeout(180000);

/**
 * Three checkboxes the way component libraries render them: one visually hidden (sr-only) but focusable, with a
 * label the user clicks; one whose keyboard toggle is blocked but whose label works; one that only force reaches.
 */
const TOGGLES_PAGE = `<!doctype html><html><body>
<style>.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}
.cover{position:absolute;left:0;top:0;width:400px;height:200px;background:#fff;opacity:0.9}</style>
<h1>Settings</h1>
<div style="position:relative">
  <input id="keyboard" type="checkbox" class="sr-only" />
  <label for="keyboard">Remember me</label>
</div>
<div style="position:relative">
  <input id="label" type="checkbox" class="sr-only" onkeydown="event.preventDefault()" />
  <label for="label">Keep me posted</label>
</div>
<div style="position:relative">
  <input id="force" type="checkbox" class="sr-only" onkeydown="event.preventDefault()" />
  <label for="force" style="display:none">Hidden label</label>
</div>
<input id="name" type="text" placeholder="Your name" value="Old" />
<button id="first">First</button><button id="second">Second</button>
<a id="opener" href="/second.html" target="_blank">Open second</a>
<p id="size"></p>
<script>window.addEventListener('resize', () => { document.getElementById('size').textContent = 'Width ' + window.innerWidth; });</script>
</body></html>`;

const SECOND_PAGE = '<!doctype html><html><body><h1>Second</h1></body></html>';

describe('Agent 05 executor — fallback chain and new operations', () => {
  let server: http.Server;
  let baseURL: string;
  let session: DiscoverySession;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.url?.startsWith('/second') ? SECOND_PAGE : TOGGLES_PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    session = await DiscoverySession.open({ baseURL, dynamicIdPatterns: [], authStrategy: 'none' });
  });

  afterAll(async () => {
    await session.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const checkbox = (id: string, label: string) => ({
    name: `${id}Checkbox`, strategy: 'label' as const, args: [label], tag: 'input', role: 'checkbox', inputType: 'checkbox', accessibleName: label,
  });

  it('toggles a hidden checkbox through the keyboard and says so', async () => {
    await session.goto('/');
    const result = await session.perform(checkbox('keyboard', 'Remember me'), 'check');
    expect(result).toEqual({ via: 'keyboard' });
    expect(await session.page.locator('#keyboard').isChecked()).toBe(true);
  });

  it('clicks the visible label when the keyboard does not toggle, and offers the label as a surrogate', async () => {
    await session.goto('/');
    const result = await session.perform(checkbox('label', 'Keep me posted'), 'check');
    expect(result.via).toBe('label');
    expect(result.surrogate).toMatchObject({ name: 'labelCheckboxText', strategy: 'text', args: ['Keep me posted'], tag: 'label' });
    expect(await session.page.locator('#label').isChecked()).toBe(true);
  });

  it('forces the control as the last resort, for discovery only', async () => {
    await session.goto('/');
    const element = { name: 'forceCheckbox', strategy: 'id' as const, args: ['force'], tag: 'input', role: 'checkbox', inputType: 'checkbox' };
    const result = await session.perform(element, 'check');
    expect(result).toEqual({ via: 'force' });
    expect(await session.page.locator('#force').isChecked()).toBe(true);
  });

  it('performs clear and focus on an element, and a plain action reports via direct', async () => {
    await session.goto('/');
    const name = { name: 'nameInput', strategy: 'placeholder' as const, args: ['Your name'], tag: 'input', inputType: 'text' };
    expect(await session.perform(name, 'clear')).toEqual({ via: 'direct' });
    expect(await session.page.locator('#name').inputValue()).toBe('');
    expect(await session.perform(name, 'focus')).toEqual({ via: 'direct' });
    expect(await session.page.evaluate(() => (globalThis as any).document.activeElement?.id)).toBe('name');
  });

  it('records the verified element focus landed on after a Tab press', async () => {
    await session.goto('/');
    const elements = [
      { name: 'firstButton', strategy: 'role' as const, args: ['button', 'First'], tag: 'button', role: 'button' },
      { name: 'secondButton', strategy: 'role' as const, args: ['button', 'Second'], tag: 'button', role: 'button' },
    ];
    await session.perform(elements[0], 'focus');
    expect(await session.performPage('pressKey', 'Tab', elements)).toEqual({ focused: 'secondButton' });
    expect(await session.performPage('pressKey', 'Shift+Tab', elements)).toEqual({ focused: 'firstButton' });
    expect(await session.performPage('pressKey', 'Escape', elements)).toEqual({});
  });

  it('sets the viewport from a "<width>x<height>" literal and rejects anything else', async () => {
    await session.goto('/');
    expect(parseViewport('767x800')).toEqual({ width: 767, height: 800 });
    expect(() => parseViewport('wide')).toThrow('<width>x<height>');
    await session.performPage('setViewport', '640x480');
    expect(session.page.viewportSize()).toEqual({ width: 640, height: 480 });
  });

  it('opens a new tab, works in it, and returns to the first tab on close', async () => {
    await session.goto('/');
    const first = session.page;
    await session.performPage('openNewTab');
    expect(session.page).not.toBe(first);
    await session.goto('/second.html');
    expect(session.currentPath()).toBe('/second.html');
    await session.performPage('closeTab');
    expect(session.page).toBe(first);
    expect(session.currentPath()).toBe('/');
    await expect(session.performPage('closeTab')).rejects.toThrow('openNewTab');
  });
});

describe('Agent 05 discovery — a forced action parks the test case', () => {
  let server: http.Server;
  let baseURL: string;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-fallback-'));

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(TOGGLES_PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const profile = (): ResolvedAutProfile => ({
    projectId: 'sample', slug: 'sample', displayName: 'Sample', baseUrlEnv: 'SAMPLE_BASE_URL', baseURL, browsers: ['chromium'],
    discovery: { entryPaths: ['/'], maxDepth: 2, executeTestSteps: true }, auth: { strategy: 'none' }, secretsEnvVars: [], couplingGuardTokens: [],
  });

  const toggleCase = (tcKey: string, action: string, element: string): AutomationTestCase => ({
    tcKey, title: 'toggle', type: 'Positive', priority: 'High', labels: [], featureId: 'F-01', userStoryId: 'US-01', requirementRefs: [], objective: '', precondition: '',
    steps: [{
      index: 1, keyword: 'When', action, expected: ['The box is checked'], testData: '', data: [],
    }],
    capabilities: [CAPABILITY.UI_DOM],
  } as AutomationTestCase);

  it('records via on the trace and the element, and reports a forced action as a locator gap with a fix hint', async () => {
    const chat = jest.fn(async (messages: any[]) => {
      // A rejected plan comes back with the errors appended after the JSON request
      const content = String(messages[messages.length - 1].content).split('\n\nYour previous plan was rejected')[0];
      const request = JSON.parse(content);
      const names: string[] = request.currentState.elements.map((element: any) => element.name);
      const wanted = request.testCase.tcKey === 'TC-001' ? /remember/i : /force|hidden/i;
      const element = names.find((name) => wanted.test(name)) || names[0];
      return JSON.stringify({ actions: [{ stepIndex: 1, element, op: 'check' }], stopReason: 'COMPLETE' });
    });
    const result = await discoverFeature({
      featureId: 'F-01',
      testCases: [toggleCase('TC-001', 'the user checks Remember me', 'rememberMeCheckbox'), toggleCase('TC-002', 'the user checks the hidden box', 'forceCheckbox')],
      profile: profile(),
      pageMapFile: path.join(tmp, 'F-01.json'),
      fixtureValues: {},
      plannerSystemPrompt: 'planner',
      chat,
      logger: console,
      runId: 'run_1',
    });
    const start = result.pageMap.states.find((state) => state.name === 'start');
    const keyboard = result.pageMap.traces?.find((trace) => trace.tcKey === 'TC-001')?.runs[0].actions[0];
    expect(keyboard).toMatchObject({ element: 'rememberMeCheckbox', op: 'check', via: 'keyboard' });
    expect(start?.elements.find((element) => element.name === 'rememberMeCheckbox')?.via).toBe('keyboard');
    expect(start?.elements.every((element) => element.lastSeen === 'run_1')).toBe(true);
    expect(result.issues.get('TC-002')).toEqual([expect.objectContaining({
      kind: 'LOCATOR',
      ruleId: READINESS_RULE.LOCATOR_NOT_FOUND,
      stepIndex: 1,
      names: [expect.stringMatching(/force|hidden/i)],
      detail: expect.stringContaining('by force'),
      fixHint: expect.objectContaining({ kind: 'LOCATOR', suggestion: 'declare an extraLocator for the visible surrogate' }),
    })]);
    expect(result.pageMap.lastRunId).toBe('run_1');
  });
});
