/**
 * @fileoverview Answer intake: what a reply is, which replies a rule accepts, how a data answer is recorded, the
 * requirement-answer guard, and the notes a stage receives for a test case (real SQLite, isolated project ids).
 */

import { stateDb } from '../../core/state-manager/Database';
import { ClarificationStore } from '../../core/clarifications/ClarificationStore';
import {
  ANSWER_CLASS, REWRITE_TARGET, acceptAnswer, classifyAnswer, normalizeDataAnswer, reaskFor, rewriteTargetFor,
} from '../../core/clarifications/answerQuality';
import { checkRequirementAnswer } from '../../core/clarifications/requirementAnswerGuard';
import { notesForTestCase } from '../../core/clarifications/notes';

const PROJECT = `test-unit-answer-quality-${Date.now()}`;

afterAll(() => {
  stateDb.prepare('DELETE FROM project_clarifications WHERE project_id LIKE ?').run(`${PROJECT}%`);
});

describe('classifyAnswer', () => {
  it.each([
    ['Yes reword it', ANSWER_CLASS.AFFIRMATION],
    ['Yes', ANSWER_CLASS.AFFIRMATION],
    ['OK, please fix it accordingly', ANSWER_CLASS.AFFIRMATION],
    ['No', ANSWER_CLASS.AFFIRMATION],
    ['agreed', ANSWER_CLASS.AFFIRMATION],
    ['Skip', ANSWER_CLASS.NON_ANSWER],
    ['N/A', ANSWER_CLASS.NON_ANSWER],
    ['?', ANSWER_CLASS.NON_ANSWER],
    ['Note: the reviewer should look at this with the PO', ANSWER_CLASS.NOTE],
    ['I think this needs to be reworded', ANSWER_CLASS.NOTE],
    ['Can we check with the product owner?', ANSWER_CLASS.NOTE],
    ['Check that the current URL is "https://admin.nexolvi.ai/login"', ANSWER_CLASS.INSTRUCTION],
    ['Change it to say "Failed to fetch"', ANSWER_CLASS.INSTRUCTION],
    ['The expected result should read: the dashboard is displayed', ANSWER_CLASS.INSTRUCTION],
    ["This site can't be reached", ANSWER_CLASS.STEP_TEXT],
    ['Username and password do not match', ANSWER_CLASS.STEP_TEXT],
    ['the dashboard page is displayed at /', ANSWER_CLASS.STEP_TEXT],
    ['No results are shown', ANSWER_CLASS.STEP_TEXT],
    ['the note icon is displayed', ANSWER_CLASS.STEP_TEXT],
    ['space', ANSWER_CLASS.STEP_TEXT],
  ])('"%s" → %s', (answer, expected) => {
    expect(classifyAnswer(answer)).toBe(expected);
  });

  it('takes "Yes" as the answer to a confirmation question only', () => {
    expect(acceptAnswer('Yes', 'APPLICATION_DIVERGENCE')).toMatchObject({ ok: true, normalized: 'Yes', needsRewrite: false });
    expect(acceptAnswer('Yes', 'UNQUOTED_TEXT')).toMatchObject({ ok: false, classification: ANSWER_CLASS.AFFIRMATION });
  });
});

