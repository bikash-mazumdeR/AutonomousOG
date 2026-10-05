/**
 * @fileoverview Master Framework Configuration for the ARIA Framework.
 * All tunable parameters, pipeline definitions, and environment mappings.
 *
 * @module framework.config
 * @version 1.0.0
 */

// Resolve .env from the framework root, not the working directory, so agents started from elsewhere get the same settings
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

// ─── Pipeline Stage Registry ──────────────────────────────────────────────────

/**
 * Ordered list of all pipeline stages.
 * @type {Array<PipelineStage>}
 */
const PIPELINE_STAGES = [
  {
    id: '01-requirement-analyzer',
    name: 'Requirement Deep Analyzer',
    agentPath: './agents/01-requirement-analyzer/agent.js',
    skillPath: './skills/requirement-analysis.md',
    nextStage: '02-test-case-generator',
    description: 'Analyzes requirements and extracts business logic, flows, and edge cases.',
    inputs: ['requirements'],
    outputs: ['analyzedRequirements'],
    critical: true,
  },
  {
    id: '02-test-case-generator',
    name: 'Test Case Generator',
    agentPath: './agents/02-test-case-generator/agent.js',
    skillPath: './skills/test-case-generation.md',
    nextStage: '03-test-case-reviewer',
    description: 'Generates Positive, Negative, Edge, API & Performance test cases.',
    inputs: ['analyzedRequirements'],
    outputs: ['testCases'],
    critical: true,
  },
  {
    id: '03-test-case-reviewer',
    name: 'Test Case Reviewer',
    agentPath: './agents/03-test-case-reviewer/agent.js',
    skillPath: './skills/test-case-review.md',
    nextStage: '04-test-data-generator',
    description: 'Reviews test cases for completeness, coverage, and accuracy.',
    inputs: ['testCases', 'analyzedRequirements'],
    outputs: ['reviewedTestCases'],
    critical: true,
  },
  {
    id: '04-test-data-generator',
    name: 'Test Data Generator',
    agentPath: './agents/04-test-data-generator/agent.js',
    skillPath: './skills/test-data-generation.md',
    nextStage: '05-playwright-script-generator',
    description: 'Generates realistic, boundary-aware test data for all test cases.',
    inputs: ['reviewedTestCases', 'analyzedRequirements'],
    outputs: ['testData'],
    critical: false,
  },
  {
    id: '05-playwright-script-generator',
    name: 'Playwright Script Generator',
    agentPath: './agents/05-playwright-script-generator/agent.js',
    skillPath: './skills/playwright-scripting.md',
    nextStage: '06-automation-reviewer',
    description: 'Generates production-grade Playwright test scripts from test cases.',
    inputs: ['reviewedTestCases', 'testData'],
    outputs: ['playwrightScripts'],
    critical: true,
  },
  {
    id: '06-automation-reviewer',
    name: 'Automation Code Reviewer',
    agentPath: './agents/06-automation-reviewer/agent.js',
    skillPath: './skills/code-review.md',
    nextStage: '07-test-runner',
    description: 'Reviews generated Playwright scripts for quality, coverage & best practices.',
    inputs: ['playwrightScripts'],
    outputs: ['reviewedScripts'],
    critical: true,
  },
  {
    id: '07-test-runner',
    name: 'Test Runner',
    agentPath: './agents/07-test-runner/agent.js',
    skillPath: null,
    nextStage: '08-bug-reporter',
    description: 'Executes Playwright tests in multi-threaded mode and collects results.',
    inputs: ['reviewedScripts', 'testData'],
    outputs: ['executionResults'],
    critical: true,
  },
  {
    id: '08-bug-reporter',
    name: 'Bug Reporter',
    agentPath: './agents/08-bug-reporter/agent.js',
    skillPath: './skills/bug-reporting.md',
    nextStage: '09-report-generator',
    description: 'Creates Jira issues and emails for all failures with full attachments.',
    inputs: ['executionResults'],
    outputs: ['bugReports'],
    critical: false,
  },
  {
    id: '09-report-generator',
    name: 'Report Generator & Publisher',
    agentPath: './agents/09-report-generator/agent.js',
    skillPath: './skills/report-generation.md',
    nextStage: '10-auto-healer',
    description: 'Generates HTML/JSON reports and sends email via Gmail SMTP.',
    inputs: ['executionResults', 'bugReports'],
    outputs: ['publishedReports'],
    critical: false,
  },
  {
    id: '10-auto-healer',
    name: 'Auto Healer',
    agentPath: './agents/10-auto-healer/agent.js',
    skillPath: './skills/auto-healing.md',
    nextStage: '11-retest-agent',
    description: 'Analyzes failures, heals broken selectors, and patches failing tests.',
    inputs: ['executionResults'],
    outputs: ['healingPatches'],
    critical: false,
  },
  {
    id: '11-retest-agent',
    name: 'Re-Test Failed Cases',
    agentPath: './agents/11-retest-agent/agent.js',
    skillPath: null,
    nextStage: null,
    description: 'Re-runs healed tests and generates final pass/fail delta report.',
    inputs: ['healingPatches', 'executionResults'],
    outputs: ['retestResults'],
    critical: false,
  },
];

