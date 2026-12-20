'use strict';

/**
 * @fileoverview The model-based heal: given a failing test, its spec file and the page objects it imports, the model
 * returns a replacement for the body of that one test. It never returns a file, so it cannot touch another test.
 */

import * as path from 'path';
import { HealingMatch, healingErrorText } from '../project-memory/healingMemory';
import { HEAL_LIMITS, HEAL_STRATEGY } from './constants';
import {
  FinalFailure, HealCandidate, HealChatMessage, HealDeps,
} from './types';

/** A fenced code block anywhere in a reply; the model sometimes explains itself before the code it was asked for. */
const FENCED_BLOCK = /```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)```/g;
/** A relative import of a page object: `from '../pages/ProfilePage'`. */
const PAGE_OBJECT_IMPORT = /from\s+['"](\.{1,2}\/[^'"]*pages\/[^'"]+)['"]/g;

/** Indents every line of a block so it reads as part of the list item above it. */
const indent = (text: string) => String(text).split('\n').map((line) => `    ${line}`).join('\n');

/**
 * The heals a re-run confirmed for failures that resemble this one, as a prompt section. Says so plainly when there
 * are none, so the model does not read an empty section as history.
 * @param {HealingMatch[]} matches
 * @returns {string}
 */
export function historicalFixes(matches: HealingMatch[]): string {
  if (matches.length === 0) return 'None on record for a failure like this one.';
  return matches
    .map((match) => `- Failure (${Math.round(match.similarity * 100)}% similar):\n${indent(match.error)}\n  Fix that made the test pass (${match.strategy}):\n${indent(match.fix)}`)
    .join('\n');
}

/**
 * The page-object files a spec imports.
 * @param {string} specFile - Absolute path of the spec
 * @param {string} specSource
 * @returns {string[]} Absolute paths, in import order
 */
export function pageObjectFiles(specFile: string, specSource: string): string[] {
  return [...specSource.matchAll(PAGE_OBJECT_IMPORT)].map((match) => `${path.resolve(path.dirname(specFile), match[1])}.ts`);
}

/**
 * Source of the page objects a spec imports, as read-only context: the locators a test body may use live there.
 * @param {string} specFile - Absolute path of the spec
 * @param {string} specSource
 * @param {(file: string) => string} readFile
 * @returns {string} Empty when the spec imports none or none can be read
 */
export function pageObjectContext(specFile: string, specSource: string, readFile: (file: string) => string): string {
  const sections: string[] = [];
  for (const file of pageObjectFiles(specFile, specSource)) {
    try {
      sections.push(`// ${path.basename(file)}\n${readFile(file)}`);
    } catch {
      // A page object that cannot be read is left out; the model still has the spec
    }
  }
  return sections.join('\n\n').slice(0, HEAL_LIMITS.MAX_CONTEXT_CHARS);
}

function userPrompt(failure: FinalFailure, specSource: string, body: string, pageObjects: string, history: string): string {
  return [
    'Heal ONE failing Playwright test by changing only the body of that test.',
    `Test: ${failure.title}`,
    `Failure:\n${healingErrorText(failure.error.message)}`,
    `FIXES THAT WORKED FOR SIMILAR FAILURES (confirmed by re-run; another test, so adapt, never copy blindly):\n${history}`,
    `SPEC FILE (read-only context — do not return it):\n\`\`\`ts\n${specSource}\n\`\`\``,
    pageObjects ? `PAGE OBJECTS THE SPEC IMPORTS (read-only — use only members that exist here):\n\`\`\`ts\n${pageObjects}\n\`\`\`` : '',
    `BODY OF THE FAILING TEST (the statements between the braces of its function):\n\`\`\`ts\n${body}\n\`\`\``,
    'Return ONLY the replacement statements for that body: no test(...) wrapper, no surrounding braces, no markdown, no '
      + 'commentary. Keep every assertion exactly as it is — its matcher and the value it expects: never remove, loosen, '
      + 'skip or soften one, and never change an expected value to what the application shows. You may change how the '
      + 'test reaches a state and which existing locator it uses. A failure that only a different expectation would fix '
      + 'is a finding about the application, not something to heal: return the body unchanged.',
  ].filter(Boolean).join('\n\n');
}

/** The model's statements placed where the original body was: the same leading and trailing whitespace. */
function asBody(original: string, reply: string): string {
  // Asked for statements only; when the reply fences code, the last fenced block is the answer and the rest is talk
  const fenced = [...String(reply || '').matchAll(FENCED_BLOCK)].map((match) => match[1]);
  const statements = (fenced.length > 0 ? fenced[fenced.length - 1] : String(reply || '')).trim();
  if (!statements) return original;
  const lead = original.match(/^\s*/)?.[0] ?? '';
  const tail = original.match(/\s*$/)?.[0] ?? '';
  return `${lead}${statements}${tail}`;
}

/**
 * Asks the model for a replacement body.
 * @param {FinalFailure} failure
 * @param {string} specSource - Content of the spec file
 * @param {string} body - Body of the failing test
 * @param {HealDeps} deps
 * @returns {Promise<HealCandidate | null>} Null when the model changes nothing
 */
export async function proposeWithLLM(failure: FinalFailure, specSource: string, body: string, deps: HealDeps): Promise<HealCandidate | null> {
  const matches = await deps.memory.findSimilarHealings(failure.error.message, HEAL_LIMITS.MAX_HISTORICAL_FIXES);
  const pageObjects = pageObjectContext(failure.specFile, specSource, deps.readFile);
  const messages: HealChatMessage[] = [
    { role: 'system', content: deps.skill },
    { role: 'user', content: userPrompt(failure, specSource, body, pageObjects, historicalFixes(matches)) },
  ];
  const reply = await deps.chat(messages, { maxTokens: HEAL_LIMITS.LLM_MAX_TOKENS, temperature: HEAL_LIMITS.LLM_TEMPERATURE });
  const after = asBody(body, reply);
  if (after.trim() === body.trim()) return null;
  return { after, strategyUsed: HEAL_STRATEGY.AGENTIC_RAG_LLM, description: 'Healed by the model from the failure, the spec and its page objects' };
}
