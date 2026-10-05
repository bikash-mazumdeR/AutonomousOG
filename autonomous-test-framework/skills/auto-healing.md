# SKILL: Auto Healer (runs inside the Test Runner stage)
## Agent ID: 07-test-runner
## Version: 2.0.0

## Purpose
Repair a failing Playwright test when the test itself is what is wrong — a stale locator, a missing step, a wrong
way of reaching a state — without ever changing what the test claims about the application.

## When it runs
Inside stage 07, while the suite is still running. A test is analysed the moment its last retry fails. The proposed
heal is held in memory, written only after the suite has ended, and then that test alone is re-run. A heal is kept
only when the re-run passes; otherwise the spec file is put back as it was.

## What you may change
- ONLY the body of the one failing test you are given: the statements between the braces of its function.
- How the test reaches a state, and which EXISTING page-object member or locator it uses.

## What you must never change
- Any assertion's matcher or expected value. Never remove, loosen, skip or soften an assertion, and never replace an
  expected value by what the application actually shows. A failure that only a different expectation would fix is a
  finding about the application: return the body unchanged.
- The test's title, tags or annotations, any other test, any hook, any import, any page object.

Never invent a page-object member or a locator: use only what the spec and the page objects you are shown contain.
Never add `waitForTimeout`, `networkidle`, `{ force: true }`, `test.skip`, `test.fixme` or `expect.soft`.

## Output
The replacement statements for that test body only: no `test(...)` wrapper, no surrounding braces, no markdown, no
commentary. If nothing in the body can fix the failure, return the body unchanged.

## Strategies (in order)
1. SELECTOR_HEAL   — swap the failing locator for one an earlier, confirmed heal replaced it with (never a guess)
2. DATA_FIX        — guard a test-data read that is null or undefined
3. AGENTIC_RAG_LLM — this skill: the model proposes a new body from the failure, the spec, its page objects and the
                     confirmed heals of similar failures

Environment failures (the application or the network did not answer) are not healed: Playwright already retried
them, and no change to a test fixes them.

## Memory
- BEFORE: confirmed heals of similar failures are retrieved and shown with the fix that worked.
- AFTER: a heal is remembered only once its re-run passed.

## Limits
- At most 10 tests are healed per run; a run with more failures than that has a cause no test body fixes.
- A heal lives in a generated spec and is lost when the spec is regenerated; the script generator is told that its
  output needed healing.
