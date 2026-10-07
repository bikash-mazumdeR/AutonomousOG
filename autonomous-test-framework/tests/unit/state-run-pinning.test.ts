/**
 * @fileoverview A process works on one run. Once it has pinned its run, a run that another process opens for the same
 * project must not redirect its reads and writes.
 */

import { StateManager } from '../../core/state-manager/StateManager';

const project = `test-unit-pin-${Date.now()}`;
const pause = () => new Promise((resolve) => { setTimeout(resolve, 15); });

describe('StateManager — a process stays on the run it pinned', () => {
  it('keeps reading and writing its own run after another process opens a newer one', async () => {
    const agent = new StateManager();
    await agent.initialize(project);
    const ownRun = await agent.pinRun();
    await agent.setPipelineArtifact('requirements', 'first requirement');

    await pause();
    const other = new StateManager();
    const newer = await other.startNewRun(project);
    await other.pinRun(newer.runId);
    expect(newer.runId).not.toBe(ownRun);

    // The pinned process is not moved to the newer run
    expect(await agent.get('runId')).toBe(ownRun);
    await agent.setPipelineArtifact('testData', { written: 'by the first process' });
    expect(await agent.getPipelineArtifact('requirements')).toBe('first requirement');

    // Nothing it wrote landed in the other process's run
    expect(await other.getPipelineArtifact('testData')).toBeNull();
    // A process that pinned nothing follows the most recently active run, as before: here, the one just written to
    const follower = new StateManager();
    await follower.initialize(project);
    expect(await follower.get('runId')).toBe(ownRun);
  });

  it('moves the pin when the pinned process itself starts a new run', async () => {
    const agent = new StateManager();
    await agent.initialize(project);
    const before = await agent.pinRun();
    await pause();
    const fresh = await agent.startNewRun(project);
    expect(fresh.runId).not.toBe(before);
    expect(await agent.get('runId')).toBe(fresh.runId);
  });

  it('opens a named earlier run, and refuses one that does not exist', async () => {
    const first = new StateManager();
    await first.initialize(project);
    const firstRun = await first.pinRun();
    await first.setPipelineArtifact('requirements', 'kept in the first run');
    await pause();
    await new StateManager().startNewRun(project);

    const reopened = new StateManager();
    await reopened.initialize(project);
    expect(await reopened.pinRun(firstRun)).toBe(firstRun);
    expect(await reopened.getPipelineArtifact('requirements')).toBe('kept in the first run');
    await expect(reopened.pinRun('run-that-never-was')).rejects.toThrow(/no run/i);
  });
});
