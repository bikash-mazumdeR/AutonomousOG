'use strict';

/**
 * @fileoverview Shared building blocks for ARIA agent UI servers.
 *
 * The Agent 01-05 servers each copy-paste their own spawn handler, SSE registry, approval proxy and
 * path allowlist. This module factors those out for the Agent 06 and 07 servers (and for the hub,
 * ui/agent01-ui-server.ts, which mounts every agent's routes). It follows the registrar precedent
 * already set by pipelineRoutes.ts, agent03ReviewRoutes.ts and agent04DataRoutes.ts.
 *
 * Three deliberate improvements over the copy-pasted originals:
 *   1. Approval requests carry `stageId`, which ApprovalGate requires — without it the gate 400s and
 *      the direct-StateManager fallback marks the stage approved while the agent stays blocked on
 *      readline forever.
 *   2. Child output is decoded with StringDecoder and split on a residual buffer, so a line is never
 *      torn across chunk boundaries and a multi-byte character is never split mid-sequence.
 *   3. The log stream keeps a bounded ring buffer and replays it to each new client, so refreshing
 *      the page mid-run rebuilds the console instead of showing an empty pane.
 *
 * @module agentServerKit
 */

import { Express, Request, Response } from 'express';
import { spawn, ChildProcess } from 'child_process';
import { StringDecoder } from 'string_decoder';
import * as http from 'http';
import path from 'path';

import { stateManager } from '../core/state-manager/StateManager';
import { memoryEngine } from '../core/project-memory/MemoryEngine';
import { Logger } from '../core/logger/Logger';
import { isAutomationApproved } from '../core/types';
import { resolveProjectId as resolveProjectIdShared } from '../core/state-manager/projectResolver';
import { PreflightReport, formatPreflight, runPreflight } from '../core/pipeline/preflight';
import { AGENT05_STAGE_ID, autoRerunBlocker } from '../core/pipeline/answerRerun';

/** Framework root (the parent of ui/). */
export const FRAMEWORK_DIR = path.resolve(__dirname, '..');

const TEST_CASE_KEY = /^[A-Za-z0-9_-]+$/;

/**
 * The `--only=` argument for an agent run that regenerates only the named test cases, from a request body's `only`
 * (a list of keys or a comma-separated string). Every key is checked before it reaches a command line.
 * @param {unknown} only
 * @returns {{ keys: string[], arg?: string, error?: string }} `arg` is absent when no key was given; `error` names the keys refused
 */
export function onlyArgument(only: unknown): { keys: string[]; arg?: string; error?: string } {
  if (only === undefined || only === null || only === '') return { keys: [] };
  if (!Array.isArray(only) && typeof only !== 'string') return { keys: [], error: '"only" must be a list of test case keys or a comma-separated string.' };
  const keys = [...new Set((Array.isArray(only) ? only : only.split(',')).map((key) => String(key).trim()).filter(Boolean))];
  const invalid = keys.filter((key) => !TEST_CASE_KEY.test(key));
  if (invalid.length > 0) return { keys: [], error: `"only" holds invalid test case key(s): ${invalid.join(', ')}` };
  return keys.length > 0 ? { keys, arg: `--only=${keys.join(',')}` } : { keys };
}

/**
 * The keys a scoped run would refuse because they are not approved test cases of the initialised project. Asked before
 * the stage is marked as running: the agent refuses them without touching the stage, which would leave it running.
 * @param {string[]} keys
 * @returns {Promise<string[]>} Empty when every key is approved, or when the reviewed test cases cannot be read
 */
export async function unapprovedOnlyKeys(keys: string[]): Promise<string[]> {
  if (keys.length === 0) return [];
  try {
    const reviewed: any = await stateManager.getPipelineArtifact('reviewedTestCases');
    const approved = new Set((reviewed?.reviewedZephyrExport?.testCases || []).filter(isAutomationApproved).map((tc: any) => String(tc.key)));
    return keys.filter((key) => !approved.has(key));
  } catch {
    return [];
  }
}

/** Events replayed to a client that connects part-way through a run. */
const RING_BUFFER_LIMIT = 2000;

/** Keeps proxies and browsers from closing an idle SSE connection. */
const HEARTBEAT_MS = 20000;

