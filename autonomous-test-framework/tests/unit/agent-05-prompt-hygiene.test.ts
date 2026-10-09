/**
 * @fileoverview Agent 05 prompt hygiene: every output names the prompt that produced it, project notes stay valid for
 * every requirement, and identical test cases are flagged when they end differently.
 */

import * as fs from 'fs';
import * as path from 'path';
import {
  loadDiscoveryPrompt, loadGenerationPrompt, promptVersion,
} from '../../agents/05-playwright-script-generator/sub-agents/shared/generation-utils';
import { inconsistentTwinWarnings } from '../../agents/05-playwright-script-generator/output/consistency';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { SUPPORTED_CAPABILITIES, UNSUPPORTED_CAPABILITIES } from '../../agents/05-playwright-script-generator/capabilities';
import { CAPABILITY_HELPERS } from '../../agents/05-playwright-script-generator/constants';

const PROJECTS = path.resolve(__dirname, '../../projects');

describe('Agent 05 prompt versions', () => {
  it('reads the skill version and fingerprints the whole prompt, so any edit is visible', () => {
    const prompt = loadGenerationPrompt('UI', null);
    const version = promptVersion(prompt);
    expect(version.skillVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(version.fingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(promptVersion(prompt).fingerprint).toBe(version.fingerprint);
    expect(promptVersion(`${prompt}\nA project note.`).fingerprint).not.toBe(version.fingerprint);
    expect(promptVersion(loadDiscoveryPrompt(null)).skillVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('reports a prompt without a declared version as unversioned', () => {
    expect(promptVersion('no version here').skillVersion).toBeNull();
  });
});

describe('Agent 05 capability claims', () => {
  const prompt = loadGenerationPrompt('UI', null);

  it('names every capability the harness claims to support in the skills, so the claim stays honest', () => {
    for (const capability of SUPPORTED_CAPABILITIES.keys()) expect(prompt).toContain(capability);
  });

  it('names every capability helper of the validator allow-list', () => {
    for (const helper of Object.keys(CAPABILITY_HELPERS)) expect(prompt).toContain(helper);
  });

  it('tells the model that mocking is never done and that the unsupported capabilities never reach it', () => {
    expect(prompt).toMatch(/page\.route.*or any mocking/);
    for (const capability of UNSUPPORTED_CAPABILITIES) expect(prompt).toContain(capability);
    expect(prompt).not.toMatch(/simulateGateway|holdGateway|simulateOffline|delayGateway/);
  });
});

describe('Agent 05 project notes', () => {
  const notes = fs.existsSync(PROJECTS)
    ? fs.readdirSync(PROJECTS).flatMap((project) => {
      const dir = path.join(PROJECTS, project, 'learnings');
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => /^agent05-/.test(file)).map((file) => path.join(dir, file)) : [];
    })
    : [];

  it('never name a test case key: keys restart for every requirement, and the notes are read for all of them', () => {
    const offenders = notes.filter((file) => /\bTC-\d+/.test(fs.readFileSync(file, 'utf-8')));
    expect(offenders.map((file) => path.relative(PROJECTS, file))).toEqual([]);
  });
});

describe('Agent 05 identical test cases', () => {
  const tc = (tcKey: string, data: string, expected = 'The error "Login failed" is displayed'): AutomationTestCase => ({
    tcKey,
    title: tcKey,
    type: 'Negative',
    priority: 'High',
    labels: [],
    featureId: 'F-01',
    userStoryId: 'US-01',
    requirementRefs: [],
    objective: '',
    precondition: '',
    steps: [{
      index: 1, keyword: 'When', action: `the user signs in with ${data}`, expected: [expected], testData: '', data: [],
    }],
  });

  it('warns when test cases that differ only in their data end differently', () => {
    const warnings = inconsistentTwinWarnings(
      [tc('TC-006', '{{invalidEmail}} and {{validPassword}}'), tc('TC-007', '{{validEmail}} and {{invalidPassword}}'), tc('TC-009', 'nothing', 'The form is shown')],
      [{ tcKey: 'TC-006', status: 'GENERATED' }, { tcKey: 'TC-007', status: 'NEEDS_CONTEXT' }, { tcKey: 'TC-009', status: 'NEEDS_CONTEXT' }],
    );
    expect(warnings).toEqual([expect.stringMatching(/^TC-006 GENERATED, TC-007 NEEDS_CONTEXT: these test cases have the same steps/)]);
  });

  it('stays quiet when twins agree, and ignores excluded test cases', () => {
    const cases = [tc('TC-006', '{{a}}'), tc('TC-007', '{{b}}'), tc('TC-008', '{{c}}')];
    expect(inconsistentTwinWarnings(cases, [
      { tcKey: 'TC-006', status: 'GENERATED' }, { tcKey: 'TC-007', status: 'GENERATED' }, { tcKey: 'TC-008', status: 'EXCLUDED' },
    ])).toEqual([]);
  });
});
