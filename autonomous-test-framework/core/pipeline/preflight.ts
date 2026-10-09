'use strict';

/**
 * @fileoverview Pipeline preflight: the checks every stage depends on, run before any of them starts, so a project
 * never gets analysed, generated or reviewed against a profile that does not exist, a base URL with a path in it,
 * or credentials nobody set. Called by the orchestrator, each agent's CLI, the UI run routes and `validate --project`.
 *
 *  - the AUT profile loads, or is scaffolded from the environment and the requirement (core/aut/profileBootstrap)
 *  - the profile's own base URL variable is set and is an origin (no silent AUT_BASE_URL fallback)
 *  - form auth has every credential variable set; secrets variables are set (warning)
 *  - unknown and deprecated profile fields are reported; the application answers a HEAD request (optional, warning)
 *
 * What cannot be inferred is returned as ENVIRONMENT questions for the Agent 01 gate. `--skip-preflight` is the escape hatch.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import { AutProfile, ResolvedAutProfile, validateAutProfile } from '../aut/AutProfile';
import { baseUrlProblem } from '../aut/autBaseUrl';
import { projectPaths } from '../aut/projectPaths';
import { GENERATED_BY_FIELD, ProfileQuestion, scaffoldProfile } from '../aut/profileBootstrap';
import { OWNING_STAGE } from '../readiness/ownership';
import { READINESS_RULE } from '../readiness/readinessConstants';
import { ClarificationRequest } from '../clarifications/ClarificationStore';

/** CLI flag that skips the preflight. */
export const SKIP_PREFLIGHT_FLAG = '--skip-preflight';

/** Default budget for the optional reachability check. */
export const REACHABILITY_TIMEOUT_MS = 5000;

/** What the preflight may be asked to do. */
export interface PreflightOptions {
  projectId: string;
  /** The requirement document, when known: improves a scaffolded profile's entry path and storage keys. */
  requirementText?: string;
  env?: NodeJS.ProcessEnv;
  /** Scaffold a missing profile (default true); false reports the missing profile as an error. */
  allowScaffold?: boolean;
  /** Send a HEAD request to the base URL (default false); failure is a warning. */
  checkReachable?: boolean;
  /** Where the profile lives (tests); defaults to projects/<slug>/aut-profile.json. */
  profileFile?: string;
  reachabilityTimeoutMs?: number;
}

/** The preflight's verdict. */
export interface PreflightReport {
  ok: boolean;
  projectId: string;
  profileFile: string;
  errors: string[];
  warnings: string[];
  /** Set when the profile was created by this run. */
  scaffolded?: boolean;
  profile?: ResolvedAutProfile;
  /** Open questions about the environment, raised at the Agent 01 gate. */
  questions: ClarificationRequest[];
}

/** Fields the profile schema knows, per object; anything else is a typo or a field nothing reads. */
export const KNOWN_PROFILE_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  root: ['projectId', 'displayName', 'shortName', 'sharedSignIn', 'baseUrlEnv', 'testIdAttribute', 'browsers', 'discovery', 'auth', 'storageKeys', 'secretsEnvVars', 'api', 'performance', 'couplingGuardTokens', GENERATED_BY_FIELD],
  discovery: ['entryPaths', 'maxDepth', 'dynamicIdPatterns', 'executeTestSteps', 'extraLocators', 'survey'],
  'discovery.survey': ['enabled', 'open', 'openDeclared'],
  auth: ['strategy', 'credentialEnvVars', 'loginStateDescription', 'credentialStorage', 'allowInvalidSignIns'],
  api: ['basePathEnv', 'authHeaderEnv'],
  performance: ['thresholdEnv'],
});

/**
 * Profile fields that once meant something and are read by nothing now, with what replaced them. Empty at present:
 * `auth.loginStateDescription` is read again (the discovery planner's and generation's auth notes) and
 * `discovery.survey.openDeclared` is read by the survey, so neither belongs here.
 */
export const DEPRECATED_FIELDS: Readonly<Record<string, string>> = Object.freeze({});

interface LoadedProfile {
  raw: any;
  profile?: ResolvedAutProfile;
  errors: string[];
}

function loadProfileFile(file: string, projectId: string, env: NodeJS.ProcessEnv): LoadedProfile {
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (error: any) {
    return { raw: null, errors: [`AUT profile ${file} is not valid JSON: ${error.message}`] };
  }
  const errors = validateAutProfile(raw).map((issue) => `Invalid AUT profile ${file}: ${issue}`);
  if (errors.length > 0) return { raw, errors };
  const value = raw.baseUrlEnv ? String(env[raw.baseUrlEnv] || '').trim() : '';
  const profile: ResolvedAutProfile = { ...(raw as AutProfile), slug: projectPaths(projectId).slug, baseURL: value || null };
  return { raw, profile, errors: [] };
}

