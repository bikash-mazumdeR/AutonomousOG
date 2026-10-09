import express, { Request, Response } from 'express';
import { bindHost } from '../core/net/bindHost';
import { spawn, ChildProcess } from 'child_process';
import { stateManager } from '../core/state-manager/StateManager';
import { registerPipelineRoutes } from './pipelineRoutes';
import { registerPromptTraceRoutes } from './promptTraceRoutes';
import { llmClient } from '../core/llm/LLMClient';
import { memoryEngine } from '../core/project-memory/MemoryEngine';
import { Logger } from '../core/logger/Logger';
import path from 'path';
import * as http from 'http';
import { isTestCaseSelected } from '../core/types';
import { registerAgent03ReviewRoutes, suggestAnswersFromSurvey } from './agent03ReviewRoutes';
import { LATEST_PROJECT_SQL } from '../core/state-manager/projectResolver';
import { preflightGate } from './agentServerKit';

const app = express();
const PORT = parseInt(process.env.AGENT03_UI_PORT || '3002', 10);
const APPROVAL_PORT = parseInt(process.env.APPROVAL_WEBHOOK_PORT || '8081', 10);
const logger = new Logger('Agent03UI');

const FRAMEWORK_DIR = path.resolve(__dirname, '..');

app.use(express.json());
registerPipelineRoutes(app);
registerPromptTraceRoutes(app, ['agent03']);
app.use(express.static(path.join(__dirname, 'static')));

// Redirect root to agent03.html
app.get('/', (_req: Request, res: Response) => {
  res.sendFile(path.join(__dirname, 'static', 'agent03.html'));
});

// ── Agent process management ──────────────────────────────────────────────────
let activeProcess: ChildProcess | null = null;
const sseClients: Set<Response> = new Set();

/** Broadcasts an SSE event to all connected clients. */
function broadcastSSE(data: any) {
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    client.write(payload);
  }
}

// ── Advisory Insights Helper ────────────────────────────────────────────────
function computeRequirementMappingInsights(requirements: any, testCasesOutput: any) {
  const allTCs: any[] = testCasesOutput?.zephyrExport?.testCases || testCasesOutput?.testCases || [];
  const isSelected = (tc: any) => isTestCaseSelected(tc);
  const selectedTCs = allTCs.filter(isSelected);
  const unselectedTCs = allTCs.filter((tc: any) => !isSelected(tc));

  const features = requirements?.features || [];
  const pendingRequirements: any[] = [];
  const featureMap = new Map<string, string>();

  for (const f of features) {
    featureMap.set(f.id, f.name);
    for (const s of (f.userStories || [])) {
      const selectedForStory = selectedTCs.filter((tc: any) => {
        const sid = tc.userStoryId;
        return sid === s.id;
      });
      const unselectedForStory = unselectedTCs.filter((tc: any) => {
        const sid = tc.userStoryId;
        return sid === s.id;
      });

      if (selectedForStory.length === 0) {
        const reason = unselectedForStory.length > 0
          ? `All ${unselectedForStory.length} test case(s) (${unselectedForStory.map((t: any) => t.key).join(', ')}) were unselected during Agent 02 stage.`
          : 'No test cases were generated or mapped for this user story in the Requirement Document.';

        pendingRequirements.push({
          storyId: s.id,
          storyTitle: s.title || s.name || s.id,
          featureId: f.id,
          featureName: f.name,
          riskLevel: f.riskLevel || 'MEDIUM',
          reason,
          unselectedKeys: unselectedForStory.map((t: any) => t.key),
          status: 'PENDING_MAPPING',
        });
      } else if (unselectedForStory.length > 0) {
        pendingRequirements.push({
          storyId: s.id,
          storyTitle: s.title || s.name || s.id,
          featureId: f.id,
          featureName: f.name,
          riskLevel: f.riskLevel || 'MEDIUM',
          reason: `Partial mapping: ${selectedForStory.length} active, ${unselectedForStory.length} unselected (${unselectedForStory.map((t: any) => t.key).join(', ')}).`,
          unselectedKeys: unselectedForStory.map((t: any) => t.key),
          status: 'PARTIAL_MAPPING',
        });
      }
    }
  }

  const unselectedTestCases = unselectedTCs.map((tc: any) => ({
    key: tc.key,
    name: tc.name,
    type: tc.type,
    userStoryId: tc.userStoryId || 'US-01',
    featureName: featureMap.get(tc.featureId) || 'General Features',
    reason: 'Excluded by user during Agent 02 approval stage',
  }));

  const summary = unselectedTCs.length > 0
    ? `${unselectedTCs.length} test case(s) were excluded during Agent 02 stage. ${pendingRequirements.length} requirement(s) have pending or partial test coverage. (Informational Advisory — user may still approve or reject).`
    : 'All generated test cases were selected. Full requirement traceability mapped.';

  return {
    unselectedCount: unselectedTCs.length,
    selectedCount: selectedTCs.length,
    totalCount: allTCs.length,
    unselectedTestCases,
    pendingRequirements,
    summary,
  };
}