// ─── Playwright Configuration ─────────────────────────────────────────────────

const PLAYWRIGHT_CONFIG = {
  baseURL: process.env.AUT_BASE_URL || 'http://localhost:3000',
  headless: process.env.PLAYWRIGHT_HEADLESS !== 'false',
  workers: parseInt(process.env.PLAYWRIGHT_WORKERS || '2', 10),
  timeout: parseInt(process.env.PLAYWRIGHT_TIMEOUT || '30000', 10),
  retries: parseInt(process.env.PLAYWRIGHT_RETRIES || '2', 10),
  screenshotMode: 'only-on-failure',
  videoMode: 'retain-on-failure',
  traceMode: 'on-first-retry',
  browsers: ['chromium'],
  outputDir: './reports/attachments',
  screenshotDir: './reports/attachments/screenshots',
  networkLogDir: './reports/attachments/network-logs',
  consoleLogDir: './reports/attachments/console-logs',
};

// ─── K6 Performance Configuration ────────────────────────────────────────────

const K6_CONFIG = {
  vus: parseInt(process.env.K6_VUS || '10', 10),
  duration: process.env.K6_DURATION || '30s',
  thresholds: {
    http_req_duration: [`p(95)<${process.env.K6_THRESHOLD_P95 || 500}`],
    http_req_failed: ['rate<0.01'],
  },
  outputFormats: ['json', 'html'],
};

// ─── Jira Configuration ───────────────────────────────────────────────────────

const JIRA_CONFIG = {
  baseUrl: process.env.JIRA_BASE_URL || '',
  email: process.env.JIRA_EMAIL || '',
  apiToken: process.env.JIRA_API_TOKEN || '',
  projectKey: process.env.JIRA_PROJECT_KEY || 'QA',
  boardId: process.env.JIRA_BOARD_ID || '',
  issueTypes: {
    bug: 'Bug',
    task: 'Task',
    story: 'Story',
  },
  customFields: {
    severity: 'customfield_10100',
    testEnv: 'customfield_10101',
  },
  labels: {
    ui: 'UI',
    functional: 'Functional',
    api: 'API',
    performance: 'Performance',
    autoGenerated: 'ARIA-AutoGenerated',
  },
};

// ─── Gmail Configuration ──────────────────────────────────────────────────────

const GMAIL_CONFIG = {
  user: (process.env.GMAIL_USER || '').trim(),
  appPassword: (process.env.GMAIL_APP_PASSWORD || '').trim().replace(/\s/g, ''),
  from: (process.env.GMAIL_FROM || '').trim(),
  to: (process.env.GMAIL_TO || '').split(',').map((e) => e.trim()),
  smtpHost: 'smtp.gmail.com',
  smtpPort: 587,
  secure: false,
};