/** Fields the schema does not know, as "discovery.survey.foo". */
export function unknownProfileFields(raw: any): string[] {
  const unknown: string[] = [];
  const check = (object: any, scope: string, prefix: string) => {
    if (!object || typeof object !== 'object' || Array.isArray(object)) return;
    const known = KNOWN_PROFILE_KEYS[scope] || [];
    Object.keys(object).filter((key) => !known.includes(key)).forEach((key) => unknown.push(`${prefix}${key}`));
  };
  check(raw, 'root', '');
  check(raw?.discovery, 'discovery', 'discovery.');
  check(raw?.discovery?.survey, 'discovery.survey', 'discovery.survey.');
  check(raw?.auth, 'auth', 'auth.');
  check(raw?.api, 'api', 'api.');
  check(raw?.performance, 'performance', 'performance.');
  return unknown;
}

function deprecatedFieldWarnings(raw: any): string[] {
  return Object.entries(DEPRECATED_FIELDS)
    .filter(([field]) => field.split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), raw) !== undefined)
    .map(([field, replacement]) => `AUT profile field ${field} is deprecated: ${replacement}`);
}

const isSet = (env: NodeJS.ProcessEnv, name: string): boolean => Boolean(env[name] && String(env[name]).trim());

/** The base URL rule: the profile's own variable, set, and an origin. */
function baseUrlErrors(profile: ResolvedAutProfile, env: NodeJS.ProcessEnv): string[] {
  const value = String(env[profile.baseUrlEnv] || '').trim();
  if (!value) {
    return [`${profile.baseUrlEnv} is not set; the AUT profile names it as the base URL of ${profile.projectId}, and there is no fallback to another variable.`];
  }
  const problem = baseUrlProblem(value);
  return problem ? [`${profile.baseUrlEnv} ${problem}`] : [];
}

function credentialErrors(profile: ResolvedAutProfile, env: NodeJS.ProcessEnv): string[] {
  if (profile.auth.strategy !== 'form') return [];
  const names = Object.values(profile.auth.credentialEnvVars || {});
  if (names.length === 0) return ['auth.strategy is "form" but auth.credentialEnvVars names no environment variables for the test account.'];
  const unset = names.filter((name) => !isSet(env, name));
  return unset.length > 0 ? [`Credential variable(s) ${unset.join(', ')} (auth.credentialEnvVars) are not set; form sign-in cannot run.`] : [];
}

function secretWarnings(profile: ResolvedAutProfile, env: NodeJS.ProcessEnv): string[] {
  const unset = (profile.secretsEnvVars || []).filter((name) => !isSet(env, name));
  return unset.length > 0 ? [`Secret variable(s) ${unset.join(', ')} (secretsEnvVars) are not set; their values cannot be redacted or bound.`] : [];
}

function surveyWarnings(profile: ResolvedAutProfile): string[] {
  if (profile.discovery.survey?.enabled && (!profile.browsers || profile.browsers.length === 0)) {
    return ['discovery.survey is enabled but "browsers" is empty: the survey has no browser to open.'];
  }
  return [];
}

/**
 * Sends a HEAD request to the base URL; any status is "reachable", only a connection failure or a timeout is not.
 * @param {string} baseURL
 * @param {number} timeoutMs
 * @returns {Promise<string | null>} The problem, or null when reachable
 */
export function checkReachability(baseURL: string, timeoutMs: number = REACHABILITY_TIMEOUT_MS): Promise<string | null> {
  return new Promise((resolve) => {
    let url: URL;
    try {
      url = new URL(baseURL);
    } catch {
      resolve('is not a valid URL');
      return;
    }
    const client = url.protocol === 'https:' ? https : http;
    const request = client.request(url, { method: 'HEAD', timeout: timeoutMs }, (response) => {
      response.resume();
      resolve(null);
    });
    request.on('timeout', () => {
      request.destroy();
      resolve(`did not answer a HEAD request within ${timeoutMs} ms`);
    });
    request.on('error', (error: Error) => resolve(`did not answer a HEAD request: ${error.message}`));
    request.end();
  });
}

/** A scaffold question as a clarification request owned by the environment, raised at the Agent 01 gate. */
function toClarification(question: ProfileQuestion, projectId: string): ClarificationRequest {
  return {
    sourceStage: OWNING_STAGE.REQUIREMENTS,
    owningStage: OWNING_STAGE.ENVIRONMENT,
    kind: question.field === 'baseUrlEnv' ? 'AUT_UNREACHABLE' : 'AUTH',
    ruleId: READINESS_RULE.PROFILE_FIELD,
    subject: question.field,
    question: question.question,
    context: { detail: question.detail, field: question.field, projectId },
  };
}

