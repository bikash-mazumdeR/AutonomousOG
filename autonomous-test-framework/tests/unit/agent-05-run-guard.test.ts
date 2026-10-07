/**
 * @fileoverview A worse Agent 05 run never silently replaces a better one: its blockers reach the approval gate, and a
 * rejected or failed run puts the previous files back.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileSnapshot, runBlockers } from '../../agents/05-playwright-script-generator/output/runGuard';
import { PlaywrightScriptGeneratorAgent, assertOnlyKeys, parseOnlyOption } from '../../agents/05-playwright-script-generator/agent';
import { approvalGate } from '../../core/approval-gate/ApprovalGate';
import { memoryEngine } from '../../core/project-memory/MemoryEngine';

jest.mock('p-retry', () => ({ __esModule: true, default: jest.fn(), AbortError: class extends Error {} }), { virtual: true });
jest.mock('../../core/llm/LLMClient', () => ({ llmClient: { chat: jest.fn(), getStageUsage: jest.fn(), getCallTraces: jest.fn(() => []) } }));

const MARKER = '// @aria-generated\n';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-run-guard-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); jest.restoreAllMocks(); });

describe('FileSnapshot', () => {
  it('rewrites changed files, recreates deleted ones and removes the ones the run created', () => {
    const kept = path.join(root, 'kept.ts');
    const deleted = path.join(root, 'deleted.ts');
    const created = path.join(root, 'created.ts');
    fs.writeFileSync(kept, 'old');
    fs.writeFileSync(deleted, 'was here');
    const snapshot = new FileSnapshot();
    snapshot.capture([kept, deleted, created]);
    fs.writeFileSync(kept, 'new');
    fs.rmSync(deleted);
    fs.writeFileSync(created, 'new file');
    expect(snapshot.restore().sort()).toEqual([created, deleted, kept].sort());
    expect(fs.readFileSync(kept, 'utf-8')).toBe('old');
    expect(fs.readFileSync(deleted, 'utf-8')).toBe('was here');
    expect(fs.existsSync(created)).toBe(false);
  });

  it('survives the process that took it: another process puts the files back from the journal', () => {
    const journal = path.join(root, 'state', 'pending', 'agent05.json');
    const kept = path.join(root, 'Profile.spec.ts');
    const deleted = path.join(root, 'ProfilePage.ts');
    const created = path.join(root, 'New.spec.ts');
    fs.writeFileSync(kept, 'approved spec');
    fs.writeFileSync(deleted, 'approved page object');

    // The run snapshots, overwrites and deletes, then dies at its gate: nothing in memory is left
    new FileSnapshot(journal).capture([kept, deleted, created]);
    fs.writeFileSync(kept, 'unapproved spec');
    fs.rmSync(deleted);
    fs.writeFileSync(created, 'unapproved new spec');
    expect(FileSnapshot.isPending(journal)).toBe(true);

    expect(FileSnapshot.recover(journal).sort()).toEqual([created, deleted, kept].sort());
    expect(fs.readFileSync(kept, 'utf-8')).toBe('approved spec');
    expect(fs.readFileSync(deleted, 'utf-8')).toBe('approved page object');
    expect(fs.existsSync(created)).toBe(false);
    expect(FileSnapshot.isPending(journal)).toBe(false);
    expect(FileSnapshot.recover(journal)).toEqual([]);
  });

  it('keeps the first content of a file across captures, and leaves no journal once the run is settled', () => {
    const journal = path.join(root, 'pending.json');
    const file = path.join(root, 'a.ts');
    fs.writeFileSync(file, 'first');
    const approved = new FileSnapshot(journal);
    approved.capture([file]);
    fs.writeFileSync(file, 'second');
    approved.capture([file]);
    approved.discard();
    expect(FileSnapshot.isPending(journal)).toBe(false);
    expect(fs.readFileSync(file, 'utf-8')).toBe('second');

    const rejected = new FileSnapshot(journal);
    rejected.capture([file]);
    fs.writeFileSync(file, 'third');
    expect(rejected.restore()).toEqual([file]);
    expect(fs.readFileSync(file, 'utf-8')).toBe('second');
    expect(FileSnapshot.isPending(journal)).toBe(false);
  });

  it('ignores a journal it cannot read instead of failing the run that finds it', () => {
    const journal = path.join(root, 'broken.json');
    fs.writeFileSync(journal, '{ not json');
    expect(FileSnapshot.recover(journal)).toEqual([]);
    expect(FileSnapshot.isPending(journal)).toBe(false);
  });
});

describe('runBlockers', () => {
  const previous = {
    sourceReviewId: 'r1',
    files: ['specs/Profile.spec.ts'],
    testCases: [
      { tcKey: 'TC-001', status: 'GENERATED', file: 'specs/Profile.spec.ts' },
      { tcKey: 'TC-002', status: 'GENERATED', file: 'specs/Profile.spec.ts' },
      { tcKey: 'TC-003', status: 'GENERATED', file: 'specs/Profile.spec.ts' },
    ],
  };

  it('names previously generated tests this run would drop, but not those review excluded or removed', () => {
    const blockers = runBlockers(previous, [
      { tcKey: 'TC-001', status: 'GENERATED' },
      { tcKey: 'TC-002', status: 'NEEDS_CONTEXT' },
      { tcKey: 'TC-004', status: 'BLOCKED' },
      { tcKey: 'TC-005', status: 'EXCLUDED' },
    ]);
    expect(blockers).toEqual([expect.stringMatching(/^TC-002 was generated by the previous run .* but is NEEDS_CONTEXT now/)]);
  });

  it('blocks a run that generated nothing, and passes a first run that generated something', () => {
    expect(runBlockers(undefined, [{ tcKey: 'TC-001', status: 'NEEDS_CONTEXT' }])).toEqual(['No test case was generated (1 approved).']);
    expect(runBlockers(undefined, [{ tcKey: 'TC-001', status: 'GENERATED' }, { tcKey: 'TC-002', status: 'BLOCKED' }])).toEqual([]);
    expect(runBlockers(undefined, [{ tcKey: 'TC-001', status: 'EXCLUDED' }])).toEqual([]);
  });
});

describe('Agent 05 keeps the previous files unless the run is approved', () => {
  function workspace() {
    const paths: any = {
      slug: 'sample',
      specsDir: path.join(root, 'specs'),
      pagesDir: path.join(root, 'pages'),
      k6Dir: path.join(root, 'k6'),
      fixturesDir: path.join(root, 'fixtures'),
      pageMapsDir: path.join(root, 'page-maps'),
      surveyDir: path.join(root, 'survey'),
      fixtureFile: path.join(root, 'fixtures', 'test-data.json'),
      manifestFile: path.join(root, 'automation-manifest.json'),
    };
    fs.mkdirSync(paths.specsDir, { recursive: true });
    const oldSpec = path.join(paths.specsDir, 'Profile.spec.ts');
    fs.writeFileSync(oldSpec, `${MARKER}test('[TC-001] works', async () => {});\n`);
    const manifest = JSON.stringify({
      version: 2,
      projectSlug: 'sample',
      scopes: { profile: { sourceReviewId: 'r1', files: [path.relative(path.resolve(__dirname, '../..'), oldSpec).replace(/\\/g, '/')], testCases: [{ tcKey: 'TC-001', status: 'GENERATED' }] } },
    }, null, 2);
    fs.writeFileSync(paths.manifestFile, manifest);
    return { paths, oldSpec, manifest };
  }

  /** A run in which discovery failed: TC-001, generated before, now needs context and nothing is written. */
  function failedRun(agent: any, paths: any) {
    const tc = { tcKey: 'TC-001', title: 'works', steps: [] };
    const results = [{
      outcomes: [{ tcKey: 'TC-001', status: 'NEEDS_CONTEXT', missing: [{ kind: 'AUT_UNREACHABLE', detail: '502' }], attempts: 0 }], files: [], fileByTcKey: new Map(),
    }];
    const shared = {
      paths, scope: 'profile', sourceReviewId: 'r2', fixtureValues: {}, only: [], fingerprints: new Map(),
    };
    return agent._persistOutputs(results, [tc], { excluded: [], warnings: [] }, shared);
  }

  it('also restores the page map discovery rewrote before any other file was written', async () => {
    const { paths } = workspace();
    const pageMap = path.join(paths.pageMapsDir, 'Profile.json');
    fs.mkdirSync(paths.pageMapsDir, { recursive: true });
    fs.writeFileSync(pageMap, '{"traces":["before"]}');
    const agent: any = new PlaywrightScriptGeneratorAgent();
    // What the run does before discovery, then discovery saving its merged map
    agent._snapshot = new FileSnapshot();
    agent._snapshot.capture([pageMap]);
    fs.writeFileSync(pageMap, '{"traces":["merged"]}');
    const output = failedRun(agent, paths);

    jest.spyOn(approvalGate, 'waitForApproval').mockResolvedValue({ status: 'REJECTED', comment: 'no' } as any);
    jest.spyOn(memoryEngine, 'recordApprovalFeedback').mockResolvedValue(undefined as any);
    await agent._awaitApproval(output, {}, 0);
    expect(fs.readFileSync(pageMap, 'utf-8')).toBe('{"traces":["before"]}');
  });

  it('reports the loss as blockers, passes them to the gate, and restores the spec and manifest when rejected', async () => {
    const { paths, oldSpec, manifest } = workspace();
    const agent: any = new PlaywrightScriptGeneratorAgent();
    const output = failedRun(agent, paths);
    expect(fs.existsSync(oldSpec)).toBe(false);
    expect(output.blockers).toEqual([
      'No test case was generated (1 approved).',
      expect.stringMatching(/^TC-001 was generated by the previous run/),
    ]);
    expect(output.warnings[0]).toMatch(/^Blocker: No test case was generated/);

    const gate = jest.spyOn(approvalGate, 'waitForApproval').mockResolvedValue({ status: 'REJECTED', comment: 'AUTO-REJECTED (CI mode)' } as any);
    jest.spyOn(memoryEngine, 'recordApprovalFeedback').mockResolvedValue(undefined as any);
    const result = await agent._awaitApproval(output, {}, 0);

    expect(gate.mock.calls[0][0].blockers).toEqual(output.blockers);
    expect(result.approvalStatus).toBe('REJECTED');
    expect(fs.readFileSync(oldSpec, 'utf-8')).toContain('[TC-001] works');
    expect(fs.readFileSync(paths.manifestFile, 'utf-8')).toBe(manifest);
  });

  it('lets an approved run stand', async () => {
    const { paths, oldSpec } = workspace();
    const agent: any = new PlaywrightScriptGeneratorAgent();
    const output = failedRun(agent, paths);
    jest.spyOn(approvalGate, 'waitForApproval').mockResolvedValue({ status: 'APPROVED', comment: 'overridden' } as any);
    jest.spyOn(memoryEngine, 'recordApprovalFeedback').mockResolvedValue(undefined as any);
    await agent._awaitApproval(output, {}, 0);
    expect(fs.existsSync(oldSpec)).toBe(false);
    expect(JSON.parse(fs.readFileSync(paths.manifestFile, 'utf-8')).scopes.profile.sourceReviewId).toBe('r2');
  });
});

