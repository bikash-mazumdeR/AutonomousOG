/**
 * @fileoverview Unit tests for routing Agent 05 NEEDS_CONTEXT gaps back as clarifications (real SQLite, test project id).
 */

import { stateDb } from '../../core/state-manager/Database';
import { ClarificationStore } from '../../core/clarifications/ClarificationStore';
import { writeBackClarifications } from '../../agents/05-playwright-script-generator/clarifications/writeBack';
import { gateSummaryLines, openQuestionCount, openQuestionsByRule } from '../../agents/05-playwright-script-generator/output/gateSummary';

describe('Agent 05 clarification write-back', () => {
  const project = `test-unit-writeback-${Date.now()}`;
  const testCase = (tcKey: string) => ({ tcKey, featureId: 'F-01', requirementRefs: ['AC-2'] }) as any;
  const baseUrlGap = { kind: 'AUT_UNREACHABLE', ruleId: 'AUT_BASE_URL', detail: 'Environment variable AUT_BASE_URL is not set.' };

  afterAll(() => {
    stateDb.prepare('DELETE FROM project_clarifications WHERE project_id = ?').run(project);
  });

  it('routes gaps to their owning stage, raises environment issues once and resolves gaps that no longer occur', () => {
    const store = new ClarificationStore(project, 'run-1');
    const results: any[] = [
      {
        tcKey: 'TC-001',
        status: 'NEEDS_CONTEXT',
        missing: [
          { kind: 'LOCATOR', detail: 'Step 2: Element dialog is not present in state start.' },
          { kind: 'DATA', ruleId: 'UNRESOLVED_BINDING', stepIndex: 1, detail: 'Step 1: {{code}} has no resolved value (run or complete Agent 04).' },
          { ...baseUrlGap },
        ],
      },
      { tcKey: 'TC-002', status: 'NEEDS_CONTEXT', missing: [{ ...baseUrlGap }] },
    ];

    expect(writeBackClarifications(store, results, [testCase('TC-001'), testCase('TC-002')])).toEqual({
      raised: 2, environment: 1, resolved: 0, manual: 0, notes: 0,
    });
    expect(results[0].missing.map((gap: any) => gap.owningStage)).toEqual(['03-test-case-reviewer', '04-test-data-generator', 'ENVIRONMENT']);
    expect(results[0].missing.every((gap: any) => gap.clarificationId)).toBe(true);
    // Every raised gap leaves with a rule id, so its answer is applied rather than filed as a note
    expect(results.flatMap((result) => result.missing).map((gap: any) => gap.ruleId)).toEqual(['LOCATOR_NOT_FOUND', 'UNRESOLVED_BINDING', 'AUT_BASE_URL', 'AUT_BASE_URL']);
    expect(store.listOpen({ owningStage: '03-test-case-reviewer' })[0].ruleId).toBe('LOCATOR_NOT_FOUND');
    expect(store.listOpen({ owningStage: '03-test-case-reviewer' })).toEqual([
      expect.objectContaining({ tcKey: 'TC-001', kind: 'LOCATOR', requirementRef: 'AC-2', context: expect.objectContaining({ stepIndex: 2 }) }),
    ]);
    expect(store.listOpen({ owningStage: 'ENVIRONMENT' })).toHaveLength(1);

    const rerun = writeBackClarifications(store, [{
      tcKey: 'TC-001', status: 'NEEDS_CONTEXT', missing: [{ kind: 'LOCATOR', detail: 'Step 2: Element popup is not present in state start.' }],
    } as any], [testCase('TC-001')]);
    expect(rerun).toEqual({
      raised: 1, environment: 0, resolved: 1, manual: 0, notes: 0,
    });
    expect(store.listOpen({ owningStage: '03-test-case-reviewer' })).toHaveLength(1);
    expect(store.listOpen({ owningStage: '04-test-data-generator' })).toEqual([]);

    expect(writeBackClarifications(store, [{ tcKey: 'TC-001', status: 'GENERATED' } as any], [testCase('TC-001')]).resolved).toBe(1);
    expect(store.listOpen({ tcKeys: ['TC-001'] })).toEqual([]);
  });

  it('stamps a test case question with the content hash of the test case, so Agent 03 applies the answer to that content only', () => {
    const store = new ClarificationStore(project, 'run-5');
    const results: any[] = [{
      tcKey: 'TC-040', status: 'NEEDS_CONTEXT', missing: [{ kind: 'LOCATOR', detail: 'Step 1: Element dialog is not present in state start.' }, { ...baseUrlGap, detail: 'Environment variable X_BASE_URL is not set.', subject: 'X_BASE_URL' }],
    }];
    writeBackClarifications(store, results, [{ ...testCase('TC-040'), hash: 'h40' }]);
    const [question] = store.listOpen({ tcKeys: ['TC-040'] });
    expect(question.subjectHash).toBe('h40');
    // A project-wide question is about the environment, not about one test case's content
    const environment = store.listOpen({ owningStage: 'ENVIRONMENT' }).find((c) => String(c.context?.detail || '').includes('X_BASE_URL'));
    expect(environment?.subjectHash).toBeUndefined();
  });

  it('groups the gate summary: generated, routed manual with reasons, auto-fixes, open questions by rule', () => {
    const store = new ClarificationStore(project, 'run-6');
    const results: any[] = [
      { tcKey: 'TC-050', status: 'GENERATED' },
      { tcKey: 'TC-051', status: 'MANUAL', reason: 'Needs NETWORK_SIMULATE', missing: [{ kind: 'UNASSERTABLE', ruleId: 'CAPABILITY_UNSUPPORTED', detail: 'Needs NETWORK_SIMULATE' }] },
      { tcKey: 'TC-052', status: 'NEEDS_CONTEXT', missing: [{ kind: 'LOCATOR', ruleId: 'LOCATOR_NOT_FOUND', detail: 'Step 1: Element x is not present in state start.' }] },
      { tcKey: 'TC-053', status: 'NEEDS_CONTEXT', missing: [{ kind: 'LOCATOR', ruleId: 'LOCATOR_NOT_FOUND', detail: 'Step 1: Element y is not present in state start.' }, { kind: 'DATA', ruleId: 'DATA_VALUE_MISSING', stepIndex: 2, detail: 'Step 2: {{code}} has no value.' }] },
    ];
    writeBackClarifications(store, results, [testCase('TC-050'), testCase('TC-051'), testCase('TC-052'), testCase('TC-053')]);
    const output: any = { projectSlug: 'p', sourceReviewId: 'r', specFiles: [], pomFiles: [], k6Files: [], pageMapFiles: [], testCases: results, warnings: [] };
    const byRule = openQuestionsByRule(results);
    expect([...byRule.keys()]).toEqual(['DATA_VALUE_MISSING', 'LOCATOR_NOT_FOUND']);
    expect(byRule.get('LOCATOR_NOT_FOUND')).toEqual([expect.stringMatching(/^TC-052 \(.+\)$/), expect.stringMatching(/^TC-053 \(.+\)$/)]);
    expect(openQuestionCount(results)).toBe(3);
    const lines = gateSummaryLines(output, ['[AUTO-FIXED round 1] {{invalidPassword}} auto-generated by the test data policy for TC-006; regenerated']);
    expect(lines[0]).toBe('Generated (1): TC-050');
    expect(lines.slice(1, 3)).toEqual(['Routed manual (1):', '  TC-051 — Needs NETWORK_SIMULATE']);
    expect(lines.slice(3, 5)).toEqual(['Auto-fixed and regenerated (1):', '  [AUTO-FIXED round 1] {{invalidPassword}} auto-generated by the test data policy for TC-006; regenerated']);
    expect(lines[5]).toBe('Open questions (3), by rule:');
    expect(lines[6]).toMatch(/^  DATA_VALUE_MISSING → TC-053 \(.+\)$/);
    expect(lines[7]).toMatch(/^  LOCATOR_NOT_FOUND → TC-052 \(.+\), TC-053 \(.+\)$/);
    expect(lines).toHaveLength(8);
  });

  it('puts the fix hint into the clarification context', () => {
    const store = new ClarificationStore(project, 'run-2');
    const fixHint = { kind: 'DATA', binding: '{{invalidPassword}}', generatable: true, source: 'agent04' };
    const results: any[] = [{
      tcKey: 'TC-010', status: 'NEEDS_CONTEXT', missing: [{ kind: 'DATA', ruleId: 'DATA_VALUE_MISSING', stepIndex: 2, detail: 'Step 2: {{invalidPassword}} has no value.', fixHint }],
    }];
    writeBackClarifications(store, results, [testCase('TC-010')]);
    const [open] = store.listOpen({ tcKeys: ['TC-010'] });
    expect(open.context.fixHint).toEqual(fixHint);
  });

  it('marks the clarification of a MANUAL test case manual at once, so Agent 03 holds it without a human answer', () => {
    const store = new ClarificationStore(project, 'run-3');
    const results: any[] = [{
      tcKey: 'TC-020',
      status: 'MANUAL',
      reason: 'Needs NETWORK_SIMULATE: a generated test never mocks a gateway',
      capabilities: ['UI_DOM', 'NETWORK_SIMULATE'],
      missing: [{ kind: 'UNASSERTABLE', ruleId: 'CAPABILITY_UNSUPPORTED', detail: 'Needs NETWORK_SIMULATE: a generated test never mocks a gateway' }],
    }];
    const summary = writeBackClarifications(store, results, [testCase('TC-020')]);
    expect(summary.manual).toBe(1);
    expect(store.listOpen({ tcKeys: ['TC-020'] })).toEqual([]);
    const [decided] = store.list({ tcKeys: ['TC-020'] });
    expect(decided.status).toBe('MANUAL');
    expect(decided.ruleId).toBe('CAPABILITY_UNSUPPORTED');
    expect(decided.context.lane).toBe('MANUAL');
  });

  it('raises a non-blocking note for a divergence or an unasserted clause of a generated test', () => {
    const store = new ClarificationStore(project, 'run-4');
    const tc = { ...testCase('TC-030'), steps: [{ index: 2, expected: ['The "Logout" button is displayed'] }] } as any;
    const results: any[] = [{
      tcKey: 'TC-030',
      status: 'GENERATED',
      applicationDifferences: [{
        featureId: 'F-01', userStoryId: 'US-01', criterionRef: 'AC-2', criterionText: 'Step 2: The "Logout" button is displayed', requirementText: 'Logout', status: 'CLOSEST', closest: 'Log out', page: 'step 2 of TC-030',
      }],
      unasserted: [{ stepIndex: 2, clause: 'the field shakes', reason: 'no member shows it' }],
    }];
    const summary = writeBackClarifications(store, results, [tc]);
    expect(summary.notes).toBe(2);
    const open = store.listOpen({ tcKeys: ['TC-030'] });
    expect(open.map((c) => c.ruleId).sort()).toEqual(['APPLICATION_DIVERGENCE', 'PARTIAL_LINE_UNASSERTED']);
    expect(open.find((c) => c.ruleId === 'APPLICATION_DIVERGENCE')?.context.subject).toBe('The "Logout" button is displayed');
  });
});

describe('Agent 05 clarification write-back on a scoped run', () => {
  /** A store that only records what it is asked to resolve. */
  const recordingStore = () => {
    const calls: string[] = [];
    const store: any = {
      raise: () => ({ id: 'c1', dedupeKey: 'k1' }),
      resolveMissing: ({ tcKey }: { tcKey: string }) => { calls.push(`missing:${tcKey}`); return 0; },
      resolveRule: ({ ruleId }: { ruleId: string }) => { calls.push(`rule:${ruleId}`); return 0; },
    };
    return { store, calls };
  };
  const results: any[] = [{ tcKey: 'TC-001', status: 'GENERATED' }];

  it('leaves the interruptions of the test cases it did not execute open, and closes them on a full run', () => {
    const scoped = recordingStore();
    writeBackClarifications(scoped.store, results, [], { scoped: true });
    expect(scoped.calls).toEqual(['missing:TC-001']);

    const full = recordingStore();
    writeBackClarifications(full.store, results, []);
    expect(full.calls).toEqual(['missing:TC-001', 'rule:DISCOVERY_INTERRUPTED']);
  });
});
