/**
 * @fileoverview Answer intake at the Agent 03 review: a reply that is not an answer is refused without consuming a
 * round; a step line or an instruction is rewritten by a (scripted) model into the one line the test case carries,
 * and only accepted when code finds nothing wrong with it; answers recorded before intake existed heal themselves.
 * Real SQLite, isolated project ids, no real LLM.
 */

import { stateDb } from '../../core/state-manager/Database';
import { ClarificationStore } from '../../core/clarifications/ClarificationStore';
import { applyClarificationAnswers, REOPEN_REASON } from '../../agents/03-test-case-reviewer/readiness/applyAnswers';
import { applyClarificationDecision } from '../../agents/03-test-case-reviewer/readiness/reviewOverrides';
import {
  ChatFn, deterministicRewrite, extractLine, rewriteAnswer, validateRewrittenLine,
} from '../../agents/03-test-case-reviewer/readiness/answerRewrite';

const PROJECT = `test-unit-answer-rewrite-${Date.now()}`;
const BASE_URL = 'https://admin.example.test';
const STAGE_03 = '03-test-case-reviewer';
const STAGE_05 = '05-playwright-script-generator';

afterAll(() => {
  stateDb.prepare('DELETE FROM project_clarifications WHERE project_id LIKE ?').run(`${PROJECT}%`);
});

/** A model that answers from a script and records what it was asked. */
function scriptedChat(replies: string[]): ChatFn & { calls: Array<{ label: string; user: string }> } {
  const calls: Array<{ label: string; user: string }> = [];
  const chat = (async (messages: any[], label: string) => {
    calls.push({ label, user: messages[messages.length - 1].content });
    const reply = replies.shift();
    if (reply === undefined) throw new Error('model unavailable');
    return reply;
  }) as ChatFn & { calls: typeof calls };
  chat.calls = calls;
  return chat;
}

const testCase = (key: string, steps: any[], precondition = 'the user is on the sign-in page'): any => ({
  key, hash: `hash-${key}`, type: 'Negative', featureId: 'F-01', reviewStatus: 'PASSED', selected: true, precondition, testSteps: steps,
});
const review = (...testCases: any[]) => ({ reviewedZephyrExport: { testCases } });

function raise(store: ClarificationStore, tc: any, ruleId: string, stepIndex: number, subject?: string, sourceStage = STAGE_03) {
  return store.raise({
    sourceStage, owningStage: STAGE_03, kind: 'EXPECTED_RESULT', ruleId, tcKey: tc.key, stepIndex, subject,
    question: `Step ${stepIndex}: "${subject}" — what exactly should be observed?`, context: { subject, detail: 'gap' }, subjectHash: tc.hash,
  });
}