describe('Agent 05 scoped run (--only)', () => {
  const reviewed = [
    { key: 'TC-001', reviewStatus: 'PASSED' },
    { key: 'TC-002', reviewStatus: 'REJECTED' },
    { key: 'TC-003', reviewStatus: 'PASSED', selected: false },
    { key: 'TC-004' },
  ];

  it('reads the keys from a comma-separated option or a list, and regenerates everything without it', () => {
    expect(parseOnlyOption(' TC-004, TC-023 ,,TC-004')).toEqual(['TC-004', 'TC-023']);
    expect(parseOnlyOption(['TC-004', ' TC-023 '])).toEqual(['TC-004', 'TC-023']);
    expect(parseOnlyOption(undefined)).toEqual([]);
    expect(parseOnlyOption('')).toEqual([]);
    expect(() => parseOnlyOption(true)).toThrow(/--only needs the test case keys/);
  });

  it('refuses a key that is unknown or not approved, naming each and the keys it could take', () => {
    expect(() => assertOnlyKeys([], reviewed)).not.toThrow();
    expect(() => assertOnlyKeys(['TC-001', 'TC-004'], reviewed)).not.toThrow();
    expect(() => assertOnlyKeys(['TC-001', 'TC-099', 'TC-002', 'TC-003'], reviewed))
      .toThrow('--only can regenerate approved test cases only. Unknown: TC-099. Not approved for automation: TC-002, TC-003. Approved: TC-001, TC-004.');
  });

  it('fails before the stage is started when --only names a test case that is not approved', async () => {
    const agent: any = new PlaywrightScriptGeneratorAgent();
    await expect(agent.run({ only: 'TC-002', reviewedTestCases: { reviewedZephyrExport: { testCases: reviewed } } })).rejects.toThrow(/Not approved for automation: TC-002/);
    expect(agent._snapshot).toBeNull();
  });

  it('gives every approved test case a result, marks the reused ones, records fingerprints and warns about what was not reused', () => {
    const paths: any = {
      slug: 'sample',
      specsDir: path.join(root, 'specs'),
      pagesDir: path.join(root, 'pages'),
      k6Dir: path.join(root, 'k6'),
      fixturesDir: path.join(root, 'fixtures'),
      pageMapsDir: path.join(root, 'page-maps'),
      surveyDir: path.join(root, 'survey'),
      fixtureFile: path.join(root, 'fixtures', 'test-data.json'),
      manifestFile: path.join(root, 'automation-manifest.json'),
    };
    const spec = path.join(paths.specsDir, 'Profile.spec.ts');
    const testCases = ['TC-001', 'TC-002', 'TC-003', 'TC-004'].map((tcKey) => ({
      tcKey, title: 'works', type: tcKey === 'TC-004' ? 'API' : 'Positive', steps: [],
    }));
    const outcome = (tcKey: string, extra: object) => ({
      tcKey, status: 'GENERATED', body: 'await expect(1).toBe(1);', stepAssertions: [], ...extra,
    });
    const results = [{
      outcomes: [outcome('TC-001', { attempts: 1 }), outcome('TC-002', { attempts: 0, reused: true }), outcome('TC-003', { attempts: 2 }), outcome('TC-004', { attempts: 1 })],
      files: [{ path: spec, content: `${MARKER}// spec\n`, kind: 'spec' }],
      fileByTcKey: new Map(testCases.map((tc) => [tc.tcKey, spec])),
      reuseWarnings: ['TC-003 could not be reused: its code no longer passes validation (gone); regenerated'],
    }];
    const shared = {
      paths, scope: 'profile', sourceReviewId: 'r3', fixtureValues: {}, only: ['TC-001'], fingerprints: new Map(testCases.map((tc) => [tc.tcKey, `fp-${tc.tcKey}`])),
    };
    const agent: any = new PlaywrightScriptGeneratorAgent();
    const info = jest.spyOn(agent._logger, 'info').mockImplementation(() => undefined);
    const output = agent._persistOutputs(results, testCases, { excluded: [{ key: 'TC-005', reviewStatus: 'REJECTED' }], warnings: [] }, shared);

    expect(output.testCases.map((result: any) => [result.tcKey, result.status, Boolean(result.reused)])).toEqual([
      ['TC-001', 'GENERATED', false], ['TC-002', 'GENERATED', true], ['TC-003', 'GENERATED', false], ['TC-004', 'GENERATED', false], ['TC-005', 'EXCLUDED', false],
    ]);
    expect(output.warnings).toEqual([
      'TC-003 could not be reused: its code no longer passes validation (gone); regenerated',
      '--only applies to UI test cases; the API and performance test cases were regenerated in full: TC-004',
    ]);
    expect(info).toHaveBeenCalledWith('Scoped regeneration', {
      only: ['TC-001'], regenerated: 3, reused: 1, couldNotReuse: 1,
    });
    const manifest = JSON.parse(fs.readFileSync(paths.manifestFile, 'utf-8')).scopes.profile.testCases;
    expect(manifest.map((entry: any) => [entry.tcKey, entry.fingerprint])).toEqual([
      ['TC-001', 'fp-TC-001'], ['TC-002', 'fp-TC-002'], ['TC-003', 'fp-TC-003'], ['TC-004', 'fp-TC-004'], ['TC-005', undefined],
    ]);
  });
});
