/**
 * @fileoverview Resets the pipeline for a new run.
 *
 * By default this destroys nothing: it opens a new, empty run for one project and leaves every earlier run, every
 * other project, the clarification answers, the vector memory and the reports where they are.
 *
 *   npm run pipeline:reset -- --project=<id>
 *
 * Wiping the state is a separate, explicit request. The state directory holds the only copy of every project's
 * approved test cases, review decisions and clarification answers, so the database is copied aside first:
 *
 *   npm run pipeline:reset -- --purge --yes
 */

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import { stateDir, statePath } from '../core/state-manager/statePaths';

/** @enum {string} What a reset invocation asks for. */
export const RESET_ACTION = Object.freeze({
  /** Nothing can be done with these arguments; say how the command is used. */
  USAGE: 'USAGE',
  /** Open a new run for one project. Destroys nothing. */
  NEW_RUN: 'NEW_RUN',
  /** Delete all state and reports of every project, after a backup. */
  PURGE: 'PURGE',
} as const);

export interface ResetPlan {
  action: typeof RESET_ACTION[keyof typeof RESET_ACTION];
  project?: string;
  /** Why the arguments were not enough. */
  problem?: string;
}

const USAGE = `
  npm run pipeline:reset -- --project=<id>     open a new, empty run for one project (nothing is deleted)
  npm run pipeline:reset -- --purge --yes      delete ALL state and reports of EVERY project (the database is backed up first)
`;

const DATABASE_FILE = 'pipeline-state.db';
const REPORTS_DIR = path.resolve(__dirname, '../reports');

/**
 * Decides what a reset invocation asks for. Deleting is never the default and never follows from a missing flag.
 * @param {string[]} argv - Command-line arguments after the script name
 * @returns {ResetPlan}
 */
export function planReset(argv: string[]): ResetPlan {
  const flags = new Set(argv.filter((arg) => arg.startsWith('--') && !arg.includes('=')));
  const project = (argv.find((arg) => arg.startsWith('--project=')) || '').slice('--project='.length).trim();
  if (flags.has('--purge')) {
    return flags.has('--yes')
      ? { action: RESET_ACTION.PURGE }
      : { action: RESET_ACTION.USAGE, problem: '--purge deletes the state of every project; add --yes to confirm.' };
  }
  if (project) return { action: RESET_ACTION.NEW_RUN, project };
  return { action: RESET_ACTION.USAGE, problem: 'Name the project to reset with --project=<id>.' };
}

/**
 * Copies the pipeline database out of the directory that is about to be deleted.
 * @returns {string | null} Where the copy is, or null when there was no database
 */
function backUpDatabase(): string | null {
  const database = statePath(DATABASE_FILE);
  if (!fs.existsSync(database)) return null;
  const backupDir = path.join(path.dirname(stateDir()), '.state-backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const target = path.join(backupDir, `pipeline-state-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  fs.copyFileSync(database, target);
  return target;
}

function purge(): void {
  const backup = backUpDatabase();
  console.log(chalk.yellow('Deleting the state and reports of every project...'));
  if (backup) console.log(chalk.gray(`  Database copied to ${backup}`));
  [stateDir(), REPORTS_DIR].forEach((dir) => {
    console.log(chalk.gray(`  - Clearing ${dir}`));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  });
  console.log(chalk.green('Done.\n'));
}

async function openNewRun(project: string): Promise<void> {
  // Loaded here, not at the top: opening a run is the only path that needs the state database
  const { stateManager } = await import('../core/state-manager/StateManager');
  const state = await stateManager.startNewRun(project);
  console.log(chalk.green(`New run ${state.runId} opened for project "${project}". Earlier runs and other projects are untouched.\n`));
}

async function reset(): Promise<number> {
  const plan = planReset(process.argv.slice(2));
  if (plan.action === RESET_ACTION.PURGE) {
    purge();
    return 0;
  }
  if (plan.action === RESET_ACTION.NEW_RUN) {
    await openNewRun(plan.project as string);
    return 0;
  }
  console.error(chalk.red(`\n  ${plan.problem}`));
  console.error(USAGE);
  return 1;
}

if (require.main === module) {
  reset().then((code) => process.exit(code)).catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
