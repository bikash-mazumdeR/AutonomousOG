/**
 * @fileoverview The auth probe against a local sign-in page: one real failed sign-in with values that match no
 * account records the alert variant state, the request shapes and storage keys the page wrote (never a value),
 * how the remember-me and password-visibility controls can be reached, and what dismisses the alert. A record
 * younger than a day skips the probe unless --reprobe is passed; a rate-limit answer interrupts it.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { discoverFeature } from '../../agents/05-playwright-script-generator/discovery/discoverFeature';
import { probeIsFresh, probeValues } from '../../agents/05-playwright-script-generator/discovery/authProbe';
import { PageMap, loadPageMap } from '../../agents/05-playwright-script-generator/discovery/pageMap';
import { pathPattern, requestMemberName, storageDiff } from '../../agents/05-playwright-script-generator/discovery/observers';
import { ResolvedAutProfile } from '../../core/aut/AutProfile';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';

jest.setTimeout(240000);

/**
 * A client-rendered sign-in page: a slow submit that posts JSON to an auth endpoint, a role=alert banner on
 * failure that a keystroke dismisses, a session stamp written to storage on success, an sr-only remember-me
 * checkbox with a label, and a show/hide password toggle.
 */
const AUTH_PAGE = `<!doctype html><html><head><title>Sign in</title></head><body>
<style>.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}</style>
<h1>Welcome</h1>
<form id="form">
  <label for="email">Email</label><input id="email" type="email" autocomplete="username" placeholder="you@example.com" />
  <label for="password">Password</label><input id="password" type="password" autocomplete="current-password" />
  <button type="button" id="toggle" aria-label="Show password" onclick="const p=document.getElementById('password'); p.type = p.type === 'password' ? 'text' : 'password'; this.setAttribute('aria-label', p.type === 'password' ? 'Show password' : 'Hide password');">eye</button>
  <input id="remember" type="checkbox" class="sr-only" /><label for="remember">Remember me</label>
  <button type="submit">Sign in</button>
</form>
<div id="alert"></div>
<script>
  document.getElementById('email').addEventListener('input', () => { document.getElementById('alert').innerHTML = ''; });
  document.getElementById('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { email: document.getElementById('email').value, password: document.getElementById('password').value, remember: document.getElementById('remember').checked };
    const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) {
      const data = await res.json();
      localStorage.setItem('auth_token', data.token);
      localStorage.setItem('auth_expires_at', String(Date.now() + 86400000));
      sessionStorage.setItem('profile', JSON.stringify({ name: 'QA' }));
      await fetch('/api/users/me/42/access');
      location.href = '/dashboard.html';
    } else {
      document.getElementById('alert').innerHTML = '<div role="alert">Invalid email or password</div>';
    }
  });
</script></body></html>`;

const DASHBOARD_PAGE = '<!doctype html><html><body><nav><button>Menu</button></nav><h1>Dashboard</h1></body></html>';

const sampleToken = 'aaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbb.cccccccccccccccccccccc';

describe('Agent 05 auth probe — observers', () => {
  it('replaces volatile path segments and names a request member by method and path', () => {
    expect(pathPattern('/api/users/me/42/access')).toBe('/api/users/me/*/access');
    expect(pathPattern('/items/3f2504e0-4f89-11d3-9a0c-0305e82c3301')).toBe('/items/*');
    expect(pathPattern('/auth/login')).toBe('/auth/login');
    expect(requestMemberName('POST', '/auth/login', new Set())).toBe('postAuthLoginRequest');
    expect(requestMemberName('GET', '/users/me/*/access/compact', new Set())).toBe('getUsersMeAccessCompactRequest');
    expect(requestMemberName('GET', '/', new Set())).toBe('getRootRequest');
  });

  it('reports storage entries written or changed between two snapshots, by key and kind only', () => {
    const before = [{ key: 'theme', area: 'local' as const, valueKind: 'string' as const, length: 4 }];
    const after = [...before, { key: 'auth_token', area: 'local' as const, valueKind: 'jwt' as const, length: 70 }];
    expect(storageDiff(before, after)).toEqual([{ key: 'auth_token', area: 'local', valueKind: 'jwt', length: 70 }]);
    expect(storageDiff(after, after)).toEqual([]);
  });

  it('builds probe values that cannot match an account and judges a record by its age', () => {
    expect(probeValues('ab12')).toEqual({ identifier: 'aria_probe_ab12@example.invalid', password: 'aria_probe_ab12' });
    const map = { auth: { probe: { capturedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() } } } as unknown as PageMap;
    expect(probeIsFresh(map)).toBe(true);
    expect(probeIsFresh(map, Date.now() + 25 * 60 * 60 * 1000)).toBe(false);
    expect(probeIsFresh({ auth: {} } as unknown as PageMap)).toBe(false);
  });
});

