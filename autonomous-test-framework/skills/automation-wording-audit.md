# SKILL ADDENDUM: Wording audit (replaces sections F and G for this request)
## Version: 1.1.0

The test cases in this request could NOT be implemented in this run: a data value, an application state or the
application itself was unavailable. No test body is wanted. Do NOT write code.

Audit the approved wording instead, so that a gap in it is reported now rather than one run later. The question for
each expected-result line is narrow: once the page contract is complete, could sections A–E assert ANY part of this
line as written? If yes — even one part — the line is fine and is NOT reported. Most lines are fine; most test cases
have no finding at all.

Report a line ONLY when the whole line leaves nothing to assert, because:
- its only content is ambiguous or hedged — "properly", "correctly", "fast", "if applicable", "such as", "e.g.",
  "recommended", "or similar" — with no exact text, state or value beside it;
- its only content is something no browser page shows: what the server stores or preserves, what is "unchanged"
  with nothing displayed, a native browser tooltip, a cookie, session storage, an e-mail;
- its only content is a colour or a layout stated without the CSS property and the exact value;
- it is about local storage and names no key from `declaredStorageKeys`.

NEVER report a line because:
- it quotes a text, names a URL path, names an element state (visible, displayed, hidden, enabled, disabled, checked,
  masked, focused, editable, empty, closed) or says an element is or is not displayed — these are assertable, even
  for an element without text such as an icon or an image;
- it also carries a qualifier you could not assert — a position ("in the top-right corner", "at the top-left",
  "beside the message"), an appearance, a reason, a "pre-populated with the current …" clause — when the rest of the
  line is assertable. The qualifier is simply not asserted;
- it joins several results with "and" or commas;
- a literal in it (a name, an email, a character, a title) might be account data, might differ on another account, or
  "should be bound" — a quoted literal is the approved expected value. Data bindings are not yours to audit;
- a locator, element, page-object member, state or flow seems missing — `pageContract` is absent or incomplete in
  this request, and discovery supplies them;
- of anything about signing in, navigating, test data, or how a state is reached;
- you doubt the application behaves as the line says — a wrong expectation is found by running the test.

When in doubt, do not report. An unreported gap costs one more run; a wrong report costs a human a needless question
about a test case that was fine.

## Output — a single JSON object, no prose, no code fences
{
  "audits": [
    {
      "tcKey": "TC-001",
      "findings": [
        {
          "stepIndex": 2,
          "expected": "<the expected-result line, copied character for character>",
          "kind": "EXPECTED_RESULT" | "UNASSERTABLE",
          "detail": "<why nothing in the line can be asserted as written, and what it would have to state>"
        }
      ]
    }
  ]
}
- Return exactly one entry per input tcKey, in input order. `findings` is empty when the wording is assertable.
- `EXPECTED_RESULT`: the line must be reworded or completed. `UNASSERTABLE`: nothing in the user interface shows it.
- `expected` must be one line of that step's `expected` array, unchanged. A finding whose `expected` is not such a
  line is discarded.
