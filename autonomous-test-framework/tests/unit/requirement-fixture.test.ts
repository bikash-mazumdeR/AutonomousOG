/**
 * @fileoverview Each requirement has a fixture file of its own. Generating one requirement must never change a value
 * another requirement's approved tests read.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { projectPaths, requirementFixtureFile } from '../../core/aut/projectPaths';
import { writeRequirementFixture } from '../../core/state-manager/FixtureSync';

describe('Fixtures — one file per requirement', () => {
  let dir: string;
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf-8'));

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-req-fixture-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('names the file after the requirement, beside the project fixture', () => {
    const paths = projectPaths('Sample App');
    expect(path.dirname(requirementFixtureFile(paths, 'lead-management'))).toBe(paths.fixturesDir);
    expect(path.basename(requirementFixtureFile(paths, 'lead-management'))).toBe('lead-management.data.json');
    expect(path.basename(requirementFixtureFile(paths, 'Lead Management!'))).toBe('lead-management.data.json');
    expect(requirementFixtureFile(paths, 'profile')).not.toBe(paths.fixtureFile);
  });

  it('keeps two requirements that use the same placeholder name apart, and leaves the shared file alone', () => {
    const shared = path.join(dir, 'test-data.json');
    fs.writeFileSync(shared, JSON.stringify({ popupMessage: 'Signed out' }));
    const logout = path.join(dir, 'logout.data.json');
    const leads = path.join(dir, 'leads.data.json');

    writeRequirementFixture(logout, { popupMessage: 'Signed out' }, shared);
    writeRequirementFixture(leads, { popupMessage: 'Lead added' }, shared);

    expect(read(logout).popupMessage).toBe('Signed out');
    expect(read(leads).popupMessage).toBe('Lead added');
    expect(read(shared)).toEqual({ popupMessage: 'Signed out' });
  });

  it('starts a requirement\'s file from the shared one, so tests carried over from before still find their values', () => {
    const shared = path.join(dir, 'test-data.json');
    fs.writeFileSync(shared, JSON.stringify({ updatedName: 'Old Name', invalidEmail: 'not-an-email' }));
    const profile = path.join(dir, 'profile.data.json');

    expect(writeRequirementFixture(profile, { updatedName: 'New Name' }, shared)).toEqual({ invalidEmail: 'not-an-email', updatedName: 'New Name' });
    // Once the requirement has its own file, the shared one is no longer consulted
    fs.writeFileSync(shared, JSON.stringify({ invalidEmail: 'changed-elsewhere', another: 'x' }));
    expect(writeRequirementFixture(profile, { phone: '123' }, shared)).toEqual({ invalidEmail: 'not-an-email', phone: '123', updatedName: 'New Name' });
  });

  it('writes its keys in a stable order, and leaves no partial file behind', () => {
    const file = path.join(dir, 'login.data.json');
    writeRequirementFixture(file, { zeta: 1, invalidEmail: 'not-an-email', alpha: 2 });
    expect(Object.keys(read(file))).toEqual(['alpha', 'invalidEmail', 'zeta']);
    expect(fs.readdirSync(dir)).toEqual(['login.data.json']);
  });
});
