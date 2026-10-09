/**
 * @fileoverview A bound address that a step calls protected must be guarded by the application: opened without a
 * session it lands on the sign-in form, and it is not the sign-in page itself. Otherwise the test cases binding it
 * get a data gap with the fix discovery knows: the address of a state it verified signed in.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { discoverFeature } from '../../agents/05-playwright-script-generator/discovery/discoverFeature';
import { protectedAddresses } from '../../agents/05-playwright-script-generator/discovery/fixtureSemantics';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { ResolvedAutProfile } from '../../core/aut/AutProfile';
import { READINESS_RULE } from '../../core/readiness/readinessConstants';

jest.setTimeout(240000);

const LOGIN_PAGE = `<!doctype html><html><body>
<form onsubmit="event.preventDefault(); document.cookie = 'session=1; path=/'; location.href = '/dashboard.html';">
  <label for="email">Email</label><input id="email" type="email" />
  <label for="password">Password</label><input id="password" type="password" />
  <button type="submit">Sign in</button>
</form></body></html>`;
const DASHBOARD_PAGE = '<!doctype html><html><body><nav><button>Menu</button></nav><h1>Dashboard</h1></body></html>';
const PUBLIC_PAGE = '<!doctype html><html><body><h1>About us</h1></body></html>';

const addressCase = (tcKey: string, token: string, action: string): AutomationTestCase => ({
  tcKey, title: 'address', type: 'Positive', priority: 'High', labels: [], featureId: 'F-01', userStoryId: 'US-01', requirementRefs: [], objective: '', precondition: 'the user is signed in',
  steps: [{
    index: 1, keyword: 'When', action, expected: ['The page is displayed'], testData: '', data: [{ token, fixtureKey: token.replace(/[{}]/g, '') }],
  }],
});

describe('Agent 05 fixture semantics — which addresses promise protection', () => {
  it('picks addresses by token name or by step wording, with the test cases that bind them', () => {
    const addresses = [{ token: '{{protectedSubPageUrl}}', urlPath: '/login' }, { token: '{{reportsUrl}}', urlPath: '/reports' }, { token: '{{aboutUrl}}', urlPath: '/about' }];
    const testCases = [
      addressCase('TC-001', '{{protectedSubPageUrl}}', 'the user navigates to {{protectedSubPageUrl}}'),
      addressCase('TC-002', '{{reportsUrl}}', 'the user opens the deep link {{reportsUrl}} without a session'),
      addressCase('TC-003', '{{aboutUrl}}', 'the user opens {{aboutUrl}}'),
      addressCase('TC-004', '{{protectedSubPageUrl}}', 'the user visits {{protectedSubPageUrl}}'),
    ];
    expect(protectedAddresses(testCases, addresses)).toEqual([
      { token: '{{protectedSubPageUrl}}', urlPath: '/login', tcKeys: ['TC-001', 'TC-004'], wording: '{{protectedSubPageUrl}}' },
      { token: '{{reportsUrl}}', urlPath: '/reports', tcKeys: ['TC-002'], wording: 'the user opens the deep link {{reportsUrl}} without a session' },
    ]);
  });
});

describe('Agent 05 fixture semantics — against a local application', () => {
  let server: http.Server;
  let baseURL: string;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-semantics-'));

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const signedIn = /session=1/.test(req.headers.cookie || '');
      if (req.url?.startsWith('/dashboard') && !signedIn) {
        res.writeHead(302, { Location: '/login.html' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (req.url?.startsWith('/dashboard')) res.end(DASHBOARD_PAGE);
      else if (req.url?.startsWith('/about')) res.end(PUBLIC_PAGE);
      else res.end(LOGIN_PAGE);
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
    projectId: 'sample', slug: 'sample', displayName: 'Sample', baseUrlEnv: 'SAMPLE_BASE_URL', baseURL, browsers: ['chromium'],
    discovery: { entryPaths: ['/login.html'], maxDepth: 1, executeTestSteps: false },
    auth: { strategy: 'form', credentialEnvVars: { validEmail: 'SAMPLE_EMAIL', validPassword: 'SAMPLE_PASSWORD' } },
    secretsEnvVars: [], couplingGuardTokens: [],
  });

  it('accepts a guarded address, and reports the sign-in page or a public page bound as protected with the fix', async () => {
    const testCases = [
      addressCase('TC-001', '{{protectedSubPageUrl}}', 'the user navigates to {{protectedSubPageUrl}}'),
      addressCase('TC-002', '{{privateAreaUrl}}', 'the user opens {{privateAreaUrl}} without a session'),
      addressCase('TC-003', '{{dashboardUrl}}', 'the user opens {{dashboardUrl}}'),
      addressCase('TC-004', '{{aboutUrl}}', 'the user opens {{aboutUrl}}'),
    ];
    const result = await discoverFeature({
      featureId: 'F-01',
      testCases,
      profile: profile(),
      pageMapFile: path.join(tmp, 'F-01.json'),
      fixtureValues: {
        protectedSubPageUrl: `${baseURL}/login.html`, privateAreaUrl: `${baseURL}/about.html`, dashboardUrl: `${baseURL}/dashboard.html`, aboutUrl: `${baseURL}/about.html`,
      },
      plannerSystemPrompt: 'planner',
      chat: jest.fn(),
      logger: console,
    });

    expect(result.issues.get('TC-003')).toBeUndefined();
    expect(result.issues.get('TC-004')).toBeUndefined();
    expect(result.issues.get('TC-001')).toEqual([expect.objectContaining({
      kind: 'DATA',
      ruleId: READINESS_RULE.FIXTURE_SEMANTIC_MISMATCH,
      subject: '{{protectedSubPageUrl}}',
      detail: expect.stringContaining('is the sign-in page itself'),
      fixHint: { kind: 'DATA', binding: '{{protectedSubPageUrl}}', generatable: true, source: 'discovery', value: `${baseURL}/dashboard.html`, affectedTcKeys: ['TC-001'] },
    })]);
    expect(result.issues.get('TC-002')).toEqual([expect.objectContaining({
      ruleId: READINESS_RULE.FIXTURE_SEMANTIC_MISMATCH,
      detail: expect.stringContaining('nothing guards it'),
      fixHint: expect.objectContaining({ value: `${baseURL}/dashboard.html` }),
    })]);
    // The guarded address was opened signed in (its state is known) and the public page both signed in and out
    expect(result.pageMap.states.find((state) => state.urlPath === '/dashboard.html')).toMatchObject({ authPhase: 'signedIn' });
  });
});
