/**
 * @fileoverview Unit tests for the pipeline preflight and the profile scaffold: a base URL with a path is refused with
 * the exact instruction, a missing profile is scaffolded from the environment and a synthetic requirement, unknown
 * profile fields and unset secrets are warned about, unset credential variables are errors.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  KNOWN_PROFILE_KEYS, formatPreflight, hasSkipPreflight, runPreflight, unknownProfileFields,
} from '../../core/pipeline/preflight';
import {
  envPrefixFor, inferEntryPath, inferProfile, inferStorageKeys, scaffoldProfile,
} from '../../core/aut/profileBootstrap';
import { validateAutProfile } from '../../core/aut/AutProfile';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-preflight-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const profileFile = (name: string) => path.join(tmp, name, 'aut-profile.json');

const REQUIREMENT = [
  '# Sign-in',
  'The user opens `/sign-in`, enters a work email and password and clicks "Sign in"; the dashboard at `/` opens.',
  "On success the token and user are stored in local storage under `access_token` and `current_user`; 'auth_expires_at' is written to local storage too.",
  'The settings page is at /settings and the profile page at /settings/profile.',
].join('\n');

function writeProfile(name: string, profile: Record<string, unknown>): string {
  const file = profileFile(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(profile), 'utf-8');
  return file;
}

const validProfile = (overrides: Record<string, unknown> = {}) => ({
  projectId: 'Sample App',
  displayName: 'Sample App',
  baseUrlEnv: 'SAMPLE_APP_BASE_URL',
  browsers: ['chromium'],
  discovery: { entryPaths: ['/sign-in'], maxDepth: 4, executeTestSteps: true, survey: { enabled: true } },
  auth: { strategy: 'form', credentialEnvVars: { validEmail: 'SAMPLE_APP_EMAIL', validPassword: 'SAMPLE_APP_PASSWORD' } },
  secretsEnvVars: ['SAMPLE_APP_EMAIL', 'SAMPLE_APP_PASSWORD'],
  couplingGuardTokens: ['sample-app'],
  ...overrides,
});

const env = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  SAMPLE_APP_BASE_URL: 'https://app.example.test', SAMPLE_APP_EMAIL: 'qa@example.test', SAMPLE_APP_PASSWORD: 'secret-value', ...overrides,
});

describe('Preflight — the base URL and credentials', () => {
  it('passes a complete project with no errors, warnings or questions', async () => {
    const report = await runPreflight({ projectId: 'Sample App', env: env(), profileFile: writeProfile('complete', validProfile()) });
    expect(report).toMatchObject({ ok: true, errors: [], warnings: [], questions: [] });
    expect(report.profile?.baseURL).toBe('https://app.example.test');
  });

  it('refuses a base URL with a path, naming the origin and where the path belongs', async () => {
    const report = await runPreflight({ projectId: 'Sample App', env: env({ SAMPLE_APP_BASE_URL: 'https://app.example.test/login' }), profileFile: writeProfile('path', validProfile()) });
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual(['SAMPLE_APP_BASE_URL must be an origin (https://app.example.test); put "/login" in discovery.entryPaths instead']);
    expect(formatPreflight(report)).toMatch(/FAILED[\s\S]*\[x\] SAMPLE_APP_BASE_URL must be an origin[\s\S]*--skip-preflight/);
  });

  it('refuses an unset base URL variable without falling back to AUT_BASE_URL', async () => {
    const report = await runPreflight({ projectId: 'Sample App', env: env({ SAMPLE_APP_BASE_URL: '', AUT_BASE_URL: 'https://other.example.test' }), profileFile: writeProfile('unset', validProfile()) });
    expect(report.errors).toEqual([expect.stringMatching(/^SAMPLE_APP_BASE_URL is not set; .* no fallback to another variable/)]);
  });

  it('refuses form auth whose credential variables are unset, and warns about unset secrets', async () => {
    const report = await runPreflight({ projectId: 'Sample App', env: env({ SAMPLE_APP_PASSWORD: '' }), profileFile: writeProfile('creds', validProfile()) });
    expect(report.errors).toEqual(['Credential variable(s) SAMPLE_APP_PASSWORD (auth.credentialEnvVars) are not set; form sign-in cannot run.']);
    expect(report.warnings).toEqual([expect.stringMatching(/^Secret variable\(s\) SAMPLE_APP_PASSWORD \(secretsEnvVars\) are not set/)]);
    const noVars = await runPreflight({ projectId: 'Sample App', env: env(), profileFile: writeProfile('novars', validProfile({ auth: { strategy: 'form' } })) });
    expect(noVars.errors).toEqual(['auth.strategy is "form" but auth.credentialEnvVars names no environment variables for the test account.']);
  });

  it('warns about fields the schema does not know, and allows the scaffold marker', async () => {
    const profile = validProfile({ discovery: { entryPaths: ['/'], maxDepth: 2, executeTestSteps: true, survey: { enabled: true, openAll: true } }, loginPath: '/login', _generatedBy: 'preflight 2026-10-09' });
    expect(unknownProfileFields(profile)).toEqual(['loginPath', 'discovery.survey.openAll']);
    const report = await runPreflight({ projectId: 'Sample App', env: env(), profileFile: writeProfile('unknown', profile) });
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([
      expect.stringMatching(/field "loginPath" is not known to the schema/),
      expect.stringMatching(/field "discovery.survey.openAll" is not known/),
    ]);
    expect(KNOWN_PROFILE_KEYS.auth).toContain('loginStateDescription');
    expect(KNOWN_PROFILE_KEYS.auth).toContain('allowInvalidSignIns');
  });

  it('reports an invalid profile and honours --skip-preflight on the command line', async () => {
    const report = await runPreflight({ projectId: 'Sample App', env: env(), profileFile: writeProfile('invalid', validProfile({ browsers: [] })) });
    expect(report.ok).toBe(false);
    expect(report.errors[0]).toMatch(/Invalid AUT profile .*browsers must be a non-empty subset/);
    expect(hasSkipPreflight(['--project=x', '--skip-preflight'])).toBe(true);
    expect(hasSkipPreflight(['--project=x'])).toBe(false);
  });
});

describe('Preflight — scaffolding a missing profile', () => {
  const scaffoldEnv: NodeJS.ProcessEnv = { NEW_SHOP_BASE_URL: 'https://shop.example.test', NEW_SHOP_EMAIL: 'qa@example.test', NEW_SHOP_PASSWORD: 'pw' };

  it('infers the variables, entry path and storage keys, and writes a valid profile with the generated-by marker', () => {
    expect(envPrefixFor('New Shop')).toBe('NEW_SHOP');
    expect(inferEntryPath(REQUIREMENT)).toBe('/sign-in');
    expect(inferEntryPath('Pages: /settings and /settings/profile, then /settings again.')).toBe('/settings');
    expect(inferEntryPath('No paths here.')).toBe('/');
    expect(inferStorageKeys(REQUIREMENT)).toEqual(['access_token', 'auth_expires_at', 'current_user']);

    const file = profileFile('scaffold');
    const result = scaffoldProfile({ projectId: 'New Shop', requirementText: REQUIREMENT, env: scaffoldEnv, profileFile: file, now: new Date('2026-10-09T00:00:00Z') });
    expect(result.written).toBe(true);
    expect(result.questions).toEqual([]);
    const written = JSON.parse(fs.readFileSync(file, 'utf-8'));
    expect(validateAutProfile(written)).toEqual([]);
    expect(written).toMatchObject({
      projectId: 'New Shop',
      baseUrlEnv: 'NEW_SHOP_BASE_URL',
      browsers: ['chromium'],
      discovery: { entryPaths: ['/sign-in'], maxDepth: 6, executeTestSteps: true, survey: { enabled: true } },
      auth: { strategy: 'form', credentialEnvVars: { validEmail: 'NEW_SHOP_EMAIL', validPassword: 'NEW_SHOP_PASSWORD' } },
      storageKeys: ['access_token', 'auth_expires_at', 'current_user'],
      secretsEnvVars: ['NEW_SHOP_EMAIL', 'NEW_SHOP_PASSWORD'],
      couplingGuardTokens: ['new-shop', 'shop.example.test'],
      _generatedBy: 'preflight 2026-10-09 — review before relying on it',
    });
    expect(scaffoldProfile({ projectId: 'New Shop', env: scaffoldEnv, profileFile: file }).written).toBe(false);
  });

  it('raises environment questions for what it cannot infer and uses the "none" strategy without sign-in wording', () => {
    const { profile, questions } = inferProfile({ projectId: 'Brochure Site', requirementText: 'The home page shows three tiles.', env: {} });
    expect(profile.auth).toEqual({ strategy: 'none' });
    expect(profile.baseUrlEnv).toBe('BROCHURE_SITE_BASE_URL');
    expect(questions.map((q) => q.field)).toEqual(['baseUrlEnv']);
    const signIn = inferProfile({ projectId: 'Brochure Site', requirementText: 'The user must log in with a password.', env: { AUT_BASE_URL: 'https://x.example.test' } });
    expect(signIn.profile.baseUrlEnv).toBe('AUT_BASE_URL');
    expect(signIn.questions.map((q) => q.field)).toEqual(['auth.credentialEnvVars']);
  });

  it('scaffolds through the preflight, then fails on what the scaffold could not supply', async () => {
    const file = profileFile('preflight-scaffold');
    const report = await runPreflight({ projectId: 'Brochure Site', requirementText: 'The user must log in with a password at /login.', env: {}, profileFile: file });
    expect(report.scaffolded).toBe(true);
    expect(fs.existsSync(file)).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual([
      expect.stringMatching(/^BROCHURE_SITE_BASE_URL is not set/),
      'auth.strategy is "form" but auth.credentialEnvVars names no environment variables for the test account.',
    ]);
    expect(report.warnings[0]).toMatch(/scaffolded .*aut-profile\.json from the environment and the requirement; review it/);
    expect(report.questions.map((q) => [q.owningStage, q.ruleId, q.subject])).toEqual([
      ['ENVIRONMENT', 'PROFILE_FIELD', 'baseUrlEnv'], ['ENVIRONMENT', 'PROFILE_FIELD', 'auth.credentialEnvVars'],
    ]);
    const refused = await runPreflight({ projectId: 'Nobody', env: {}, profileFile: profileFile('never'), allowScaffold: false });
    expect(refused.errors).toEqual([expect.stringMatching(/^No AUT profile for project "Nobody"/)]);
  });
});
