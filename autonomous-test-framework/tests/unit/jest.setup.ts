/**
 * @fileoverview Runs before each test file, ahead of every import. The unit suite must never read or write the state
 * of a real pipeline: the database, the vector store, the caches and the project memory all go to a directory of
 * their own, one per Jest worker.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const workerDir = path.join(os.tmpdir(), 'aria-unit-tests', `worker-${process.env.JEST_WORKER_ID || '0'}`);
fs.mkdirSync(workerDir, { recursive: true });

process.env.ARIA_STATE_DIR = path.join(workerDir, 'state');
process.env.ARIA_MEMORY_FILE = path.join(workerDir, 'memory.json');
