import { stateManager } from '../../core/state-manager/StateManager';

describe('StateManager', () => {
  const testProject = 'test-unit-' + Date.now();

  it('should initialize with default state for a new project', async () => {
    await stateManager.initialize(testProject);
    const state = await stateManager.getFullState();

    expect(state.projectId).toBe(testProject);
    expect(state.runId).toBeDefined();
    expect(state.globalStatus).toBe('IDLE');
    expect(state.stages['01-requirement-analyzer'].status).toBe('PENDING');
  });

  it('should generate a fresh runId and clear stage progress on resetForNewRun', async () => {
    await stateManager.initialize(testProject);
    const firstState = await stateManager.getFullState();

    await stateManager.markStageRunning('01-requirement-analyzer');
    await stateManager.markStageCompleted('01-requirement-analyzer', { test: true });
    const completedState = await stateManager.getFullState();
    expect(completedState.stages['01-requirement-analyzer'].status).toBe('COMPLETED');

    await new Promise((r) => setTimeout(r, 20));

    const freshState = await stateManager.resetForNewRun(testProject);

    expect(freshState.runId).not.toBe(firstState.runId);
    expect(freshState.stages['01-requirement-analyzer'].status).toBe('PENDING');
    expect(freshState.stages['01-requirement-analyzer'].output).toBeNull();
    expect(freshState.stages['01-requirement-analyzer'].attempts).toBe(0);
    expect(freshState.errors).toEqual([]);
    expect(freshState.warnings).toEqual([]);

    const current = await stateManager.getFullState();
    expect(current.runId).toBe(freshState.runId);
    expect(current.stages['01-requirement-analyzer'].status).toBe('PENDING');
  });

  it('takes the approval back when a stage runs again: new output is not approved because the old one was', async () => {
    const stage = '05-playwright-script-generator';
    const approvalOf = async () => (await stateManager.getFullState()).stages[stage].approval;
    await stateManager.initialize(testProject);
    await stateManager.markStageRunning(stage);
    await stateManager.markStageCompleted(stage, { run: 1 });
    await stateManager.markStageApproved(stage, 'looks right');
    expect(await approvalOf()).toBe('APPROVED');
    // The orchestrator records usage with a second completion after the gate: that must not undo the approval
    await stateManager.markStageCompleted(stage, { run: 1 }, { totalTokens: 10 });
    expect(await approvalOf()).toBe('APPROVED');

    await stateManager.markStageRunning(stage);
    expect(await approvalOf()).toBe('PENDING');
    await stateManager.markStageCompleted(stage, { run: 2 });
    const state = await stateManager.getFullState();
    expect(state.stages[stage]).toEqual(expect.objectContaining({ approval: 'PENDING', status: 'COMPLETED', output: { run: 2 } }));
    expect(state.stages[stage].approvedAt).toBeFalsy();
  });
});