/** Approval webhook the running agent opens while its gate is blocking. */
const APPROVAL_PORT = parseInt(process.env.APPROVAL_WEBHOOK_PORT || '8081', 10);

// ─── Types ────────────────────────────────────────────────────────────────────

/** A structured event pushed to SSE clients. */
export interface StreamEvent {
  type: string;
  [key: string]: unknown;
}

/** A log stream with replay. */
export interface LogStream {
  /** Sends an event to every connected client and records it for replay. */
  broadcast(event: StreamEvent): void;
  /** Sends an event without recording it (heartbeats, connection acks). */
  emitEphemeral(event: StreamEvent): void;
  /** Attaches an SSE response, replaying buffered events first. */
  attach(req: Request, res: Response): void;
  /** Drops all buffered events — call when a new run starts. */
  reset(): void;
}

/** Spawns and supervises a single agent process. */
/** Answer to a request to start a stage whose agent is still running or waiting at its approval gate. */
export const RUN_IN_PROGRESS = 'This stage is already running or waiting at its approval gate. Approve or reject it first.';

export interface AgentRunner {
  isRunning(): boolean;
  /** Kills any in-flight run, then starts a new one. */
  start(args: string[]): ChildProcess;
  stop(): void;
}

// ─── Line decoding ────────────────────────────────────────────────────────────

/**
 * Builds a chunk-to-lines decoder that preserves blank lines and never splits a multi-byte
 * character or a line across chunk boundaries.
 *
 * Blank lines matter: the ApprovalGate banner is newline- and box-drawing-heavy, and the naive
 * `chunk.toString().split('\n').filter(Boolean)` used elsewhere mangles it.
 *
 * @returns {{push: (chunk: Buffer) => string[], flush: () => string[]}}
 */
export function createLineSplitter(): { push: (chunk: Buffer) => string[]; flush: () => string[] } {
  const decoder = new StringDecoder('utf8');
  let residual = '';

  return {
    push(chunk: Buffer): string[] {
      const lines = (residual + decoder.write(chunk)).split('\n');
      residual = lines.pop() ?? ''; // trailing partial line, completed by a later chunk
      return lines;
    },
    flush(): string[] {
      const tail = residual + decoder.end();
      residual = '';
      return tail ? [tail] : [];
    },
  };
}

// ─── Log stream ───────────────────────────────────────────────────────────────

/**
 * Creates an SSE log stream with a bounded replay buffer.
 * @returns {LogStream}
 */
export function createLogStream(): LogStream {
  const clients = new Set<Response>();
  let buffer: StreamEvent[] = [];

  const write = (client: Response, event: StreamEvent): void => {
    try {
      client.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      clients.delete(client);
    }
  };

  return {
    broadcast(event: StreamEvent): void {
      buffer.push(event);
      if (buffer.length > RING_BUFFER_LIMIT) buffer = buffer.slice(-RING_BUFFER_LIMIT);
      clients.forEach((client) => write(client, event));
    },

    emitEphemeral(event: StreamEvent): void {
      clients.forEach((client) => write(client, event));
    },

    attach(req: Request, res: Response): void {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      clients.add(res);
      write(res, { type: 'connected', replayed: buffer.length });
      // Replay so a mid-run refresh rebuilds the console and the progress grid.
      buffer.forEach((event) => write(res, event));

      const heartbeat = setInterval(() => write(res, { type: 'heartbeat' }), HEARTBEAT_MS);
      req.on('close', () => {
        clearInterval(heartbeat);
        clients.delete(res);
      });
    },

    reset(): void {
      buffer = [];
    },
  };
}

// ─── Agent process runner ─────────────────────────────────────────────────────

/**
 * Creates a runner that spawns one agent via ts-node and streams its output.
 *
 * @param {Object} options
 * @param {string} options.agentPath - Absolute path to the agent's agent.ts
 * @param {LogStream} options.logStream - Stream to publish stdout/stderr and the exit event on
 * @param {Logger} options.logger
 * @param {(line: string) => StreamEvent | null} [options.onLine] - Maps a raw line to a custom
 *   event; return null to emit the default `log` event.
 * @returns {AgentRunner}
 */
