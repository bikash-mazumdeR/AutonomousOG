'use strict';

import pRetry, { AbortError } from 'p-retry';
import { FRAMEWORK_CONFIG } from '../../config/framework.config';
import { Logger } from '../logger/Logger';
import { LLMProvider, LLMChatOptions, LLMResponse } from './providers/LLMProvider';
import { OpenAIProvider } from './providers/OpenAIProvider';
import { AnthropicProvider } from './providers/AnthropicProvider';
import { GeminiProvider } from './providers/GeminiProvider';
import { LiteLLMProvider } from './providers/LiteLLMProvider';
import { BedrockProvider } from './providers/BedrockProvider';
import { TokenUsage } from '../types';
import { tokenPriceCalculator } from './TokenPriceCalculator';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { statePath } from '../state-manager/statePaths';
import { sanitizeTransportError } from './transportError';

const DEFAULT_FALLBACK_PINS_PATH = statePath('llm-fallback-pins.json');
const DEFAULT_FALLBACK_PIN_TTL_MS = 30 * 60 * 1000;

/** A fallback model that worked for a stage, persisted so later runs skip exhausted candidates. */
interface FallbackPin {
  model: string;
  pinnedAt: number;
}

const logger = new Logger('LLMClient');

export interface LLMClientResponse {
  text: string;
  usage: TokenUsage;
  /** True when the model hit its output token limit, so `text` is incomplete. */
  truncated?: boolean;
}

/**
 * Maximum call traces kept per process; long-lived UI servers must not grow without bound. Sized for Agent 02, which
 * makes up to (1 + SELF_REVIEW_RETRIES) calls per user story.
 */
const MAX_CALL_TRACES = 150;

/**
 * Exactly what one successful chat() call sent and received, kept so a stage can show the human the
 * agent's real input and how its token counts and cost were derived.
 */
export interface LLMCallTrace {
  stageId: string;
  /** Caller-supplied `traceLabel` from the chat payload, used to attribute concurrent calls (e.g. "F-01/US-01 #2"). */
  label?: string;
  provider: string;
  model: string;
  /** True when a fallback model served the call instead of the primary. */
  fallback: boolean;
  startedAt: string;
  durationMs: number;
  request: { temperature?: number; seed?: number; maxTokens?: number; json?: boolean };
  messages: Array<{ role: string; content: string; chars: number }>;
  responseText: string;
  truncated: boolean;
  /** Token counts exactly as the provider API reported them — ARIA never counts tokens itself. */
  reportedUsage: { promptTokens: number; completionTokens: number; totalTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  /** USD per 1,000 tokens applied to this call. */
  pricingPer1K: { input: number; output: number };
  usage: TokenUsage;
}

export class LLMClient {
  private _providers: Map<string, LLMProvider> = new Map();
  private _stageUsage: Map<string, TokenUsage> = new Map();
  /** Tracks the last-known-working candidate index per stageId (sticky fallback). */
  private _activeCandidateIndex: Map<string, number> = new Map();

  /** Models that actually served each stage in this process. */
  private _stageModels: Map<string, Set<string>> = new Map();
  private _pinsPath: string;
  private _callTraces: LLMCallTrace[] = [];

  constructor(options: { fallbackPinsPath?: string } = {}) {
    this._pinsPath = options.fallbackPinsPath || DEFAULT_FALLBACK_PINS_PATH;
    this._initializeProviders();
  }