// ── GET /api/agent03/state ────────────────────────────────────────────────────
app.get('/api/agent03/state', async (_req: Request, res: Response) => {
  try {
    if (!(stateManager as any)._initialized) {
      try { await stateManager.initialize(); } catch (_) {}
    }

    const stage = await stateManager.get('stages.03-test-case-reviewer');
    const requirements = await stateManager.getPipelineArtifact('analyzedRequirements');
    const testCases = await stateManager.getPipelineArtifact('testCases');
    let reviewedTestCases = await stateManager.getPipelineArtifact('reviewedTestCases');

    // Always compute live informational advisory based on current approved test cases from Agent 02
    const informationalInsights = computeRequirementMappingInsights(requirements, testCases);

    if (reviewedTestCases) {
      reviewedTestCases.informationalInsights = informationalInsights;
      reviewedTestCases.unselectedTestCases = informationalInsights.unselectedTestCases;
    }
    // What the read-only application survey can say about the open questions; the reviewer decides what to do with it
    await suggestAnswersFromSurvey(reviewedTestCases, requirements);

    res.json({
      stage,
      requirements,
      testCases,
      reviewedTestCases,
      informationalInsights,
      running: !!activeProcess
    });
  } catch (err: any) {
    logger.error('Error fetching Agent 03 state', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/agent03/run ─────────────────────────────────────────────────────
app.post('/api/agent03/run', async (req: Request, res: Response) => {
  if (activeProcess) {
    logger.info('Killing existing agent process to start a new run');
    activeProcess.removeAllListeners('close');
    activeProcess.kill('SIGKILL');
    activeProcess = null;
  }

  let projectName = (req.body?.projectName as string || '').trim();
  if (!projectName) {
    try {
      const stateDb = stateManager.getDatabase();
      const latestRun = stateDb.prepare(LATEST_PROJECT_SQL).get() as any;
      if (latestRun?.project_id) projectName = latestRun.project_id;
    } catch (_) {}
  }
  projectName = projectName || 'ARIA Project';

  // Profile, base URL and credentials first: a failed preflight answers 400 and spawns nothing.
  if (!(await preflightGate(projectName, res))) return;

  try {
    await stateManager.initialize(projectName);
    await memoryEngine.initialize(projectName);
    await stateManager.markStageRunning('03-test-case-reviewer');
  } catch (_) { /* non-fatal */ }

  const args = [
    '-r', 'ts-node/register',
    path.join(FRAMEWORK_DIR, 'agents', '03-test-case-reviewer', 'agent.ts'),
    `--project=${projectName}`
  ];

  logger.info('Spawning Agent 03', { project: projectName, args: args.join(' ') });
  activeProcess = spawn(process.execPath, args, {
    cwd: FRAMEWORK_DIR,
    env: { ...process.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  activeProcess.stdout?.on('data', (chunk: Buffer) => {
    chunk.toString().split('\n').filter(Boolean).forEach((line: string) =>
      broadcastSSE({ type: 'log', level: 'info', message: line }),
    );
  });

  activeProcess.stderr?.on('data', (chunk: Buffer) => {
    chunk.toString().split('\n').filter(Boolean).forEach((line: string) =>
      broadcastSSE({ type: 'log', level: 'error', message: line }),
    );
  });

  activeProcess.on('close', (code: number) => {
    logger.info('Agent 03 process exited', { code });
    activeProcess = null;
    broadcastSSE({ type: 'exit', code });
  });

  res.json({ ok: true, message: 'Agent 03 started' });
});

// ── GET /api/agent03/logs ─────────────────────────────────────────────────────
app.get('/api/agent03/logs', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  sseClients.add(res);
  res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

// ── POST /api/agent03/approve / reject ────────────────────────────────────────
function handleApproval(stageId: string, action: 'approve' | 'reject') {
  return async (req: Request, res: Response) => {
    const comment = ((req.body?.comment as string) || `Approved via Agent UI`).trim();
    const isApproval = action === 'approve';
    const body = JSON.stringify({ comment });

    const options = {
      hostname: 'localhost',
      port: APPROVAL_PORT,
      path: `/${action}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 3000,
    };

    let responded = false;

    const fallbackDirect = async () => {
      if (responded) return;
      responded = true;
      try {
        if (isApproval) {
          await stateManager.markStageApproved(stageId, comment);
          await memoryEngine.recordApprovalFeedback(stageId, 'APPROVED', comment);
        } else {
          await stateManager.markStageRejected(stageId, comment);
          await memoryEngine.recordApprovalFeedback(stageId, 'REJECTED', comment);
        }
        logger.info(`Stage ${stageId} ${action}d directly via StateManager (webhook not active)`);
        res.json({ ok: true, status: isApproval ? 'APPROVED' : 'REJECTED', direct: true });
      } catch (err: any) {
        logger.error(`Direct state update failed for ${stageId}`, { error: err.message });
        res.status(500).json({ error: err.message });
      }
    };

    const proxyReq = http.request(options, (proxyRes) => {
      let data = '';
      proxyRes.on('data', chunk => { data += chunk; });
      proxyRes.on('end', () => {
        if (!responded) {
          try {
            const parsed = JSON.parse(data);
            if (proxyRes.statusCode && proxyRes.statusCode >= 400 && parsed.error && parsed.error.includes('mismatch')) {
              logger.warn(`Approval webhook port ${APPROVAL_PORT} active for a different stage (${parsed.error}); using direct StateManager fallback for ${stageId}`);
              return fallbackDirect();
            }
            responded = true;
            res.status(proxyRes.statusCode || 200).json(parsed);
          } catch {
            responded = true;
            res.status(proxyRes.statusCode || 200).send(data);
          }
        }
      });
    });

    proxyReq.on('error', (_err) => {
      logger.warn(`Approval webhook port ${APPROVAL_PORT} unreachable for ${stageId}; using direct StateManager fallback`);
      fallbackDirect();
    });

    proxyReq.on('timeout', () => {
      proxyReq.destroy();
      logger.warn(`Approval webhook timed out for ${stageId}; using direct StateManager fallback`);
      fallbackDirect();
    });

    proxyReq.write(body);
    proxyReq.end();
  };
}

app.post('/api/agent03/approve', handleApproval('03-test-case-reviewer', 'approve'));
app.post('/api/agent03/reject',  handleApproval('03-test-case-reviewer', 'reject'));

// ── POST /api/agent03/chat ────────────────────────────────────────────────────
app.post('/api/agent03/chat', async (req: Request, res: Response) => {
  const { message, history = [] } = req.body as {
    message: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
  };

  if (!message?.trim()) {
    return res.status(400).json({ error: 'message is required' });
  }

  try {
    const reviewedReport = await stateManager.getPipelineArtifact('reviewedTestCases');
    const testCases = await stateManager.getPipelineArtifact('testCases');

    const systemPrompt = [
      'You are ARIA, an AI Test Case Quality Reviewer and QA Architect.',
      'The user wants to verify your review findings, quality score breakdown, coverage matrix, and recommendations.',
      'Answer questions accurately based on the review results artifact and the original test cases.',
      'If a detail is not present in the review report, state that clearly — do NOT invent facts.',
      'Be concise, analytical, and structured in your explanations.',
      '',
      '=== REVIEW REPORT SUMMARY ===',
      reviewedReport ? JSON.stringify({
        qualityScore: reviewedReport.qualityScore,
        decision: reviewedReport.reviewDecision,
        approvedCount: reviewedReport.approvedCount,
        rejectedCount: reviewedReport.rejectedCount,
        rewrittenCount: reviewedReport.rewrittenCount,
        duplicatesRemoved: reviewedReport.duplicatesRemoved,
        recommendations: reviewedReport.recommendations,
        blockers: reviewedReport.blockers,
        annotationsSample: (reviewedReport.reviewAnnotations || []).slice(0, 20)
      }, null, 2) : '(No review report available yet)',
      '',
      '=== INPUT TEST CASES SUMMARY ===',
      testCases?.zephyrExport ? `Total Generated Test Cases: ${testCases.zephyrExport.totalTestCases}` : '(No test cases available)'
    ].join('\n');

    const messages = [
      { role: 'system' as const, content: systemPrompt },
      ...history.map(m => ({ role: m.role, content: m.content })),
      { role: 'user' as const, content: message }
    ];

    const response = await llmClient.chat('03-test-case-reviewer', {
      messages,
      temperature: 0.2,
      max_tokens: 1000,
    });

    res.json({ reply: response.text });
  } catch (err: any) {
    logger.error('Agent 03 chat failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// ── /api/agent03/testcase (Human Override) and /api/agent03/clarify ─────────
registerAgent03ReviewRoutes(app, logger);

// ── Start ─────────────────────────────────────────────────────────────────────
app.listen(PORT, bindHost(), () => {
  console.log(`\n╔══════════════════════════════════════════════╗`);
  console.log(`║  🤖 ARIA Agent 03 UI Server                  ║`);
  console.log(`║  http://localhost:${PORT}                        ║`);
  console.log(`╚══════════════════════════════════════════════╝\n`);
  logger.info(`Agent 03 UI server started`, { port: PORT });
});
