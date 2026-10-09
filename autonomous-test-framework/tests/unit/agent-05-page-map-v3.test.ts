/**
 * @fileoverview Page map v3: state identity carries the auth phase and the alert variant, a legacy map is migrated
 * (names preserved, a state captured signed in and signed out is split), and provenance pruning drops what a run
 * did not see.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  PAGE_MAP_VERSION, PageMap, PageState, authLandmarks, emptyPageMap, loadPageMap, loginEntryPathOf, mergeState, migratePageMap, prunePageMap,
  savePageMap, stateKey, stateNameFor,
} from '../../agents/05-playwright-script-generator/discovery/pageMap';
import { REUSE_REFUSAL, partitionForReuse } from '../../agents/05-playwright-script-generator/generation/testReuse';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';

const FIXTURE = path.join(__dirname, 'fixtures', 'page-maps', 'legacy-v2-admin-panel.json');

const button = (name: string) => ({
  name: `${name}Button`, strategy: 'role' as const, args: ['button', name], tag: 'button', role: 'button', accessibleName: name,
});

describe('Page map v3 — state identity with auth phase and variant', () => {
  it('keys a state by address, overlay, auth phase and variant, keeping the legacy two-part key when neither is set', () => {
    expect(stateKey({ urlPath: '/' })).toBe('/|');
    expect(stateKey({ urlPath: '/', overlay: { role: 'menu' } })).toBe('/|menu');
    expect(stateKey({ urlPath: '/', authPhase: 'signedIn' })).toBe('/||signedIn');
    expect(stateKey({ urlPath: '/', authPhase: 'signedOut' })).toBe('/||signedOut');
    expect(stateKey({ urlPath: '/login', authPhase: 'signedOut', variant: { alert: true } })).toBe('/login||signedOut|alert');
    expect(stateKey({ urlPath: '/', overlay: { role: 'menu' }, authPhase: 'signedIn' })).toBe('/|menu|signedIn');
  });

  it('names the signed-out view of a page "…SignedOut" except at the sign-in entry, and an alert variant "…WithAlert"', () => {
    const naming = { loginEntryPath: '/login' };
    expect(stateNameFor('/', undefined, new Set(), { authPhase: 'signedIn', ...naming })).toBe('start');
    expect(stateNameFor('/', undefined, new Set(), { authPhase: 'signedOut', ...naming })).toBe('startSignedOut');
    expect(stateNameFor('/login', undefined, new Set(), { authPhase: 'signedOut', ...naming })).toBe('login');
    expect(stateNameFor('/login', undefined, new Set(), { authPhase: 'signedOut', variant: { alert: true }, ...naming })).toBe('loginWithAlert');
    expect(stateNameFor('/', { role: 'menu' }, new Set(), { authPhase: 'signedOut', ...naming })).toBe('startSignedOutMenu');
    // Without a known sign-in entry no suffix is given: the phase alone cannot say which address is the login page
    expect(stateNameFor('/', undefined, new Set(), { authPhase: 'signedOut' })).toBe('start');
  });

  it('merges the signed-in and signed-out captures of one address into two states and stamps provenance', () => {
    const map: PageMap = { ...emptyPageMap('F-01'), lastRunId: 'run_2' };
    const signedIn = mergeState(map, { name: 'start', urlPath: '/', authPhase: 'signedIn', elements: [button('Dashboard')] });
    const signedOut = mergeState(map, { name: 'startSignedOut', urlPath: '/', authPhase: 'signedOut', elements: [button('Sign in')] });
    const again = mergeState(map, { name: 'start', urlPath: '/', authPhase: 'signedIn', elements: [button('Dashboard'), { ...button('Blogs'), via: 'keyboard' }] });

    expect(map.states.map((state) => state.name)).toEqual(['start', 'startSignedOut']);
    expect(signedIn).toBe(again);
    expect(signedOut.lastSeen).toBe('run_2');
    expect(again.elements.map((element) => [element.name, element.lastSeen, element.via])).toEqual([['DashboardButton', 'run_2', undefined], ['BlogsButton', 'run_2', 'keyboard']]);
  });
});

describe('Page map v3 — migration of a legacy map', () => {
  const load = () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-pagemap-'));
    const file = path.join(tmp, 'legacy.json');
    fs.copyFileSync(FIXTURE, file);
    const map = loadPageMap(file, undefined);
    fs.rmSync(tmp, { recursive: true, force: true });
    return map as PageMap;
  };

  it('splits the legacy start state into a signed-in "start" and a signed-out "startSignedOut", keeping every other name', () => {
    const legacy = JSON.parse(fs.readFileSync(FIXTURE, 'utf-8')) as PageMap;
    expect(legacy.version).toBe(2);
    const map = load();

    expect(map.version).toBe(PAGE_MAP_VERSION);
    expect(map.states.map((state) => [state.name, state.urlPath, state.authPhase])).toEqual([
      ['login', '/login', 'signedOut'],
      ['start', '/', 'signedIn'],
      ['startSignedOut', '/', 'signedOut'],
      ['startMenu', '/', 'signedIn'],
      ['startLogOutDialog', '/', 'signedIn'],
    ]);
    const byName = Object.fromEntries(map.states.map((state) => [state.name, state]));
    const legacyStart = legacy.states.find((state) => state.name === 'start') as PageState;
    const loginNames = new Set(byName.login.elements.map((element) => element.name));
    // The sign-in form went to the signed-out piece, everything else stayed with the name it had
    expect(byName.startSignedOut.elements.every((element) => loginNames.has(element.name))).toBe(true);
    expect(byName.start.elements.some((element) => loginNames.has(element.name))).toBe(false);
    expect(byName.start.elements.length + byName.startSignedOut.elements.length).toBe(legacyStart.elements.length);
    expect(byName.start.elements.map((element) => element.name)).toEqual(expect.arrayContaining(['dashboardButton', 'bButton', 'blogsButton']));
    expect(byName.startSignedOut.elements.map((element) => element.name)).toEqual(expect.arrayContaining(['workEmailInput', 'passwordInput', 'signInButton']));
    expect(map.migration).toEqual({ fromVersion: 2, droppedTraces: [], splitStates: ['start'] });
    expect(map.auth).toMatchObject({ loginState: 'login', signedInState: 'start' });
    expect(loginEntryPathOf(map)).toBe('/login');
    expect(authLandmarks(map).size).toBe(byName.start.elements.length);
  });

  it('re-points every stored trace at the piece that holds its element, so no trace of the fixture is lost', () => {
    const legacy = JSON.parse(fs.readFileSync(FIXTURE, 'utf-8')) as PageMap;
    const map = load();
    expect(map.traces?.length).toBe(legacy.traces?.length);
    const names = new Set(map.states.map((state) => state.name));
    for (const trace of map.traces || []) {
      for (const run of trace.runs) {
        expect(names.has(run.state)).toBe(true);
        expect(names.has(run.reachedState)).toBe(true);
        for (const action of run.actions) {
          const state = map.states.find((candidate) => candidate.name === action.state) as PageState;
          if (action.element) expect(state.elements.some((element) => element.name === action.element)).toBe(true);
        }
      }
      Object.values(trace.stateAfterStep).forEach((name) => expect(names.has(name)).toBe(true));
    }
    // A sign-in run now starts in the login state and ends in the signed-in start state
    const signIn = map.traces?.find((trace) => trace.runs.some((run) => run.actions.some((action) => action.element === 'workEmailInput' && action.op === 'fill')));
    expect(signIn?.runs[0]).toMatchObject({ state: 'login', reachedState: 'start' });
  });

  it('drops a trace whose state is gone and lists it, so a scoped run regenerates that test case', () => {
    const map: PageMap = {
      version: 2,
      featureId: 'F-01',
      states: [{ name: 'start', urlPath: '/', entryPath: '/', elements: [button('Go')] }],
      traces: [
        { tcKey: 'TC-001', runs: [{ state: 'start', reachedState: 'start', actions: [{ stepIndex: 1, state: 'start', element: 'GoButton', op: 'click' }] }], stateAfterStep: { 1: 'start' } },
        { tcKey: 'TC-002', runs: [{ state: 'gone', reachedState: 'start', actions: [{ stepIndex: 1, state: 'gone', element: 'X', op: 'click' }] }], stateAfterStep: { 1: 'start' } },
      ],
      flows: [],
    };
    const migrated = migratePageMap(map);
    expect(migrated.traces?.map((trace) => trace.tcKey)).toEqual(['TC-001']);
    expect(migrated.migration).toEqual({ fromVersion: 2, droppedTraces: ['TC-002'], splitStates: [] });
    expect(migrated.states[0].authPhase).toBeUndefined();

    const tc = { tcKey: 'TC-002', steps: [] } as unknown as AutomationTestCase;
    const partition = partitionForReuse({
      only: new Set(),
      bodies: new Map([['TC-002', 'body']]),
      previousResults: new Map([['TC-002', { tcKey: 'TC-002', status: 'GENERATED', stepAssertions: [{ stepIndex: 1, assertion: 'x' }] } as any]]),
      previousFingerprints: new Map(),
      fingerprints: new Map(),
      droppedTraceKeys: new Set(migrated.migration?.droppedTraces),
      testCases: [tc],
      validate: () => ({ errors: [] }),
    });
    expect(partition.warnings).toEqual([`TC-002 could not be reused: ${REUSE_REFUSAL.TRACE_STATE_GONE}; regenerated`]);
  });

  it('loads a current map as it is, and saves a migrated one at the current version', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-pagemap-'));
    const file = path.join(tmp, 'map.json');
    try {
      const migrated = loadPageMap((fs.copyFileSync(FIXTURE, file), file), undefined) as PageMap;
      delete migrated.migration;
      savePageMap(file, migrated);
      const reloaded = loadPageMap(file, undefined) as PageMap;
      expect(reloaded.version).toBe(PAGE_MAP_VERSION);
      expect(reloaded.migration).toBeUndefined();
      expect(reloaded.states.map((state) => state.name)).toEqual(migrated.states.map((state) => state.name));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Page map v3 — provenance pruning', () => {
  const seeded = (): PageMap => {
    const map: PageMap = { ...emptyPageMap('F-01'), lastRunId: 'run_1' };
    mergeState(map, { name: 'start', urlPath: '/', entryPath: '/', authPhase: 'signedIn', elements: [button('Old'), button('Kept')] });
    mergeState(map, { name: 'settings', urlPath: '/settings', authPhase: 'signedIn', elements: [button('Save')] });
    map.traces = [{ tcKey: 'TC-009', runs: [{ state: 'start', reachedState: 'start', actions: [{ stepIndex: 1, state: 'start', element: 'KeptButton', op: 'click' }] }], stateAfterStep: { 1: 'start' } }];
    map.lastRunId = 'run_2';
    return map;
  };

  it('drops the states and elements a full run did not see, except elements a kept trace still performs', () => {
    const map = seeded();
    mergeState(map, { name: 'start', urlPath: '/', entryPath: '/', authPhase: 'signedIn', elements: [button('New')] });
    const result = prunePageMap(map, true);
    expect(result).toEqual({ droppedStates: ['settings'], droppedElements: 1 });
    expect(map.states.map((state) => state.name)).toEqual(['start']);
    expect(map.states[0].elements.map((element) => element.name)).toEqual(['KeptButton', 'NewButton']);
  });

  it('prunes only the captured states on a scoped run and leaves the rest untouched', () => {
    const map = seeded();
    mergeState(map, { name: 'start', urlPath: '/', entryPath: '/', authPhase: 'signedIn', elements: [button('New')] });
    const result = prunePageMap(map, false);
    expect(result).toEqual({ droppedStates: [], droppedElements: 1 });
    expect(map.states.map((state) => [state.name, state.elements.map((element) => element.name)])).toEqual([
      ['start', ['KeptButton', 'NewButton']], ['settings', ['SaveButton']],
    ]);
  });

  it('keeps a state the records still name — the probe\'s alert state, a kept trace\'s state — through a full run', () => {
    const map = seeded();
    mergeState(map, { name: 'loginWithAlert', urlPath: '/login', authPhase: 'signedOut', variant: { alert: true }, elements: [button('Retry')] });
    map.lastRunId = 'run_3';
    map.auth = {
      loginState: 'login', signedInState: 'start', identifier: 'a', password: 'b', submit: 'c', identifierEnv: 'A', passwordEnv: 'B',
      probe: { capturedAt: new Date().toISOString(), failedSignIn: { state: 'login', actions: [], identifierFixtureKey: 'i', passwordFixtureKey: 'p', reachedState: 'loginWithAlert' } },
    };
    mergeState(map, { name: 'login', urlPath: '/login', entryPath: '/login', authPhase: 'signedOut', elements: [button('Sign in')] });
    mergeState(map, { name: 'start', urlPath: '/', entryPath: '/', authPhase: 'signedIn', elements: [button('Kept')] });
    const result = prunePageMap(map, true);
    expect(result.droppedStates).toEqual(['settings']);
    expect(map.states.map((state) => state.name)).toEqual(['start', 'loginWithAlert', 'login']);
    expect(map.states.find((state) => state.name === 'loginWithAlert')?.elements.map((element) => element.name)).toEqual(['RetryButton']);
    expect(map.auth?.probe).toBeTruthy();
  });

  it('prunes nothing when the run captured no state at all, and drops a sign-in record whose states are gone', () => {
    const untouched = seeded();
    expect(prunePageMap(untouched, true)).toEqual({ droppedStates: [], droppedElements: 0 });
    expect(untouched.states).toHaveLength(2);

    const map = seeded();
    map.auth = {
      loginState: 'login', signedInState: 'start', identifier: 'a', password: 'b', submit: 'c', identifierEnv: 'A', passwordEnv: 'B',
    };
    map.traces = [];
    mergeState(map, { name: 'start', urlPath: '/', entryPath: '/', authPhase: 'signedIn', elements: [button('Kept')] });
    prunePageMap(map, true);
    // The login state was never captured in any run, so the record naming it is stale and goes with it
    map.states = map.states.filter((state) => state.name !== 'login');
    prunePageMap({ ...map, lastRunId: 'run_2' }, true);
    expect(map.auth === undefined || !map.states.some((state) => state.name === map.auth?.loginState)).toBe(true);
  });
});
