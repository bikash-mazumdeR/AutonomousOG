'use strict';

/**
 * @fileoverview What the healing engine is given when it runs inside the Test Runner: the model call, project
 * memory, the healing skill and file access. Kept apart from healing.ts so that file stays free of the LLM client.
 */

import * as fs from 'fs';
import * as path from 'path';
import { allProjectSecrets, redactValue } from '../../core/aut/knownSecrets';
import { HealChatFn, HealDeps } from '../../core/auto-healer/types';
import { llmClient } from '../../core/llm/LLMClient';
import { memoryEngine } from '../../core/project-memory/MemoryEngine';

const SKILL_FILE = path.resolve(__dirname, '../../skills/auto-healing.md');

/** Broken selector → the replacement an earlier, confirmed heal recorded. */
async function knownSelectors(): Promise<Record<string, string>> {
  const memory = await memoryEngine.getFullMemory();
  const patterns: any[] = Object.values(memory.globalLearnings?.selectorPatterns || {});
  return Object.fromEntries(patterns.filter((p) => p.brokenSelector && p.workingSelector).map((p) => [p.brokenSelector, p.workingSelector]));
}

/**
 * The model call of the healer, billed to the given stage. Known secret values are redacted from every message.
 * @param {string} stageId
 * @returns {HealChatFn}
 */
export function healChat(stageId: string): HealChatFn {
  return async (messages, options) => {
    const redacted = redactValue(messages, allProjectSecrets(process.env)).value;
    const response = await llmClient.chat(stageId, { messages: redacted, temperature: options.temperature, max_tokens: options.maxTokens });
    return response.text || '';
  };
}

/**
 * Dependencies of a healing session for one run.
 * @param {string} stageId - Stage the model calls are billed to
 * @param {any} logger
 * @returns {Promise<HealDeps>}
 */
export async function buildHealDeps(stageId: string, logger: any): Promise<HealDeps> {
  return {
    chat: healChat(stageId),
    skill: fs.existsSync(SKILL_FILE) ? fs.readFileSync(SKILL_FILE, 'utf-8') : '',
    readFile: (file: string) => fs.readFileSync(file, 'utf-8'),
    memory: {
      knownSelectors: await knownSelectors(),
      findSimilarHealings: (errorMessage, limit) => memoryEngine.findSimilarHealings(errorMessage, limit),
    },
    logger,
  };
}