describe('Answer intake at review', () => {
  it('refuses "Yes reword it" without asking the model or consuming a round', async () => {
    const store = new ClarificationStore(`${PROJECT}-a`);
    const tc = testCase('TC-003', [{ description: 'the user submits', testData: '', expectedResult: 'the page is handled properly' }]);
    const q = raise(store, tc, 'VAGUE_EXPECTED_RESULT', 1, 'the page is handled properly');
    const chat = scriptedChat(['never used']);
    const result = await applyClarificationDecision(store, { id: q.id, action: 'ANSWER', answer: 'Yes reword it' }, { reviewedOutput: review(tc), chat });
    expect(result).toMatchObject({ outcome: 'INVALID', message: expect.stringMatching(/'Yes reword it' is not a step\. Write the expected result as the step should read, e\.g\. `the dashboard page is displayed at \/`/) });
    expect(chat.calls).toEqual([]);
    expect(store.get(q.id)).toMatchObject({ status: 'OPEN', askRounds: 1, answer: undefined });
  });

  it('rewrites the exact text of a message into the line and applies it', async () => {
    const store = new ClarificationStore(`${PROJECT}-b`);
    const tc = testCase('TC-012', [{ description: 'the user submits the form offline', testData: '', expectedResult: 'An error banner is displayed' }]);
    const q = raise(store, tc, 'UNQUOTED_TEXT', 1, 'An error banner is displayed');
    const chat = scriptedChat(['the error banner is displayed with the text "This site can\'t be reached"']);
    const result = await applyClarificationDecision(store, { id: q.id, action: 'ANSWER', answer: "This site can't be reached" }, { reviewedOutput: review(tc), baseURL: BASE_URL, chat });
    expect(result).toMatchObject({ outcome: 'UPDATED', recorded: 'the error banner is displayed with the text "This site can\'t be reached"' });
    expect(result.intake).toMatchObject({ original: "This site can't be reached", summary: expect.stringMatching(/^Recorded as the expected result:/) });
    expect(chat.calls[0].label).toBe('answer-rewrite TC-012 UNQUOTED_TEXT');
    expect(chat.calls[0].user).toContain('"original": "An error banner is displayed"');
    expect(store.get(q.id)).toMatchObject({ status: 'ANSWERED', context: { answerIntake: { original: "This site can't be reached" } } });

    expect(applyClarificationAnswers([tc], store)).toEqual([q.id]);
    expect(tc.testSteps[0].expectedResult).toBe('the error banner is displayed with the text "This site can\'t be reached"');
  });

  it('turns an instruction with an absolute URL into a line with the path', async () => {
    const store = new ClarificationStore(`${PROJECT}-c`);
    const tc = testCase('TC-016', [{ description: 'the user signs out', testData: '', expectedResult: 'the user is redirected correctly' }]);
    const q = raise(store, tc, 'VAGUE_EXPECTED_RESULT', 1, 'the user is redirected correctly');
    const chat = scriptedChat(['the current URL is https://admin.example.test/login']);
    const result = await applyClarificationDecision(
      store, { id: q.id, action: 'ANSWER', answer: 'Check that the current URL is "https://admin.example.test/login"' }, { reviewedOutput: review(tc), baseURL: BASE_URL, chat },
    );
    expect(result).toMatchObject({ outcome: 'UPDATED', recorded: 'the current URL is /login' });
    expect(result.intake?.summary).toMatch(/written as the path \/login/);
    applyClarificationAnswers([tc], store);
    expect(tc.testSteps[0].expectedResult).toBe('the current URL is /login');
  });

  it('records a data answer as a literal without the model: "space" becomes a quoted space', async () => {
    const store = new ClarificationStore(`${PROJECT}-d`);
    const tc = testCase('TC-014', [{ description: 'the user enters a value in the email field', testData: '', expectedResult: 'the field keeps the value' }]);
    const q = raise(store, tc, 'INPUT_WITHOUT_DATA', 1, 'the user enters a value in the email field');
    const chat = scriptedChat([]);
    const result = await applyClarificationDecision(store, { id: q.id, action: 'ANSWER', answer: 'space' }, { reviewedOutput: review(tc), chat });
    expect(result).toMatchObject({ outcome: 'UPDATED', recorded: '" "' });
    expect(chat.calls).toEqual([]);
    applyClarificationAnswers([tc], store);
    expect(tc.testSteps[0].testData).toBe('" "');
  });

  it('refuses a model line that still has the gap, and keeps the question open', async () => {
    const store = new ClarificationStore(`${PROJECT}-e`);
    const tc = testCase('TC-020', [{ description: 'the user submits', testData: '', expectedResult: 'the page works correctly' }]);
    const q = raise(store, tc, 'VAGUE_EXPECTED_RESULT', 1, 'the page works correctly');
    const chat = scriptedChat(['the page is handled properly']);
    const result = await applyClarificationDecision(store, { id: q.id, action: 'ANSWER', answer: 'the page is handled properly after the click' }, { reviewedOutput: review(tc), chat });
    expect(result).toMatchObject({ outcome: 'INVALID', message: expect.stringMatching(/still has the gap.*does not state an observable result/) });
    expect(store.get(q.id)).toMatchObject({ status: 'OPEN', askRounds: 1 });
  });

  it('rewrites the action for an element gap raised by Agent 05', async () => {
    const store = new ClarificationStore(`${PROJECT}-f`);
    const tc = testCase('TC-005', [{ description: 'the user clicks Logout', testData: '', expectedResult: 'the sign-in page is displayed at /login' }]);
    const q = raise(store, tc, 'LOCATOR_NOT_FOUND', 1, 'the user clicks Logout', STAGE_05);
    const chat = scriptedChat(['the user clicks the "Log out" button']);
    const result = await applyClarificationDecision(store, { id: q.id, action: 'ANSWER', answer: 'Log out' }, { reviewedOutput: review(tc), chat });
    expect(result).toMatchObject({ outcome: 'UPDATED', recorded: 'the user clicks the "Log out" button' });
    expect(chat.calls[0].user).toContain('"target": "ACTION"');
    applyClarificationAnswers([tc], store);
    expect(tc.testSteps[0].description).toBe('the user clicks the "Log out" button');
  });

  it('falls back to a deterministic rewrite when the model cannot be reached', async () => {
    const store = new ClarificationStore(`${PROJECT}-g`);
    const tc = testCase('TC-030', [{ description: 'the user submits', testData: '', expectedResult: 'An error message is displayed' }]);
    const q = raise(store, tc, 'UNQUOTED_TEXT', 1, 'An error message is displayed');
    const result = await applyClarificationDecision(store, { id: q.id, action: 'ANSWER', answer: 'Username and password do not match' }, { reviewedOutput: review(tc), chat: scriptedChat([]) });
    expect(result).toMatchObject({ outcome: 'UPDATED', recorded: 'An error message is displayed with the text "Username and password do not match"' });
  });
});