describe('acceptAnswer per rule', () => {
  it('refuses an agreement, a comment and a declined reply with what to write instead', () => {
    expect(acceptAnswer('Yes reword it', 'VAGUE_EXPECTED_RESULT')).toMatchObject({
      ok: false, reask: expect.stringMatching(/'Yes reword it' is not a step\. Write the expected result as the step should read, e\.g\. `the dashboard page is displayed at \/`/),
    });
    expect(acceptAnswer('Note: ask the PO', 'UNQUOTED_TEXT')).toMatchObject({ ok: false, reask: expect.stringMatching(/is a comment, not a step.*"Failed to fetch"/) });
    expect(acceptAnswer('Skip', 'UNQUOTED_TEXT')).toMatchObject({ ok: false, reask: expect.stringMatching(/does not answer the question/) });
    expect(acceptAnswer('Yes', 'LOCATOR_NOT_FOUND').reask).toMatch(/Write the action as the step should read, e\.g\. `the user clicks the "Log out" button`/);
    expect(acceptAnswer('OK', 'PRECONDITION_NOT_ESTABLISHED').reask).toMatch(/Write the precondition as the step should read/);
  });

  it('accepts a step line and an instruction for a rewrite', () => {
    expect(acceptAnswer("This site can't be reached", 'UNQUOTED_TEXT')).toMatchObject({ ok: true, needsRewrite: true, classification: ANSWER_CLASS.STEP_TEXT });
    expect(acceptAnswer('Check that the current URL is /login', 'VAGUE_EXPECTED_RESULT')).toMatchObject({ ok: true, needsRewrite: true, classification: ANSWER_CLASS.INSTRUCTION });
  });

  it.each([
    ['{{invalidPassword}}', '{{invalidPassword}}'],
    ['"hello world"', '"hello world"'],
    ['space', '" "'],
    ['a space', '" "'],
    ['whitespace', '" "'],
    ['(none)', '""'],
    ['admin@example.test', 'admin@example.test'],
    ['42', '42'],
  ])('INPUT_WITHOUT_DATA records %s as %s without a rewrite', (answer, normalized) => {
    expect(acceptAnswer(answer, 'INPUT_WITHOUT_DATA')).toEqual({ ok: true, classification: ANSWER_CLASS.STEP_TEXT, normalized, needsRewrite: false });
  });

  it('refuses a sentence, a long text and an agreement as a data value', () => {
    expect(acceptAnswer('Enter the password the user registered with.', 'INPUT_WITHOUT_DATA')).toMatchObject({ ok: false, reask: expect.stringMatching(/is not a value.*\{\{placeholder\}\}.*\(none\)/) });
    expect(acceptAnswer('x'.repeat(41), 'INPUT_WITHOUT_DATA').ok).toBe(false);
    expect(acceptAnswer('Yes', 'INPUT_WITHOUT_DATA').ok).toBe(false);
    expect(normalizeDataAnswer('a sentence, with punctuation.')).toBeNull();
  });

  it('knows which part of the test case each rule rewrites', () => {
    expect(rewriteTargetFor('LOCATOR_NOT_FOUND')).toBe(REWRITE_TARGET.ACTION);
    expect(rewriteTargetFor('MODEL_STATE')).toBe(REWRITE_TARGET.ACTION);
    expect(rewriteTargetFor('PRECONDITION_NOT_ESTABLISHED')).toBe(REWRITE_TARGET.PRECONDITION);
    expect(rewriteTargetFor('INPUT_WITHOUT_DATA')).toBe(REWRITE_TARGET.TEST_DATA);
    expect(rewriteTargetFor('MODEL_EXPECTED_RESULT')).toBe(REWRITE_TARGET.EXPECTED_LINE);
    expect(rewriteTargetFor(undefined)).toBe(REWRITE_TARGET.EXPECTED_LINE);
    expect(reaskFor('x', ANSWER_CLASS.NOTE, 'MODEL_LOCATOR')).toMatch(/Write the action/);
  });
});