  private _initializeProviders() {
    // ── Hybrid mode: LiteLLM proxy takes precedence ─────────────────────────
    // When LITELLM_PROXY_URL is set, ALL chat calls are routed through the proxy
    // regardless of which `provider` is specified in framework.config.ts.
    // The proxy is responsible for routing model names to the correct vendor.
    const proxyUrl = process.env.LITELLM_PROXY_URL;
    if (proxyUrl) {
      const proxyKey = process.env.LITELLM_PROXY_API_KEY || 'litellm';
      const proxy = new LiteLLMProvider(proxyUrl, proxyKey);
      // Register under ALL provider names so the candidate loop in chat()
      // routes every configured model (gemini, openai, anthropic) through the proxy.
      this._providers.set('openai',    proxy);
      this._providers.set('anthropic', proxy);
      this._providers.set('gemini',    proxy);
      this._providers.set('bedrock',   proxy);
      this._providers.set('litellm',   proxy);
      logger.info('LiteLLM proxy mode active — all chat calls routed through proxy.', { proxyUrl });
      return;
    }

    // ── Direct mode: use individual vendor providers ─────────────────────────
    if (process.env.OPENAI_API_KEY) {
      this._providers.set('openai', new OpenAIProvider(process.env.OPENAI_API_KEY));
    }
    if (process.env.ANTHROPIC_API_KEY) {
      this._providers.set('anthropic', new AnthropicProvider(process.env.ANTHROPIC_API_KEY));
    }
    if (process.env.GEMINI_API_KEY) {
      this._providers.set('gemini', new GeminiProvider(process.env.GEMINI_API_KEY));
    }
    if (process.env.AWS_BEARER_TOKEN_BEDROCK) {
      this._providers.set('bedrock', new BedrockProvider(process.env.AWS_BEARER_TOKEN_BEDROCK, process.env.AWS_REGION || 'us-east-1'));
    }
  }


  /**
   * Generates a vector embedding for the given text: with the Bedrock API key when one is configured, otherwise with
   * OpenAI. Both are asked for the same number of dimensions, so the vector table keeps one shape.
   * @param {string} text
   * @returns {Promise<number[]>}
   * @throws {Error} When no embedding provider is configured. A made-up vector is never returned: it would be stored
   *   and searched like a real one, and every "similar" record would be an arbitrary one.
   */
  async createEmbedding(text: string): Promise<number[]> {
    const { embedding } = FRAMEWORK_CONFIG.llm;
    const input = String(text).slice(0, embedding.maxInputChars);
    const bedrock = this._providers.get('bedrock');
    if (bedrock instanceof BedrockProvider) {
      logger.info('LLM Embedding Request', { provider: 'bedrock', model: embedding.bedrockModel, textLength: input.length });
      return this._withRetry(() => bedrock.embed(input, embedding.bedrockModel, embedding.dimensions), 'embeddings', embedding.bedrockModel);
    }
    const model = embedding.openaiModel;
    const apiKey = process.env.OPENAI_API_KEY;

    if (!apiKey) {
      throw new Error('No embedding provider is configured: set AWS_BEARER_TOKEN_BEDROCK or OPENAI_API_KEY.');
    }

    return this._withRetry(async () => {
      logger.info('LLM Embedding Request', { provider: 'openai', model, textLength: input.length });
      const response = await axios.post('https://api.openai.com/v1/embeddings', {
        model,
        input,
        dimensions: embedding.dimensions,
      }, {
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 30000,
      });

      return response.data.data[0].embedding;
    }, 'embeddings');
  }

  /**
   * Sends a prompt to the appropriate LLM provider based on stage configuration.
   *
   * Model selection strategy:
   * 1. Start from the last-known-good candidate index for this stageId (sticky fallback).
   * 2. If the current model returns 503/429, advance to the next fallback and persist
   *    that as the new start index for subsequent calls in the same stage.
   * 3. Hard errors (400/401/403/404) abort immediately without fallback.
   */
  /**
   * Hard ceiling on total wall-clock time for a single chat() call, covering
   * every fallback candidate and retry combined. Without this, a candidate
   * that genuinely hangs (network stall, DNS issue) rather than failing fast
   * can consume its full per-request timeout on every attempt of every
   * fallback (up to `candidates.length * retries * perRequestTimeout`,
   * theoretically tens of minutes) instead of failing fast — which is exactly
   * what stalls the pipeline UI on a spinner with no way to recover short of
   * killing the process.
   */
  private static readonly MAX_CHAT_DURATION_MS = 5 * 60 * 1000;

  async chat(stageId: string, payload: any): Promise<LLMClientResponse> {
    return this._withDeadline(this._chatInternal(stageId, payload), LLMClient.MAX_CHAT_DURATION_MS, stageId);
  }