export function createAgentRunner(options: {
  agentPath: string;
  logStream: LogStream;
  logger: Logger;
  onLine?: (line: string) => StreamEvent | null;
}): AgentRunner {
  const {
    agentPath, logStream, logger, onLine,
  } = options;
  let active: ChildProcess | null = null;

  const publish = (line: string, level: 'info' | 'error'): void => {
    const custom = onLine?.(line);
    logStream.broadcast(custom || { type: 'log', level, message: line });
  };

  const pipe = (stream: NodeJS.ReadableStream | null, level: 'info' | 'error'): void => {
    if (!stream) return;
    const splitter = createLineSplitter();
    stream.on('data', (chunk: Buffer) => splitter.push(chunk).forEach((line) => publish(line, level)));
    stream.on('end', () => splitter.flush().forEach((line) => publish(line, level)));
  };

  return {
    isRunning: () => active !== null,

    start(args: string[]): ChildProcess {
      this.stop();
      logStream.reset();

      const child = spawn(process.execPath, ['-r', 'ts-node/register', agentPath, ...args], {
        cwd: FRAMEWORK_DIR,
        env: { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      active = child;

      pipe(child.stdout, 'info');
      pipe(child.stderr, 'error');

      child.on('close', (code: number) => {
        logger.info('Agent process exited', { agentPath, code });
        active = null;
        logStream.broadcast({ type: 'exit', code });
      });

      child.on('error', (err: Error) => {
        logger.error('Agent process failed to spawn', { agentPath, error: err.message });
        active = null;
        logStream.broadcast({ type: 'exit', code: -1, error: err.message });
      });

      return child;
    },

    stop(): void {
      if (!active) return;
      active.removeAllListeners('close');
      active.kill('SIGKILL');
      active = null;
    },
  };
}

// ─── Scoped Agent 05 re-run after answers ─────────────────────────────────────

/** How long the UI waits after the last answer before it starts Agent 05, so a burst of answers makes one run. */
export const RERUN_DEBOUNCE_MS = 15000;

const AGENT05_AGENT_PATH = path.join(FRAMEWORK_DIR, 'agents', '05-playwright-script-generator', 'agent.ts');

/** The one pending scoped run per UI process: keys merge until the timer fires. */
let pendingRerun: { keys: Set<string>; timer: NodeJS.Timeout } | null = null;

/** Handle on a scheduled run. */
export interface ScheduledRerun {
  keys: string[];
  cancel(): void;
}

/**
 * Starts Agent 05 for the named test cases, unless the pipeline state forbids it (review not approved, Agent 05
 * running, automatic re-runs disabled). The child's output goes to the logger; the Agent 05 UI shows the result
 * through the pipeline state as it does for any run.
 * @param {string[]} keys
 * @param {Logger} logger
 * @returns {Promise<ChildProcess | null>} Null when the run was not started
 */
export async function startScopedAgent05Run(keys: string[], logger: Logger): Promise<ChildProcess | null> {
  const only = onlyArgument(keys);
  if (!only.arg) return null;
  await ensureStateReady();
  const state = await stateManager.getFullState();
  const blocker = autoRerunBlocker(state.stages as any);
  if (blocker) {
    logger.info('Scoped Agent 05 run not started', { keys, reason: blocker });
    return null;
  }
  const projectId = stateManager.getProjectId();
  await stateManager.markStageRunning(AGENT05_STAGE_ID);
  const child = spawn(process.execPath, ['-r', 'ts-node/register', AGENT05_AGENT_PATH, `--project=${projectId}`, only.arg], {
    cwd: FRAMEWORK_DIR, env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  logger.info('Scoped Agent 05 run started after answers', { project: projectId, keys });
  const splitter = createLineSplitter();
  child.stdout?.on('data', (chunk: Buffer) => splitter.push(chunk).forEach((line) => logger.info(`[agent05] ${line}`)));
  child.stderr?.on('data', (chunk: Buffer) => splitter.push(chunk).forEach((line) => logger.warn(`[agent05] ${line}`)));
  child.on('close', (code: number) => logger.info('Scoped Agent 05 run exited', { code, keys }));
  child.on('error', (err: Error) => logger.error('Scoped Agent 05 run failed to spawn', { error: err.message }));
  return child;
}

/**
 * Schedules a scoped Agent 05 run for the keys, debounced: keys given within the window merge into one run.
 * @param {string[]} keys
 * @param {Logger} logger
 * @param {{ debounceMs?: number, start?: (keys: string[], logger: Logger) => Promise<unknown> }} [options] - The
 *   starter is injectable for tests
 * @returns {ScheduledRerun | null} Null when no key was given
 */
export function scheduleScopedAgent05Run(
  keys: string[],
  logger: Logger,
  options: { debounceMs?: number; start?: (keys: string[], logger: Logger) => Promise<unknown> } = {},
): ScheduledRerun | null {
  const valid = onlyArgument(keys).keys;
  if (valid.length === 0) return null;
  const start = options.start || startScopedAgent05Run;
  const merged = new Set([...(pendingRerun?.keys || []), ...valid]);
  if (pendingRerun) clearTimeout(pendingRerun.timer);
  const timer = setTimeout(() => {
    const due = [...merged].sort();
    pendingRerun = null;
    start(due, logger).catch((err: any) => logger.error('Scoped Agent 05 run could not be started', { error: err?.message || String(err) }));
  }, options.debounceMs ?? RERUN_DEBOUNCE_MS);
  timer.unref?.();
  pendingRerun = { keys: merged, timer };
  return {
    keys: [...merged].sort(),
    cancel: () => {
      if (pendingRerun?.timer === timer) {
        clearTimeout(timer);
        pendingRerun = null;
      }
    },
  };
}

// ─── Project resolution ───────────────────────────────────────────────────────

/**
 * Resolves the project id for a run: the caller's value, else the newest real run in the state DB.
 * @param {string} [requested]
 * @returns {string}
 */
export function resolveProjectId(requested?: string): string {
  // Re-exported, never reimplemented: the UI routes and the agent CLIs must answer this identically.
  return resolveProjectIdShared(requested);
}

/**
 * The preflight a run route runs before spawning an agent: the project's profile (scaffolded when missing), base URL
 * and credentials. On failure the route answers 400 with the report and spawns nothing, so the operator sees the
 * exact instruction instead of a stage that dies in its first seconds.
 * @param {string} projectId
 * @param {Response} res
 * @param {{ requirementText?: string }} [options]
 * @returns {Promise<PreflightReport | null>} The report, or null when the response was already sent (400)
 */
export async function preflightGate(projectId: string, res: Response, options: { requirementText?: string } = {}): Promise<PreflightReport | null> {
  const report = await runPreflight({ projectId, requirementText: options.requirementText });
  if (report.ok) return report;
  res.status(400).json({ error: `Preflight failed for project "${projectId}": ${report.errors.join(' | ')}`, preflight: report, banner: formatPreflight(report) });
  return null;
}

/**
 * Ensures the StateManager (and memory engine) are open before a read.
 * @param {string} [projectId]
 */
export async function ensureStateReady(projectId?: string): Promise<void> {
  if ((stateManager as any)._initialized) return;
  try {
    const resolved = resolveProjectId(projectId);
    await stateManager.initialize(resolved);
    await memoryEngine.initialize(resolved);
  } catch {
    // State may already be open in another process — reads below still work.
  }
}

// ─── Path allowlist ───────────────────────────────────────────────────────────

/**
 * Returns true when `target` resolves inside `root`.
 *
 * Uses path.relative rather than a string prefix test, which on Windows would treat a differently
 * cased drive or folder ("…\\Reports\\") as outside the root.
 *
 * @param {string} root - Absolute directory
 * @param {string} target - Absolute candidate path
 * @returns {boolean}
 */
export function isInside(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Resolves a caller-supplied relative path against a set of allowed roots.
 * @param {string} relPath - Untrusted path from a query string or body
 * @param {string[]} roots - Absolute directories the path must fall inside
 * @returns {string|null} Absolute path, or null when it escapes every root
 */
export function resolveAllowedPath(relPath: string, roots: string[]): string | null {
  const normalized = path.normalize(String(relPath || '')).replace(/^[/\\]+/, '');
  if (!normalized) return null;
  const target = path.resolve(FRAMEWORK_DIR, normalized);
  return roots.some((root) => isInside(root, target)) ? target : null;
}

// ─── Approval routes ──────────────────────────────────────────────────────────

/**
 * Applies an approval decision straight to the StateManager.
 *
 * This is the fallback for when the agent's webhook is not listening. It marks the stage but cannot
 * unblock an agent that is waiting on its terminal gate, so it is genuinely a last resort.
 *
 * @param {string} stageId
 * @param {boolean} isApproval
 * @param {string} comment
 */
async function applyDirect(stageId: string, isApproval: boolean, comment: string): Promise<void> {
  await ensureStateReady();
  if (isApproval) {
    await stateManager.markStageApproved(stageId, comment);
    await memoryEngine.recordApprovalFeedback(stageId, 'APPROVED', comment);
  } else {
    await stateManager.markStageRejected(stageId, comment);
    await memoryEngine.recordApprovalFeedback(stageId, 'REJECTED', comment);
  }
}

/** Runs after a decision was applied without a live agent; receives whether the stage was approved. */
export type DirectDecisionHook = (approved: boolean) => Promise<void>;

/**
 * Builds an approve/reject handler that proxies to the agent's approval webhook.
 * @param {string} stageId
 * @param {'approve'|'reject'} action
 * @param {Logger} logger
 */
function approvalHandler(stageId: string, action: 'approve' | 'reject', logger: Logger, onDirectDecision?: DirectDecisionHook) {
  return async (req: Request, res: Response): Promise<void> => {
    const isApproval = action === 'approve';
    const comment = (String(req.body?.comment || '') || `${isApproval ? 'Approved' : 'Rejected'} via Agent UI`).trim();
    // ApprovalGate rejects any request whose stageId does not match the blocking stage.
    const payload = JSON.stringify({ stageId, comment });
    let settled = false;

    const fallback = async (reason: string): Promise<void> => {
      if (settled) return;
      settled = true;
      logger.warn(`Approval webhook unavailable for ${stageId}; applying directly`, { reason });
      try {
        await applyDirect(stageId, isApproval, comment);
        // No agent is alive to do what it does after its gate, so the stage's own follow-up runs here
        await onDirectDecision?.(isApproval);
        res.json({ ok: true, status: isApproval ? 'APPROVED' : 'REJECTED', direct: true });
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    };

    const proxyReq = http.request({
      hostname: 'localhost',
      port: APPROVAL_PORT,
      path: `/${action}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      timeout: 3000,
    }, (proxyRes) => {
      let body = '';
      proxyRes.on('data', (chunk) => { body += chunk; });
      proxyRes.on('end', () => {
        if (settled) return;
        const mismatched = (proxyRes.statusCode || 200) >= 400 && body.includes('mismatch');
        if (mismatched) { fallback('stageId mismatch — a different stage is gating'); return; }
        settled = true;
        try {
          res.status(proxyRes.statusCode || 200).json(JSON.parse(body));
        } catch {
          res.status(proxyRes.statusCode || 200).send(body);
        }
      });
    });

    proxyReq.on('error', (err) => fallback(err.message));
    proxyReq.on('timeout', () => { proxyReq.destroy(); fallback('timeout'); });
    proxyReq.write(payload);
    proxyReq.end();
  };
}

/**
 * Mounts POST /api/<prefix>/approve and /reject for a stage.
 * @param {Express} app
 * @param {Object} options
 * @param {string} options.prefix - Route prefix, e.g. 'agent06'
 * @param {string} options.stageId - e.g. '06-automation-reviewer'
 * @param {Logger} options.logger
 * @param {DirectDecisionHook} [options.onDirectDecision] - What the stage's agent does once its gate is decided, for a
 *   decision that arrives when that agent is no longer running
 */
export function registerApprovalRoutes(
  app: Express,
  options: { prefix: string; stageId: string; logger: Logger; onDirectDecision?: DirectDecisionHook },
): void {
  const {
    prefix, stageId, logger, onDirectDecision,
  } = options;
  app.post(`/api/${prefix}/approve`, approvalHandler(stageId, 'approve', logger, onDirectDecision));
  app.post(`/api/${prefix}/reject`, approvalHandler(stageId, 'reject', logger, onDirectDecision));
}