describe('Rewritten line validation', () => {
  const req = {
    answer: 'Failed to fetch', ruleId: 'UNQUOTED_TEXT', subject: 'the error message {{errorMessage}} is displayed', stepIndex: 1, baseURL: BASE_URL,
    step: { action: 'the user submits', expected: ['the error message {{errorMessage}} is displayed'], testData: '' },
  };

  it('keeps every placeholder of the original line', () => {
    expect(validateRewrittenLine(req, 'the error message is displayed with the text "Failed to fetch"')).toMatchObject({ ok: false, reason: expect.stringMatching(/dropped \{\{errorMessage\}\}/) });
    expect(validateRewrittenLine(req, 'the error message {{errorMessage}} is displayed with the text "Failed to fetch"')).toMatchObject({ ok: true });
  });

  it('refuses a quoted text, number or path that is in neither the answer nor the original line', () => {
    expect(validateRewrittenLine(req, 'the error message {{errorMessage}} is displayed with the text "Network error"')).toMatchObject({ ok: false, reason: expect.stringMatching(/"Network error"/) });
    expect(validateRewrittenLine({ ...req, subject: 'the dashboard is displayed', answer: 'the dashboard' }, 'the dashboard is displayed at /dashboard'))
      .toMatchObject({ ok: false, reason: expect.stringMatching(/\/dashboard/) });
  });

  it('refuses an address of another origin unless the original line had it', () => {
    const plain = { ...req, subject: 'the link is displayed', step: undefined };
    expect(validateRewrittenLine({ ...plain, answer: 'https://help.example.org/x' }, 'the link opens https://help.example.org/x')).toMatchObject({ ok: false, reason: expect.stringMatching(/not an address of the application/) });
    expect(validateRewrittenLine({ ...plain, subject: 'the link opens https://help.example.org/x', answer: 'keep it' }, 'the link opens https://help.example.org/x')).toMatchObject({ ok: true });
    expect(validateRewrittenLine({ ...plain, baseURL: null, answer: 'https://admin.example.test/login' }, 'the URL is https://admin.example.test/login')).toMatchObject({ ok: false, reason: expect.stringMatching(/write the address as a path/) });
  });

  it('reads one line out of a chatty reply and has a deterministic fallback', async () => {
    expect(extractLine('Line: "the banner is displayed"\nBecause…')).toBe('the banner is displayed');
    expect(extractLine('```\nthe banner is displayed with the text "Hi"\n```')).toBe('the banner is displayed with the text "Hi"');
    expect(deterministicRewrite({ answer: 'Yes', ruleId: 'UNQUOTED_TEXT', subject: 'x is displayed' })).toBeNull();
    expect(deterministicRewrite({ answer: 'the URL is /login', ruleId: 'VAGUE_EXPECTED_RESULT' })).toBe('the URL is /login');
    const result = await rewriteAnswer({ answer: 'Hello', ruleId: 'UNQUOTED_TEXT', subject: 'the greeting is displayed' }, async () => { throw new Error('down'); });
    expect(result).toMatchObject({ ok: true, rewritten: 'the greeting is displayed with the text "Hello"' });
  });
});

