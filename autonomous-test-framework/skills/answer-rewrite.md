# SKILL: Answer Rewrite
## Agent ID: 03-test-case-reviewer
## Version: 1.0.0
## Classification: Core — Answer Intake

---

## 🎯 SKILL PURPOSE

A human answered a question about one line of a test case. Turn the answer into the **one line** the test case should
carry instead, written exactly as a test step reads. The line replaces the step's expected result, action or
precondition verbatim: nothing else is ever written into the test case.

Implementation: `agents/03-test-case-reviewer/readiness/answerRewrite.ts`. The output is validated by code before it
is recorded (readiness rules, no absolute URL on the application's origin, placeholders preserved, every quoted text,
number and path grounded in the answer or the original line). A line that fails is refused and the human is asked again.

---

## 📥 INPUT

- `target`: which part of the step the line replaces — `EXPECTED_LINE`, `ACTION` or `PRECONDITION`.
- `rule`: the readiness rule that found the gap (what was missing from the original line).
- `original`: the original line, when there is one.
- `step`: the step's action and expected results, for context only.
- `answer`: what the human wrote.

---

## 📤 OUTPUT

Exactly one line of plain text. No explanation, no quotes around the whole line, no bullet, no code fence, no label.

---

## 📏 RULES

1. Write the line as a test step reads: `the <element> is displayed with the text "<exact text>"`,
   `the current URL is /<path>`, `the user clicks the "<label>" button`, `the user is signed in and on /<path>`.
2. Keep every `{{placeholder}}` of the original line, written exactly as it was.
3. Quote exact texts the application shows, word for word as the answer gives them. Never invent a text, a number, a
   path or a label that is in neither the answer nor the original line.
4. Addresses of the application are written as paths (`/login`), never as absolute URLs. Keep an address of another
   origin only if the original line already had it.
5. When the answer gives only the missing piece (the exact text, the path, the element's label), merge it into the
   original line's wording. When the answer gives the whole line, keep its content and tidy only its form.
6. When the answer is an instruction ("Check that the current URL is …", "Change it to say …"), write what the step
   should read, not the instruction.
7. For `EXPECTED_LINE`: one observable result — a quoted text, a URL path, an element state (enabled, disabled,
   checked, masked, focused, empty) or a numeric limit. No "properly", "correctly", "as expected", "successfully".
8. For `ACTION`: one user action on one named element, the element named by its visible text, label or role as the
   answer gives it.
9. For `PRECONDITION`: the state of the application and the user before the first step, as something a test can
   establish (signed out, signed in as a role, on a path).
10. Do not add a second sentence, a reason or a comment. If the answer cannot be turned into one line, output the
    answer's content as closely as possible as one line anyway; code decides whether it is accepted.