describe('Requirement answer guard (Agent 01 intake)', () => {
  const base = { baseURL: 'https://admin.example.test', entryPaths: ['/login'] };

  it('refuses an agreement for an address, element or value question', () => {
    expect(checkRequirementAnswer({ ...base, question: 'Which page?', category: 'PAGE_URL', answer: 'Yes' })).toMatchObject({ ok: false, error: expect.stringMatching(/URL path/) });
    expect(checkRequirementAnswer({ ...base, question: 'Which text?', category: 'ELEMENT_IDENTIFICATION', answer: 'yes reword it' })).toMatchObject({ ok: false });
    expect(checkRequirementAnswer({ ...base, question: 'Which value?', category: 'TEST_VALUE', answer: 'ok' })).toMatchObject({ ok: false });
    expect(checkRequirementAnswer({ ...base, question: 'Is the colour verified?', category: 'REQUIREMENT', answer: 'No' })).toEqual({ ok: true, answer: 'No' });
  });

  it('records an address of the application as its path and refuses another origin', () => {
    expect(checkRequirementAnswer({ ...base, question: 'Which page does the user land on?', category: 'PAGE_URL', answer: 'https://admin.example.test/dashboard?tab=1' }))
      .toEqual({ ok: true, answer: '/dashboard?tab=1' });
    expect(checkRequirementAnswer({ ...base, question: 'Which page?', category: 'PAGE_URL', answer: 'https://other.example.test/dashboard' }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/not an address of the application/) });
    expect(checkRequirementAnswer({ ...base, question: 'Which page?', category: 'PAGE_URL', answer: 'the dashboard page' })).toEqual({ ok: true, answer: 'the dashboard page' });
  });

  it('refuses the sign-in page as a page that requires authentication', () => {
    const question = 'Which URL requires authentication (a protected sub-page)?';
    expect(checkRequirementAnswer({ ...base, question, category: 'PAGE_URL', answer: 'https://admin.example.test/login' }))
      .toEqual({ ok: false, error: 'https://admin.example.test/login is the sign-in page itself; give a page that only a signed-in user can open (e.g. /dashboard).' });
    expect(checkRequirementAnswer({ ...base, question, category: 'PAGE_URL', answer: '/sign-in' })).toMatchObject({ ok: false });
    expect(checkRequirementAnswer({ ...base, question, category: 'PAGE_URL', answer: '/dashboard' })).toEqual({ ok: true, answer: '/dashboard' });
    // Without a profile the path form is still checked
    expect(checkRequirementAnswer({ question, category: 'PAGE_URL', answer: '/auth/callback' })).toMatchObject({ ok: false });
  });
});

describe('notesForTestCase', () => {
  it('returns the review notes and the recorded answers to the stage\'s own questions', () => {
    const store = new ClarificationStore(`${PROJECT}-notes`);
    const own = store.raise({
      sourceStage: '05-playwright-script-generator', owningStage: '03-test-case-reviewer', kind: 'LOCATOR', ruleId: 'LOCATOR_NOT_FOUND',
      tcKey: 'TC-005', stepIndex: 2, question: 'Which element?', context: { subject: 'the user clicks Logout' },
    });
    const other = store.raise({
      sourceStage: '03-test-case-reviewer', owningStage: '03-test-case-reviewer', kind: 'EXPECTED_RESULT', ruleId: 'UNQUOTED_TEXT',
      tcKey: 'TC-005', stepIndex: 1, question: 'Which text?',
    });
    const declined = store.raise({
      sourceStage: '05-playwright-script-generator', owningStage: '03-test-case-reviewer', kind: 'STATE', tcKey: 'TC-005', stepIndex: 3, question: 'Which state?',
    });
    store.answer(own.id, 'the user clicks the "Log out" button', 'qa');
    store.setContext(own.id, { answerIntake: { original: 'Log out', rewritten: 'the user clicks the "Log out" button', summary: '' } });
    store.answer(other.id, 'Welcome', 'qa');
    store.answer(declined.id, 'N/A', 'legacy');
    const tc = { key: 'TC-005', reviewNotes: ['Clarification LOCATOR (step 2): the dialog button says Log out', ''] };
    expect(notesForTestCase(store, tc, '05-playwright-script-generator')).toEqual([
      'Clarification LOCATOR (step 2): the dialog button says Log out',
      'Answer to LOCATOR_NOT_FOUND (step 2) about "the user clicks Logout": the user clicks the "Log out" button',
    ]);
    expect(notesForTestCase(store, { key: 'TC-404' }, '05-playwright-script-generator')).toEqual([]);
  });
});
