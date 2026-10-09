# Agent 05 — Generic Discovery Learnings (application-agnostic)

These lessons apply to the discovery navigation planner for every application. Actions recorded during discovery
become the verified flows every test case is generated from, so one wrong action is repeated across many tests.

## 1. Setup and navigation steps perform no element actions
A step that only opens or navigates to a page and expects elements to be displayed plans NO `fill`, `click` or
other element action. Actions that belong to a later step are never attributed to it.
- Wrong: step 1 "the user navigates to the login page" → `fill usernameInput ""`, then step 2 fills it again.
- Right: step 1 → no actions; step 2 → `fill usernameInput`, `fill passwordInput`, `click loginButton`.
A phantom action changes the recorded action sequence, so identical test cases stop matching each other and a
bogus flow (e.g. one that fills the same field twice) is published to the page object.

## 2. Every action belongs to the step whose action text describes it
Set `stepIndex` to the step that describes the interaction. Never move a value written in a later step (a username,
a password) to an earlier step.

## 3. Never fill an empty literal
`{ "literal": "" }` is not a value from the test case. "Clears the X field and enters Y" is ONE action:
`fill X` with Y (`fill` replaces the existing content). A step that only says "clears the X field" with no
following value needs an explicit empty value in the test case; otherwise return `NOT_ACHIEVABLE` with the reason.

## 4. Same described interactions, same actions
Test cases whose steps describe the same interactions must produce exactly the same action list, element by
element and step by step, so that they share one verified flow.

## 5. Never plan a credential as a literal
Rule 3 allows `{ "literal": … }` for text that appears verbatim in the test case. A working credential is the
exception: when the step presents the literal as the value the application must accept — a valid, registered or
working email, password, token or key — it is an unbound credential, not test text. Do not plan it. Set
`stopReason: "NOT_ACHIEVABLE"` and name the step and the field in `detail`, so the value is bound to an environment
variable upstream. A planned credential literal is typed into the real application, then copied into the page map,
into the arguments of every flow built from that action sequence and into every spec generated from it.
- Wrong: `{ "element": "emailInput", "op": "fill", "value": { "literal": "someone@example.com" } }` for a step that
  calls that address the registered one.
- Right: `stopReason: "NOT_ACHIEVABLE"`, `detail: "step 2 gives the registered email as a literal; it needs a binding"`.
A literal the test case supplies as invalid, throwaway or arbitrary text for a negative case is ordinary test data —
plan it as before.

## 6. `clear` empties a field; `fill` replaces its content
A step that only clears, empties or removes what a field holds is `clear` on that field — never `fill` with an empty
literal, which is not a value from the test case. "Clears the X field and enters Y" stays ONE `fill` with Y. A step
that says the field holds whitespace or spaces only is a `fill` with a literal of spaces; a step that enters "a value"
or "any value" and binds nothing is a `fill` with the `aria sample` literal, never for a credential the step calls
valid or registered.

## 7. A key press is a key name the step describes
`press` (on a field) and `pressKey` (on the page) take a key name — `Tab`, `Escape`, `Enter`, `ArrowDown`… — and the
step has to describe that key ("presses Esc" licenses `Escape`; "presses the Tab key twice" is two `pressKey Tab`
actions). A Tab-order step needs the `KEYBOARD_NAV` capability on the test case; `Enter` and `Escape` on a field need
none. Never type a key name with `fill`.

## 8. Judge the precondition by `authPhase`, not by the address
The same address is two states when it looks different with and without a session (`start` signed in,
`startSignedOut` signed out), and `alertShowing` marks the variant of a page with an alert visible. A precondition
that says the user has logged out or has no session is satisfied only when `currentState.authPhase` is `signedOut`;
"signed in" only when it is `signedIn`. Being at the login address while still signed in does not satisfy a logout
precondition — plan the sign-out, or let the harness perform the recorded `signOut` / `failSignIn` it lists under
`harnessMethods`. The harness checks the phase before step 1 and parks the test case when it does not hold.
