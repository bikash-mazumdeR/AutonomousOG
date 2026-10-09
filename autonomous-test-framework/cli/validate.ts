import dotenv from 'dotenv';

import chalk from 'chalk';
import fs from 'fs';
import path from 'path';
import { formatPreflight, runPreflight } from '../core/pipeline/preflight';

dotenv.config();

/** `--project=<name>` (or `--project <name>`) on the command line, when given. */
function projectArgument(argv: string[]): string | undefined {
  const index = argv.findIndex((arg) => arg === '--project' || arg.startsWith('--project='));
  if (index === -1) return undefined;
  const inline = argv[index].split('=')[1];
  return (inline !== undefined ? inline : argv[index + 1] || '').trim() || undefined;
}

/**
 * Runs the same preflight every stage runs for a project: profile present (or scaffolded), base URL an origin,
 * credential and secret variables set, no unknown profile fields, the application reachable.
 * @param {string} projectId
 * @returns {Promise<number>} Errors found
 */
async function validateProject(projectId: string): Promise<number> {
  console.log(chalk.white(`\n3. Checking project "${projectId}" (AUT profile, base URL, credentials, reachability):`));
  const report = await runPreflight({ projectId, checkReachable: true });
  const colour = report.ok ? chalk.green : chalk.red;
  console.log(colour(formatPreflight(report).split('\n').map((line) => `  ${line}`).join('\n')));
  return report.errors.length;
}

/**
 * Validates the framework setup: environment variables, directory layout and, with --project, the project's preflight.
 */
async function validate() {
  console.log(chalk.cyan.bold('\n🔍 ARIA FRAMEWORK VALIDATION'));

  let errors = 0;

  console.log(chalk.white('\n1. Checking Environment Variables:'));
  if (!process.env.AUT_BASE_URL) {
    console.log(chalk.yellow('  [!] AUT_BASE_URL is not set (fine when every project names its own base URL variable in its AUT profile)'));
  } else {
    console.log(chalk.green(`  [✔] AUT_BASE_URL is present (${process.env.AUT_BASE_URL})`));
  }

  const hasLlmKey = Boolean(
    process.env.AWS_BEARER_TOKEN_BEDROCK
    || process.env.GEMINI_API_KEY
    || (process.env.OPENAI_API_KEY && !process.env.OPENAI_API_KEY.includes('xxxxxxxx'))
    || (process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_API_KEY.includes('xxxxxxxx')),
  );

  if (!hasLlmKey) {
    console.log(chalk.red('  [✖] No valid LLM API key configured (AWS_BEARER_TOKEN_BEDROCK, GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY)'));
    errors++;
  } else {
    const activeProvider = ['AWS_BEARER_TOKEN_BEDROCK', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'].find((name) => process.env[name]);
    console.log(chalk.green(`  [✔] LLM API key is present (${activeProvider})`));
    if (process.env.AWS_BEARER_TOKEN_BEDROCK && (!process.env.AWS_REGION || !process.env.BEDROCK_MODEL_DEFAULT)) {
      console.log(chalk.yellow('  [!] Bedrock key is set but AWS_REGION or BEDROCK_MODEL_DEFAULT is missing (region defaults to us-east-1; agents without a model use the Gemini fallback)'));
    }
  }

  console.log(chalk.white('\n2. Checking Directory Structure:'));
  const dirs = ['agents', 'core', 'config', 'skills', 'tests'];
  dirs.forEach((dir) => {
    if (!fs.existsSync(path.resolve(__dirname, '..', dir))) {
      console.log(chalk.red(`  [✖] ${dir}/ directory is missing`));
      errors++;
    } else {
      console.log(chalk.green(`  [✔] ${dir}/ is present`));
    }
  });

  const projectId = projectArgument(process.argv.slice(2));
  if (projectId) errors += await validateProject(projectId);
  else console.log(chalk.gray('\n   (pass --project=<name> to run the project preflight: profile, base URL, credentials, reachability)'));

  if (errors > 0) {
    console.log(chalk.red.bold(`\n❌ Validation failed with ${errors} issues.\n`));
    process.exit(1);
  } else {
    console.log(chalk.green.bold('\n✅ All checks passed! ARIA is ready.\n'));
  }
}

validate().catch(console.error);