// ─── Framework Configuration ──────────────────────────────────────────────────

/** Gemini candidates: the fallback chain behind each agent's Bedrock model. */
const GEMINI_FALLBACKS = Object.freeze([
  { provider: 'gemini', model: process.env.LLM_MODEL_DEFAULT || 'gemini-3.5-flash' },
  { provider: 'gemini', model: 'gemini-3.6-flash' },
  { provider: 'gemini', model: 'gemini-3.7-flash' },
  { provider: 'gemini', model: 'gemini-flash-latest' },
  { provider: 'gemini', model: 'gemini-3.1-flash-lite-preview' },
  { provider: 'gemini', model: 'gemini-flash-lite-latest' },
]);

/**
 * Model for one agent: its Bedrock model (own env var, else BEDROCK_MODEL_DEFAULT) with Gemini as fallback.
 * Without a Bedrock API key or model, the agent keeps the Gemini chain.
 * @param {string} envVar - Per-agent model env var, e.g. LLM_MODEL_05
 */
function bedrockStage(envVar: string) {
  const model = process.env[envVar] || process.env.BEDROCK_MODEL_DEFAULT;
  const [gemini, ...geminiFallbacks] = GEMINI_FALLBACKS;
  if (!process.env.AWS_BEARER_TOKEN_BEDROCK || !model) return { ...gemini, fallbacks: geminiFallbacks };
  return { provider: 'bedrock', model, fallbacks: [...GEMINI_FALLBACKS] };
}