describe('Agent 05 auth probe — against a local sign-in page', () => {
  let server: http.Server;
  let baseURL: string;
  let loginAttempts = 0;
  let rateLimit = false;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-probe-'));

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/api/auth/login' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          loginAttempts += 1;
          const parsed = JSON.parse(body || '{}');
          setTimeout(() => {
            if (rateLimit && parsed.email !== 'qa@example.test') {
              res.writeHead(429, { 'Content-Type': 'application/json' });
              res.end('{"error":"too many attempts"}');
            } else if (parsed.email === 'qa@example.test' && parsed.password === 's3cret') {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ token: sampleToken }));
            } else {
              res.writeHead(401, { 'Content-Type': 'application/json' });
              res.end('{"error":"invalid"}');
            }
          }, 300);
        });
        return;
      }
      if (req.url?.startsWith('/api/users')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.url?.startsWith('/dashboard') ? DASHBOARD_PAGE : AUTH_PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.SAMPLE_EMAIL = 'qa@example.test';
    process.env.SAMPLE_PASSWORD = 's3cret';
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const profile = (): ResolvedAutProfile => ({
    projectId: 'sample',
    slug: 'sample',
    displayName: 'Sample',
    baseUrlEnv: 'SAMPLE_BASE_URL',
    baseURL,
    browsers: ['chromium'],
    discovery: {
      entryPaths: ['/login.html'],
      maxDepth: 2,
      executeTestSteps: false,
      extraLocators: [{ name: 'loginErrorAlert', css: 'div[role="alert"]', description: 'banner shown after a failed sign-in' }],
    },
    auth: { strategy: 'form', credentialEnvVars: { validEmail: 'SAMPLE_EMAIL', validPassword: 'SAMPLE_PASSWORD' }, loginStateDescription: 'A form sign-in.' },
    storageKeys: ['auth_expires_at'],
    secretsEnvVars: [],
    couplingGuardTokens: [],
  });

  const discover = (pageMapFile: string, fixtureValues: Record<string, unknown>, extra: Record<string, unknown> = {}) => discoverFeature({
    featureId: 'F-01', testCases: [] as AutomationTestCase[], profile: profile(), pageMapFile, fixtureValues, plannerSystemPrompt: 'planner', chat: jest.fn(), logger: console, runId: 'run_1', ...extra,
  });

  it('records the failed sign-in, the alert state, request shapes, storage keys and how the toggles were reached', async () => {
    const pageMapFile = path.join(tmp, 'probe.json');
    const fixtureValues: Record<string, unknown> = {};
    const { pageMap } = await discover(pageMapFile, fixtureValues);
    const states = Object.fromEntries(pageMap.states.map((state) => [state.name, state]));

    // The bootstrap sign-in, the probe's failed sign-in, and the sign-in that restores the session afterwards
    expect(loginAttempts).toBe(3);
    expect(Object.keys(states).sort()).toEqual(['dashboard', 'login', 'loginWithAlert']);
    expect(states.login).toMatchObject({ authPhase: 'signedOut' });
    expect(states.loginWithAlert).toMatchObject({ authPhase: 'signedOut', variant: { alert: true } });
    expect(states.dashboard).toMatchObject({ authPhase: 'signedIn' });

    // The probe values are fixtures, never in the map; the failed sign-in is recorded as actions over fixture keys
    expect(fixtureValues.ariaProbeInvalidEmail).toMatch(/^aria_probe_[0-9a-f]+@example\.invalid$/);
    expect(fixtureValues.ariaProbeInvalidPassword).toMatch(/^aria_probe_[0-9a-f]+$/);
    expect(pageMap.auth?.probe?.failedSignIn).toEqual({
      state: 'login',
      actions: [
        { element: 'emailInput', op: 'fill', param: 'ariaProbeInvalidEmail', state: 'login' },
        { element: 'passwordInput', op: 'fill', param: 'ariaProbeInvalidPassword', state: 'login' },
        { element: 'signInButton', op: 'click', state: 'login' },
      ],
      identifierFixtureKey: 'ariaProbeInvalidEmail',
      passwordFixtureKey: 'ariaProbeInvalidPassword',
      reachedState: 'loginWithAlert',
    });
    const serialized = JSON.stringify(pageMap);
    expect(serialized).not.toContain('aria_probe_');
    expect(serialized).not.toContain('s3cret');
    expect(serialized).not.toContain(sampleToken);

    // The declared alert locator resolves in the alert state, and a keystroke dismissed the alert
    const alert = states.loginWithAlert.elements.find((element) => element.name === 'loginErrorAlert');
    expect(alert).toMatchObject({ strategy: 'css', args: ['div[role="alert"]'], observed: { attributes: { dismissedBy: 'keystroke' } } });
    expect(states.loginWithAlert.elements.some((element) => element.args.includes('Invalid email or password'))).toBe(true);

    // Observed attributes on the entry capture, allow-listed
    const email = states.login.elements.find((element) => element.name === 'emailInput');
    expect(email?.observed?.attributes).toMatchObject({ type: 'email', autocomplete: 'username', placeholder: 'you@example.com' });

    // Request shapes: method, origin, path pattern, body keys; never a body value
    const login = pageMap.network?.find((request) => request.pathPattern === '/api/auth/login');
    expect(login).toMatchObject({ name: 'postApiAuthLoginRequest', method: 'POST', origin: baseURL, bodyKeys: ['email', 'password', 'remember'], authHeader: 'none', count: 3 });
    expect(login?.triggeredBy).toMatchObject({ state: 'login', element: 'signInButton', op: 'click' });
    expect(pageMap.network?.find((request) => request.pathPattern === '/api/users/me/*/access')).toMatchObject({ name: 'getApiUsersMeAccessRequest', method: 'GET' });

    // Storage keys by kind, never by value
    expect(pageMap.storage).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'auth_token', area: 'local', valueKind: 'jwt' }),
      expect.objectContaining({ key: 'auth_expires_at', area: 'local', valueKind: 'epochMs' }),
      expect.objectContaining({ key: 'profile', area: 'session', valueKind: 'json' }),
    ]));

    // The toggles were exercised: the hidden checkbox through the keyboard, the eye button directly
    expect(states.login.elements.find((element) => element.name === 'rememberMeCheckbox')?.via).toBe('keyboard');
    expect(states.login.elements.find((element) => element.name === 'showPasswordButton')?.via).toBe('direct');
    expect(pageMap.auth?.probe?.capturedAt).toBeTruthy();
    expect(pageMap.lastRunId).toBe('run_1');
  });

  it('skips the probe while its record is fresh, still binding the probe fixtures, and repeats it on --reprobe', async () => {
    const pageMapFile = path.join(tmp, 'probe.json');
    const attemptsBefore = loginAttempts;
    const fixtureValues: Record<string, unknown> = {};
    const skipped = await discover(pageMapFile, fixtureValues, { runId: 'run_2' });
    expect(loginAttempts - attemptsBefore).toBe(1);
    expect(fixtureValues.ariaProbeInvalidEmail).toMatch(/@example\.invalid$/);
    expect(skipped.pageMap.auth?.probe?.failedSignIn?.reachedState).toBe('loginWithAlert');
    // A full run that did not see the alert state keeps it: a kept record names it, and pruning never drops what a record uses
    expect(skipped.pageMap.states.map((state) => state.name).sort()).toEqual(['dashboard', 'login', 'loginWithAlert']);

    const reprobed = await discover(pageMapFile, {}, { runId: 'run_3', reprobe: true });
    expect(loginAttempts - attemptsBefore).toBe(4);
    expect(reprobed.pageMap.auth?.probe?.failedSignIn?.reachedState).toBe('loginWithAlert');
    expect(loadPageMap(pageMapFile, undefined)?.auth?.probe).toBeTruthy();
  });

  it('treats a rate-limit answer as an interruption and leaves no probe record behind', async () => {
    const pageMapFile = path.join(tmp, 'limited.json');
    rateLimit = true;
    try {
      const { pageMap } = await discover(pageMapFile, {});
      expect(pageMap.auth).toMatchObject({ loginState: 'login', signedInState: 'dashboard' });
      expect(pageMap.auth?.probe).toBeUndefined();
    } finally {
      rateLimit = false;
    }
  });
});