  /** @private Races a promise against a hard deadline so a hung candidate can't stall the pipeline indefinitely. */
  private _withDeadline<T>(promise: Promise<T>, ms: number, stageId: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(
          `LLM chat() exceeded the maximum allowed duration of ${ms}ms across all fallback candidates for stage "${stageId}" — aborting rather than stalling indefinitely.`
        ));
      }, ms);
      promise.then(
        (value) => { clearTimeout(timer); resolve(value); },
        (err) => { clearTimeout(timer); reject(err); },
      );
    });
  }

  private async _chatInternal(stageId: string, payload: any): Promise<LLMClientResponse> {
    const llmConfig = (FRAMEWORK_CONFIG as any).llm;
    // A per-agent model (stageModels) wins over the shared profile the stage is mapped to
    const modelType = llmConfig.stageMapping[stageId] || 'default';
    const modelInfo = llmConfig.stageModels?.[stageId] || llmConfig.models[modelType] || llmConfig.models.default;

    // Build the full ordered candidate list: [primary, ...fallbacks]
    const candidates: Array<{ provider: string; model: string }> = [
      { provider: modelInfo.provider, model: modelInfo.model },
      ...(modelInfo.fallbacks || []),
    ];

    // Start from the last-known-working candidate for this stage
    const startIndex = this._resolveStartIndex(stageId, candidates);
    let lastError: any;

    for (let offset = 0; offset < candidates.length; offset++) {
      const i = (startIndex + offset) % candidates.length;
      const { provider: providerName, model: modelName } = candidates[i];
      const provider = this._providers.get(providerName);

      if (!modelName) {
        logger.warn(`No model configured for provider "${providerName}" — skipping candidate.`, { stageId });
        continue;
      }

      if (!provider) {
        logger.warn(`Provider "${providerName}" not configured — skipping candidate "${modelName}".`, { stageId });
        continue;
      }

      if (offset > 0) {
        logger.warn(`Falling back to model "${modelName}" (candidate ${i + 1}/${candidates.length}).`, { stageId, previousModel: candidates[(i - 1 + candidates.length) % candidates.length].model });
      } else if (i > 0) {
        logger.info(`Resuming with last-known-good model "${modelName}" (index ${i}).`, { stageId });
      }

      try {
        const callStartedAt = Date.now();
        const response = await this._withRetry(async () => {
          logger.info('LLM Request', { stageId, provider: providerName, model: modelName });
          return await provider.chat({
            model: modelName,
            messages: payload.messages,
            temperature: payload.temperature,
            seed: payload.seed,
            max_tokens: payload.max_tokens,
            json: payload.json,
          });
        }, stageId, modelName);

        const usage = this._calculateCost(
          modelName,
          response.usage?.promptTokens || 0,
          response.usage?.completionTokens || 0
        );
        this._trackUsage(stageId, usage);
        this._recordServedModel(stageId, modelName, i === 0);
        this._recordCallTrace({ stageId, provider: providerName, model: modelName, fallback: i > 0 }, callStartedAt, payload, response, usage);

        if (offset > 0) {
          // Persist the working index so future calls skip the exhausted primary
          this._activeCandidateIndex.set(stageId, i);
          this._persistPin(stageId, i === 0 ? null : modelName);
          logger.info(`✅ Fallback model "${modelName}" succeeded — pinning for future calls.`, { stageId, pinnedIndex: i });
        }

        if (response.truncated) {
          logger.warn('LLM output was cut off at the output token limit.', { stageId, model: modelName, completionTokens: usage.completionTokens });
        }
        return { text: response.text, usage, ...(response.truncated ? { truncated: true } : {}) };
      } catch (err: any) {
        lastError = err;
        // Detect capacity/quota errors from both raw axios responses AND our CapacityError sentinel
        const status = err.response?.status || err.status;
        const isCapacityError = err.name === 'CapacityError' || status === 503 || status === 429;
        if (isCapacityError) {
          logger.warn(`Model "${modelName}" capacity exhausted — trying next fallback.`, { stageId, status: status || err.name });
          continue;
        }
        // Hard error — propagate immediately
        throw err;
      }
    }

    // All candidates exhausted
    logger.error('All model candidates failed — no more fallbacks available.', { stageId, totalCandidates: candidates.length });
    throw lastError;
  }

  /**
   * Resets per-stage fallback state (call at stage start). A persisted pin survives until its TTL
   * (LLM_FALLBACK_PIN_TTL_MS) expires, so a new run does not re-hit models that were just exhausted.
   */
  resetStageFallback(stageId: string) {
    this._activeCandidateIndex.delete(stageId);
    this._stageModels.delete(stageId);
    const pin = this._readPins()[stageId];
    if (pin && !this._isPinFresh(pin)) this._persistPin(stageId, null);
  }

  /**
   * Returns the models that served a stage in this process (primary and/or fallbacks).
   */
  getStageModels(stageId: string): string[] {
    return [...(this._stageModels.get(stageId) || [])];
  }

  private _recordServedModel(stageId: string, model: string, isPrimary: boolean): void {
    const models = this._stageModels.get(stageId) || new Set<string>();
    if (!isPrimary && !models.has(model)) {
      logger.warn(`Stage "${stageId}" is served by fallback model "${model}", not the primary model.`, { stageId, model });
    }
    models.add(model);
    this._stageModels.set(stageId, models);
  }

  private _resolveStartIndex(stageId: string, candidates: Array<{ model: string }>): number {
    const inMemory = this._activeCandidateIndex.get(stageId);
    if (inMemory !== undefined) return inMemory;
    const pin = this._readPins()[stageId];
    if (!pin || !this._isPinFresh(pin)) return 0;
    const index = candidates.findIndex((candidate) => candidate.model === pin.model);
    if (index > 0) logger.info(`Starting from fallback model "${pin.model}" pinned by a recent run.`, { stageId });
    return Math.max(index, 0);
  }

  private _pinTtlMs(): number {
    const raw = process.env.LLM_FALLBACK_PIN_TTL_MS;
    const ttl = raw ? Number(raw) : NaN;
    return Number.isFinite(ttl) && ttl >= 0 ? ttl : DEFAULT_FALLBACK_PIN_TTL_MS;
  }

  private _isPinFresh(pin: FallbackPin): boolean {
    return Date.now() - pin.pinnedAt <= this._pinTtlMs();
  }

  private _readPins(): Record<string, FallbackPin> {
    try {
      return JSON.parse(fs.readFileSync(this._pinsPath, 'utf-8'));
    } catch {
      return {};
    }
  }

  private _persistPin(stageId: string, model: string | null): void {
    const pins = this._readPins();
    if (model) pins[stageId] = { model, pinnedAt: Date.now() };
    else delete pins[stageId];
    try {
      fs.mkdirSync(path.dirname(this._pinsPath), { recursive: true });
      fs.writeFileSync(this._pinsPath, JSON.stringify(pins, null, 2), 'utf-8');
    } catch (err: any) {
      logger.warn('Could not persist LLM fallback pin', { stageId, error: err.message });
    }
  }

  /**
   * Returns the traces of successful calls made in this process, oldest first, optionally limited to some stages.
   */
  getCallTraces(stageIds?: string[]): LLMCallTrace[] {
    return this._callTraces.filter((trace) => !stageIds || stageIds.includes(trace.stageId));
  }

  /** Forgets recorded call traces (call at the start of a run whose calls are to be reported). */
  clearCallTraces(): void {
    this._callTraces = [];
  }

  private _recordCallTrace(
    served: Pick<LLMCallTrace, 'stageId' | 'provider' | 'model' | 'fallback'>,
    startedAtMs: number, payload: any, response: LLMResponse, usage: TokenUsage,
  ): void {
    const reported = response.usage;
    this._callTraces.push({
      ...served,
      ...(payload.traceLabel ? { label: String(payload.traceLabel) } : {}),
      startedAt: new Date(startedAtMs).toISOString(),
      durationMs: Date.now() - startedAtMs,
      request: { temperature: payload.temperature, seed: payload.seed, maxTokens: payload.max_tokens, json: payload.json },
      messages: (payload.messages || []).map((m: any) => {
        const content = String(m.content ?? '');
        return { role: m.role, content, chars: content.length };
      }),
      responseText: response.text,
      truncated: Boolean(response.truncated),
      reportedUsage: {
        promptTokens: reported?.promptTokens || 0,
        completionTokens: reported?.completionTokens || 0,
        totalTokens: reported?.totalTokens || 0,
        cacheReadTokens: reported?.cacheReadTokens || 0,
        cacheWriteTokens: reported?.cacheWriteTokens || 0,
      },
      pricingPer1K: tokenPriceCalculator.resolvePricing(served.model),
      usage,
    });
    if (this._callTraces.length > MAX_CALL_TRACES) this._callTraces.shift();
  }

  /**
   * Returns aggregated usage for a specific stage.
   */
  getStageUsage(stageId: string): TokenUsage {
    return this._stageUsage.get(stageId) || {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCost: 0,
      estimatedCostUSD: 0,
      estimatedCostINR: 0,
      exchangeRate: tokenPriceCalculator.getExchangeRate(),
    };
  }

  /**
   * Resets usage tracking for a stage.
   */
  resetStageUsage(stageId: string) {
    this._stageUsage.delete(stageId);
  }

  private _trackUsage(stageId: string, usage: TokenUsage) {
    const current = this.getStageUsage(stageId);
    this._stageUsage.set(stageId, {
      promptTokens: current.promptTokens + usage.promptTokens,
      completionTokens: current.completionTokens + usage.completionTokens,
      totalTokens: current.totalTokens + usage.totalTokens,
      estimatedCost: current.estimatedCost + usage.estimatedCost,
      estimatedCostUSD: current.estimatedCostUSD + usage.estimatedCostUSD,
      estimatedCostINR: current.estimatedCostINR + usage.estimatedCostINR,
      // Not summed — the rate that produced this cumulative INR figure, not a running total.
      exchangeRate: usage.exchangeRate,
    });
  }

  private _calculateCost(model: string, promptTokens: number, completionTokens: number): TokenUsage {
    return tokenPriceCalculator.calculateCost(model, promptTokens, completionTokens);
  }

  private async _withRetry<T>(operation: () => Promise<T>, stageId: string, modelName?: string): Promise<T> {
    // A sentinel error that carries the HTTP status so chat() can detect
    // capacity failures and advance to the next fallback candidate.
    class CapacityError extends Error {
      public readonly status: number;
      constructor(message: string, status: number) {
        super(message);
        this.name = 'CapacityError';
        this.status = status;
      }
    }

    // The request never travels with a failure: its headers and URL hold the provider's key, and callers log errors
    const withoutRequest = async (): Promise<T> => {
      try {
        return await operation();
      } catch (error) {
        throw sanitizeTransportError(error);
      }
    };

    return pRetry(withoutRequest, {
      retries: 2,  // Only 2 retries per model — fallback chain handles the rest
      factor: 2,
      minTimeout: 1000,
      maxTimeout: 8000,
      onFailedAttempt: async (error: any) => {
        const underlying = error.error || error;
        const status  = underlying.response?.status || error.response?.status;
        const message = underlying.response?.data?.error?.message || underlying.message || error.message;
        const detail  = underlying.response?.data
          ? JSON.stringify(underlying.response.data)
          : (underlying.code ? `Network error: ${underlying.code} (${underlying.message})` : (message || 'No detail'));
        logger.warn(`LLM attempt ${error.attemptNumber} failed.`, { stageId, model: modelName, status, message, detail });

        // Abort immediately on hard client errors (auth/bad request)
        if (status && [400, 401, 403, 404].includes(status)) throw new AbortError(message);

        // On 503/429 capacity/quota errors: throw a CapacityError so the
        // fallback chain in chat() can detect it via .status.
        // If Gemini says to wait a short time and retries remain, honour it first.
        if (status === 503 || status === 429) {
          const details = underlying.response?.data?.error?.details || [];
          const retryInfo = details.find((d: any) => d['@type']?.includes('RetryInfo'));
          const retryDelayStr: string = retryInfo?.retryDelay || '0s';
          const retryDelaySec = parseInt(retryDelayStr, 10) || 0;

          if (retryDelaySec > 0 && retryDelaySec <= 10 && error.retriesLeft > 0) {
            logger.warn(`Capacity error (${status}). Waiting ${retryDelaySec}s (Gemini-specified).`, { stageId, model: modelName });
            await new Promise(resolve => setTimeout(resolve, retryDelaySec * 1000));
          }
          // Stop retrying this model; throw CapacityError so chat() can advance fallback
          throw new CapacityError(message, status);
        }
      }
    });
  }

  private _generateMockResponse(stageId: string, payload: any): string {
    const prompt = payload.messages[payload.messages.length - 1].content;
    return `[MOCK RESPONSE for ${stageId}]\nNo provider active. Prompt length: ${prompt.length}`;
  }
}

export const llmClient = new LLMClient();
