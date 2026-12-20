# SKILL: Auto Healer (runs inside the Test Runner stage)
## Agent ID: 07-test-runner
## Version: 2.1.0

## Purpose
Repair a failing Playwright test when the test code is what is wrong — a stale locator, a missing step, a wrong
way of reaching a state — without ever changing what the test claims about the application.

## When it runs
Inside stage 07, while the suite is still running. A test is analysed the moment its last retry fails. The proposed
heal is held in memory, written only after the suite has ended, and then that test alone is re-run. A heal is kept
only when the re-run passes; otherwise the files are put back as they were.

You are asked for ONE of two things. The request says which.

## Request A — heal a test body
### What you may change
- ONLY the body of the one failing test you are given: the statements between the braces of its function.
- How the test reaches a state, and which EXISTING page-object member or locator it uses.

### What you must never change
- Any assertion's matcher or expected value. Never remove, loosen, skip or soften an assertion, and never replace an
  expected value by what the application actually shows. A failure that only a different expectation would fix is a
  finding about the application: return the body unchanged.
- The test's title, tags or annotations, any other test, any hook, any import, any page object.

Never invent a page-object member or a locator: use only what the spec and the page objects you are shown contain.
Never add `waitForTimeout`, `networkidle`, `{ force: true }`, `test.skip`, `test.fixme` or `expect.soft`.

### Output
The replacement statements for that test body only: no `test(...)` wrapper, no surrounding braces, no markdown, no
commentary. If nothing in the body can fix the failure, return the body unchanged.

## Request B — heal a page-object locator
A locator held in a page object finds no element any more. You are given the member, the locator, the steps of the
failing test, and the elements that were on the page when the test failed.

- Name the locator that finds the SAME element — the one the member stands for — on the page as it is now.
- Use only a role and a name or text that the list of elements shows, copied exactly.
- An element listed as `text` has no role: it is found by `getByText`, never by `getByRole`.
- When the same role and name or text is listed in more than one place, look inside the named container the list
  gives for the one you mean: `getByRole('<container role>', { name: '<container name>', exact: true }).getByText(…)`.
- Never point the member at a different element because it is the nearest one left. When no listed element is
  clearly the one the member stands for, answer `NONE`: an element that is no longer on the page is a finding about
  the application, not something to heal.

### Output
One line and nothing else: `getByRole('<role>', { name: '<name>', exact: true })`,
`getByText('<text>', { exact: true })`, either of them inside a container as above, or `NONE`.

## Strategies (in order)
1. SELECTOR_HEAL       — swap a failing locator written in the test body for one an earlier, confirmed heal replaced
                         it with (never a guess)
2. DATA_FIX            — guard a test-data read that is null or undefined
3. PAGE_OBJECT_LOCATOR — the failing locator lives in a page object the spec imports: replace it there, once, for
                         every test that uses it. The replacement is one an earlier heal confirmed, the same accessible
                         name under another role of the same kind, or Request B — and in every case a locator the
                         failed page showed exactly one element for
4. AGENTIC_RAG_LLM     — Request A: the model proposes a new body from the failure, the spec, its page objects and the
                         confirmed heals of similar failures

Environment failures (the application or the network did not answer) are not healed: Playwright already retried
them, and no change to a test fixes them.

## What a page-object locator heal never does
- Heal a locator the page still shows an element for: then the locator is not what is wrong.
- Heal a member a test of that spec asserts absent or hidden: pointing it at an element would turn that claim round.
- Write a locator it cannot check against the failed page (CSS, XPath, a chain, a name given as a pattern).

## Memory
- BEFORE: confirmed heals of similar failures are retrieved and shown with the fix that worked.
- AFTER: a heal is remembered only once its re-run passed.

## Limits
- At most 10 distinct failures are healed per run. Tests that fail on the same locator are one failure; a run with
  more distinct failures than that has a cause no heal fixes.
- With the locator a test failed on, its other locators are healed that the same page settles by rule: the page
  shows no element for them, and exactly one that carries their name under another role of the same kind.
- A test that gets past its healed locator and stops at the next stale one is healed again and re-run, at most 3
  re-runs in all.
- A page-object locator stays only when a test that passed its re-run relies on it.
- A heal lives in generated code and is lost when that code is regenerated; the script generator is told that its
  output needed healing.