const FRAMEWORK_CONFIG = {
  projectId: process.env.FRAMEWORK_PROJECT_ID || 'default',
  logLevel: process.env.FRAMEWORK_LOG_LEVEL || 'info',
  approvalMode: process.env.FRAMEWORK_APPROVAL_MODE || 'manual',
  approvalWebhookPort: parseInt(process.env.APPROVAL_WEBHOOK_PORT || '8081', 10),
  maxThreads: parseInt(process.env.FRAMEWORK_MAX_THREADS || '4', 10),
  environment: process.env.AUT_ENVIRONMENT || 'staging',
  uncertaintyThreshold: 0.80, // Agents ask if confidence < 80%
  maxRetries: 2,
  selfReviewRetries: parseInt(process.env.SELF_REVIEW_RETRIES || '2', 10),
  specBatchSize: parseInt(process.env.SPEC_BATCH_SIZE || '10', 10),    // Max TCs per LLM call for spec generation
  statePath: './.state/pipeline-state.json',
  memoryPath: './core/project-memory/memory.json',
  vectorDbPath: './.state/lancedb',

  llm: {
    /**
     * Embeddings for the vector store. Bedrock is used when AWS_BEARER_TOKEN_BEDROCK is set, with a Titan embedding
     * model — the chat models the agents run on cannot embed. OpenAI is the fallback. Changing the model or the
     * dimensions makes stored vectors incomparable with new ones: reset the vector store (npm run memory:reset-vectors).
     */
    embedding: {
      bedrockModel: process.env.BEDROCK_EMBEDDING_MODEL || 'amazon.titan-embed-text-v2:0',
      openaiModel: process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
      dimensions: 1024,
      /** Titan Text Embeddings V2 accepts 50,000 characters; longer text is cut, never rejected. */
      maxInputChars: 40000,
      /**
       * Least cosine similarity between a failure and a remembered one for its fix to be shown to the healer.
       * Measured with Titan V2 on Playwright failure messages: the same kind of failure scores 0.69-0.92, a different
       * kind at most 0.52. Re-measure after changing the embedding model.
       */
      healingMinSimilarity: 0.6,
    },
    /**
     * USD price per 1,000 tokens, keyed by canonical model id. Verified against each
     * vendor's published pricing as of 2026-09-17 — re-check periodically, vendors
     * revise rates without notice (e.g. Gemini 3.6/3.7/3.8 Flash step up on 2027-01-01).
     * Bedrock inference-profile IDs (e.g. "us.anthropic.claude-sonnet-5") don't match
     * these keys literally — TokenPriceCalculator.resolvePricing() normalizes them
     * (strips region/provider prefixes) and pattern-matches to the Anthropic rows below,
     * since Bedrock on-demand pricing for current-generation Claude models mirrors
     * Anthropic's first-party list price. Verify against the AWS Bedrock console for
     * your account/region if this ever looks off.
     */
    pricing: {
      // ── Anthropic (first-party API + Bedrock on-demand) ──────────────────
      'claude-opus-5': { input: 0.005, output: 0.025 },
      'claude-opus-4-8': { input: 0.005, output: 0.025 },
      'claude-opus-4-7': { input: 0.005, output: 0.025 },
      'claude-opus-4-6': { input: 0.005, output: 0.025 },
      'claude-sonnet-5': { input: 0.002, output: 0.010 },
      'claude-sonnet-4-6': { input: 0.003, output: 0.015 },
      'claude-haiku-4-5': { input: 0.001, output: 0.005 },
      'claude-3-5-sonnet-20240620': { input: 0.003, output: 0.015 }, // legacy — retained for old logs
      // ── OpenAI ────────────────────────────────────────────────────────────
      'gpt-4o': { input: 0.0025, output: 0.010 },
      'gpt-4o-mini': { input: 0.00015, output: 0.0006 },
      'text-embedding-3-small': { input: 0.00002, output: 0.0 },
      // ── Google Gemini ─────────────────────────────────────────────────────
      'gemini-2.5-pro': { input: 0.00125, output: 0.010 },
      'gemini-2.5-flash': { input: 0.0003, output: 0.0025 },
      'gemini-3.5-flash': { input: 0.0015, output: 0.009 },
      'gemini-3.5-flash-lite': { input: 0.0003, output: 0.0025 },
      'gemini-3.6-flash': { input: 0.00075, output: 0.00375 }, // introductory rate through 2026-12-31
      'gemini-3.7-flash': { input: 0.00075, output: 0.00375 }, // introductory rate through 2026-12-31
      'gemini-3.8-flash': { input: 0.00075, output: 0.00375 }, // introductory rate through 2026-12-31
      'gemini-flash-latest': { input: 0.00075, output: 0.00375 }, // aliases the newest Flash — kept in sync with 3.8
      'gemini-3.1-flash-lite-preview': { input: 0.00025, output: 0.0015 },
      'gemini-3.1-flash-lite': { input: 0.00025, output: 0.0015 },
      'gemini-flash-lite-latest': { input: 0.0003, output: 0.0025 }, // aliases the newest Flash-Lite — kept in sync with 3.5 lite
    },
    /** USD→INR conversion for cost display. Override with USD_TO_INR_RATE to pin a fixed rate. */
    exchangeRate: {
      /** Used only when USD_TO_INR_RATE is unset and the live lookup has never succeeded. */
      fallbackUsdToInr: parseFloat(process.env.USD_TO_INR_RATE || '') || 96,
      /** If USD_TO_INR_RATE is set, that rate is pinned and the live lookup below is skipped. */
      pinnedUsdToInr: process.env.USD_TO_INR_RATE ? parseFloat(process.env.USD_TO_INR_RATE) : null,
      liveLookupUrl: process.env.FX_RATE_API_URL || 'https://api.frankfurter.dev/v1/latest?from=USD&to=INR',
      refreshIntervalMs: 6 * 60 * 60 * 1000, // re-fetch at most every 6h; cached to .state/fx-rate-cache.json
    },
    models: {
      default: {
        provider: 'gemini',
        model: process.env.LLM_MODEL_DEFAULT || 'gemini-3.5-flash',
        fallbacks: [
          { provider: 'gemini', model: 'gemini-3.6-flash' },
          { provider: 'gemini', model: 'gemini-3.7-flash' },
          { provider: 'gemini', model: 'gemini-flash-latest' },
          { provider: 'gemini', model: 'gemini-3.1-flash-lite-preview' },
          { provider: 'gemini', model: 'gemini-flash-lite-latest' },
        ],
      },
      coding: {
        provider: 'gemini',
        model: process.env.LLM_MODEL_CODING || 'gemini-3.5-flash',
        fallbacks: [
          { provider: 'gemini', model: 'gemini-3.6-flash' },
          { provider: 'gemini', model: 'gemini-3.7-flash' },
          { provider: 'gemini', model: 'gemini-flash-latest' },
          { provider: 'gemini', model: 'gemini-3.1-flash-lite-preview' },
          { provider: 'gemini', model: 'gemini-flash-lite-latest' },
        ],
      },
      data: {
        provider: 'gemini',
        model: process.env.LLM_MODEL_DATA || 'gemini-3.5-flash',
        fallbacks: [
          { provider: 'gemini', model: 'gemini-3.6-flash' },
          { provider: 'gemini', model: 'gemini-3.7-flash' },
          { provider: 'gemini', model: 'gemini-flash-latest' },
          { provider: 'gemini', model: 'gemini-3.1-flash-lite-preview' },
          { provider: 'gemini', model: 'gemini-flash-lite-latest' },
        ],
      },
      vision: {
        provider: 'openai',
        model: 'gpt-4o',
        fallbacks: [],
      },
      large: {
        provider: 'gemini',
        model: process.env.LLM_MODEL_DEFAULT || 'gemini-3.5-flash',
        fallbacks: [
          { provider: 'gemini', model: 'gemini-3.6-flash' },
          { provider: 'gemini', model: 'gemini-3.7-flash' },
          { provider: 'gemini', model: 'gemini-flash-latest' },
          { provider: 'gemini', model: 'gemini-3.1-flash-lite-preview' },
          { provider: 'gemini', model: 'gemini-flash-lite-latest' },
        ],
      },
    },
    // Mapping of stage ID to model profile
    stageMapping: {
      '01-requirement-analyzer': 'large', // Use Gemini for massive context
      '02-test-case-generator': 'default',
      '03-test-case-reviewer': 'default',
      '04-test-data-generator': 'data',
      '05-playwright-script-generator': 'coding', // Use Claude for best code gen
      '06-automation-reviewer': 'coding',
      '08-bug-reporter': 'default',
      '09-report-generator': 'data',
      '10-auto-healer': 'coding',
    },
    // Per-agent models (Bedrock first, Gemini fallback). Stages listed here ignore stageMapping.
    stageModels: {
      '01-requirement-analyzer': bedrockStage('LLM_MODEL_01'),
      '02-test-case-generator': bedrockStage('LLM_MODEL_02'),
      '05-playwright-script-generator': bedrockStage('LLM_MODEL_05'),
      '06-automation-reviewer': bedrockStage('LLM_MODEL_06'),
      '08-bug-reporter': bedrockStage('BEDROCK_MODEL_DEFAULT'),
      '09-report-generator': bedrockStage('BEDROCK_MODEL_DEFAULT'),
      '10-auto-healer': bedrockStage('LLM_MODEL_10'),
      'system-utility': bedrockStage('BEDROCK_MODEL_DEFAULT'),
    } as Record<string, { provider: string; model: string; fallbacks: Array<{ provider: string; model: string }> }>,
  },

  pipeline: PIPELINE_STAGES,
  playwright: PLAYWRIGHT_CONFIG,
  k6: K6_CONFIG,
  jira: JIRA_CONFIG,
  gmail: GMAIL_CONFIG,
};

export {
  FRAMEWORK_CONFIG, PIPELINE_STAGES, PLAYWRIGHT_CONFIG, K6_CONFIG, JIRA_CONFIG, GMAIL_CONFIG,
};
