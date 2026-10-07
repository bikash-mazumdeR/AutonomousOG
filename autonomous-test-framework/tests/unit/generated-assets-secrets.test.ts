/**
 * @fileoverview Generated feature files, specs, page objects and fixtures are committed, so they must hold no secret:
 * a credential belongs in the environment and appears in a test as a {{placeholder}} or an environment read.
 * Application-agnostic: every project on disk is scanned for the values of the secrets its profile declares.
 *
 * The check compares against the values the environment holds at the time. Where no credential is set (a CI job
 * without them) there is nothing to compare, and the second test says so instead of passing silently.
 */

import * as fs from 'fs';
import * as path from 'path';
import { allProjectSecrets } from '../../core/aut/knownSecrets';

const PROJECTS_DIR = path.resolve(__dirname, '../projects');
const SCANNED = /\.(feature|ts|json|js)$/;

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

const relative = (file: string) => path.relative(PROJECTS_DIR, file).split(path.sep).join('/');

describe('Generated project files hold no declared secret', () => {
  const secrets = allProjectSecrets(process.env).map((secret) => secret.value);
  const scanned = filesUnder(PROJECTS_DIR).filter((file) => SCANNED.test(file));

  it('contains no value of a secret the environment holds', () => {
    const found = scanned.filter((file) => {
      const text = fs.readFileSync(file, 'utf-8');
      return secrets.some((value) => text.includes(value));
    }).map(relative);
    // File names only: the values themselves are what must not be repeated
    expect(found).toEqual([]);
  });

  it('states how much it could check', () => {
    // eslint-disable-next-line no-console -- the reader of a green run should know when the scan had nothing to compare
    if (secrets.length === 0) console.warn('No declared secret is set in this environment: the secret scan compared nothing.');
    expect(secrets.every((value) => typeof value === 'string' && value.length > 0)).toBe(true);
  });
});