describe('Self-heal of answers recorded before intake checked them', () => {
  it('reopens a pasted agreement, comment and instruction, and leaves the test case alone', () => {
    const store = new ClarificationStore(`${PROJECT}-h`);
    const tc = testCase('TC-013', [
      { description: 'the user submits', testData: '', expectedResult: 'the page is handled properly' },
      { description: 'the user signs out', testData: '', expectedResult: 'the user is redirected correctly' },
      { description: 'the user reloads', testData: '', expectedResult: 'the session is handled properly' },
    ]);
    const agreed = raise(store, tc, 'VAGUE_EXPECTED_RESULT', 1, 'the page is handled properly');
    const instructed = raise(store, tc, 'VAGUE_EXPECTED_RESULT', 2, 'the user is redirected correctly');
    const commented = raise(store, tc, 'VAGUE_EXPECTED_RESULT', 3, 'the session is handled properly');
    store.answer(agreed.id, 'Yes reword it', 'legacy-ui');
    store.markApplied(agreed.id);
    store.answer(instructed.id, 'Check that the current URL is "https://admin.example.test/login"', 'legacy-ui');
    store.answer(commented.id, 'Note: reviewer to confirm with the PO', 'legacy-ui');

    expect(applyClarificationAnswers([tc], store)).toEqual([]);
    expect(tc.testSteps.map((s: any) => s.expectedResult)).toEqual(['the page is handled properly', 'the user is redirected correctly', 'the session is handled properly']);
    expect(store.get(agreed.id)).toMatchObject({ status: 'OPEN', askRounds: 1, answer: undefined, context: { rejectedAnswer: { answer: 'Yes reword it', reason: REOPEN_REASON.NOT_AN_ANSWER }, previousAnswer: 'Yes reword it' } });
    expect(store.get(instructed.id)).toMatchObject({ status: 'OPEN', context: { rejectedAnswer: { reason: REOPEN_REASON.UNCHECKED } } });
    expect(store.get(commented.id)).toMatchObject({ status: 'OPEN', context: { rejectedAnswer: { reason: REOPEN_REASON.NOT_AN_ANSWER } } });
  });

  it('still applies a plain legacy text answer, and normalises a legacy data answer', () => {
    const store = new ClarificationStore(`${PROJECT}-i`);
    const tc = testCase('TC-014', [
      { description: 'the user submits', testData: '', expectedResult: 'An error message is displayed' },
      { description: 'the user enters a value in the name field', testData: '', expectedResult: 'the value is kept' },
    ]);
    const text = raise(store, tc, 'UNQUOTED_TEXT', 1, 'An error message is displayed');
    const data = raise(store, tc, 'INPUT_WITHOUT_DATA', 2, 'the user enters a value in the name field');
    store.answer(text.id, 'Username and password do not match', 'legacy-ui');
    store.answer(data.id, 'space', 'legacy-ui');
    expect(applyClarificationAnswers([tc], store).sort()).toEqual([text.id, data.id].sort());
    expect(tc.testSteps[0].expectedResult).toBe('An error message is displayed with the text "Username and password do not match"');
    expect(tc.testSteps[1].testData).toBe('" "');
  });
});