/**
 * Runs every preflight check for a project.
 * @param {PreflightOptions} options
 * @returns {Promise<PreflightReport>}
 */
export async function runPreflight(options: PreflightOptions): Promise<PreflightReport> {
  const env = options.env || process.env;
  const profileFile = options.profileFile || projectPaths(options.projectId).profileFile;
  const report: PreflightReport = {
    ok: true, projectId: options.projectId, profileFile, errors: [], warnings: [], questions: [],
  };
  if (!fs.existsSync(profileFile)) {
    if (options.allowScaffold === false) {
      report.errors.push(`No AUT profile for project "${options.projectId}": create ${profileFile} (see core/aut/AutProfile.ts).`);
      return finish(report);
    }
    const scaffold = scaffoldProfile({ projectId: options.projectId, requirementText: options.requirementText, env, profileFile });
    report.scaffolded = scaffold.written;
    report.warnings.push(`No AUT profile for "${options.projectId}" — scaffolded ${profileFile} from the environment and the requirement; review it before relying on it.`);
    report.questions.push(...scaffold.questions.map((question) => toClarification(question, options.projectId)));
  }
  const loaded = loadProfileFile(profileFile, options.projectId, env);
  report.errors.push(...loaded.errors);
  if (!loaded.profile) return finish(report);
  report.profile = loaded.profile;
  report.warnings.push(
    ...unknownProfileFields(loaded.raw).map((field) => `AUT profile field "${field}" is not known to the schema and is read by nothing; check the spelling.`),
    ...deprecatedFieldWarnings(loaded.raw),
    ...secretWarnings(loaded.profile, env),
    ...surveyWarnings(loaded.profile),
  );
  report.errors.push(...baseUrlErrors(loaded.profile, env), ...credentialErrors(loaded.profile, env));
  if (options.checkReachable && loaded.profile.baseURL && report.errors.length === 0) {
    const problem = await checkReachability(loaded.profile.baseURL, options.reachabilityTimeoutMs);
    if (problem) report.warnings.push(`${loaded.profile.baseUrlEnv} (${loaded.profile.baseURL}) ${problem}.`);
  }
  return finish(report);
}

function finish(report: PreflightReport): PreflightReport {
  report.ok = report.errors.length === 0;
  return report;
}

/**
 * The report as a terminal banner.
 * @param {PreflightReport} report
 * @returns {string}
 */
export function formatPreflight(report: PreflightReport): string {
  const lines = [
    `Preflight for project "${report.projectId}" — ${report.ok ? 'OK' : 'FAILED'} (profile: ${report.profileFile})`,
    ...report.errors.map((error) => `  [x] ${error}`),
    ...report.warnings.map((warning) => `  [!] ${warning}`),
    ...report.questions.map((question) => `  [?] ${question.question}`),
  ];
  if (!report.ok) lines.push(`  Fix the errors above, or pass ${SKIP_PREFLIGHT_FLAG} to run anyway.`);
  return lines.join('\n');
}

/**
 * Whether the command line asks to skip the preflight.
 * @param {string[]} argv
 * @returns {boolean}
 */
export function hasSkipPreflight(argv: readonly string[] = process.argv.slice(2)): boolean {
  return argv.some((arg) => arg === SKIP_PREFLIGHT_FLAG || arg === `${SKIP_PREFLIGHT_FLAG}=true`);
}

/**
 * Runs the preflight for an agent CLI: prints the banner and, unless the command line skips the preflight, exits with
 * code 1 when a check fails. Warnings never stop a run.
 * @param {string} projectId
 * @param {Partial<PreflightOptions>} [options]
 * @param {string[]} [argv]
 * @returns {Promise<PreflightReport>}
 */
export async function assertPreflight(projectId: string, options: Partial<PreflightOptions> = {}, argv: readonly string[] = process.argv.slice(2)): Promise<PreflightReport> {
  const report = await runPreflight({ ...options, projectId });
  if (report.errors.length + report.warnings.length + report.questions.length > 0 || report.scaffolded) console.log(formatPreflight(report));
  if (!report.ok && !hasSkipPreflight(argv)) process.exit(1);
  if (!report.ok) console.log(`Preflight failures ignored (${SKIP_PREFLIGHT_FLAG}).`);
  return report;
}

/**
 * The requirement text behind a CLI --requirements argument when it names a readable file; undefined otherwise. Lets
 * the preflight scaffold a better profile without duplicating the agent's own resolution of the argument.
 * @param {unknown} argument
 * @returns {string | undefined}
 */
export function requirementTextOf(argument: unknown): string | undefined {
  if (typeof argument !== 'string' || !argument.trim()) return undefined;
  try {
    return fs.existsSync(argument) && fs.statSync(argument).isFile() ? fs.readFileSync(argument, 'utf-8') : undefined;
  } catch {
    return undefined;
  }
}
