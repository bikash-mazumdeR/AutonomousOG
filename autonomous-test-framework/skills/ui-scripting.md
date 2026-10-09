# SKILL ADDENDUM: Mode UI (Playwright)
## Version: 5.0.0

- The body runs inside `async ({ page, featurePage, data, browser }) => { … }`.
- `featurePage` is the verified page object described by `pageContract`; use only its members.
- Start each test by navigating ONCE with the page-object `open<State>()` method that matches the test case's first
  step (or `signIn()`, below). Do this in every test, even if every test starts the same way — and never twice: a
  second identical call re-opens the page the test is already on and is rejected (DUPLICATE_NAVIGATION). The only
  statement allowed before the opening navigation is `await featurePage.installClock();` (CLOCK capability).
- A precondition or first step that needs an authenticated session ("the authenticated user is on …", "the user is
  logged in") is met by the contract's `signIn()` method, or by the `open<State>()` method whose description says it
  signs in. Call it first, in every such test. The page object reads the account from the environment itself, so the
  body passes no credentials and needs no data binding for them. Never fill the sign-in form field by field to meet
  such a precondition; when the contract has neither member, the precondition is NEEDS_CONTEXT `{ "kind": "AUTH" }`.
- A precondition that says the user has logged out is met by `signOut()` when the contract lists it (after
  `signIn()`); one that says a sign-in has failed, by `failSignIn()` when listed. Both perform the actions discovery
  verified and assert nothing; what the page then shows is asserted with contract members. When the test case lists
  `preconditionActions` with `op: "method"`, call that member exactly as listed.
- `visit<State>()` methods request that state's address directly — no sign-in, no action — for a step that says the
  user opens or navigates to an address (after logging out, say). What the application then shows — the state itself,
  or a redirect to the login page — is what the step asserts, with contract members and `verifiedStates`. Never use
  one to reach a state a step arrives at by acting, and never in place of `open<State>()` or `signIn()`.
- When the test case lists `preconditionActions`, they are the actions discovery performed to establish its precondition
  ("the user menu is open", "the user has logged out"). Perform exactly those, in that order, right after the opening
  navigation or sign-in and before step 1 — `await featurePage.<member>.<op>(<value>)` for each, with the `value`
  expression given, `await featurePage.<member>()` for an `op` of `goto` or `method` — and assert nothing for them.
  Never add to, drop from or reorder them, and never satisfy a precondition another way. A precondition with no
  `preconditionActions` is already met by the opening navigation.
- A `locator` member whose description says it is the account identifier the session signed in with represents the
  account's email or username as the page shows it. An expected result that quotes that identifier is asserted with
  `await expect(featurePage.<member>).toBeVisible()` — never with the literal value, which is account data the
  environment provides and must never be written into a test, a fixture or an assertion.
- "Signed in" and "signed out" are asserted on `pageContract.auth`: `signedInMember` is visible only once the sign-in
  has landed, `signedOutMember` only on the login form (section B2 of the shared contract).
- Steps that explicitly require a second tab or a simultaneous session (MULTI_CONTEXT capability, C2): a second tab
  of the same session with `const tab = await featurePage.openNewTab();` and `new <pageContract.pageObject>(tab)`;
  a fresh session with `browser.newContext()`; act with `Promise.all` when the steps say "at the same time"; close
  what you opened at the end.
- Accessibility expected results: assert roles, accessible names and attributes with `toHaveAttribute` /
  `toHaveAccessibleName` on contract members. Focus order (KEYBOARD_NAV capability): `await featurePage.pressTab();`
  then `await expect(featurePage.<member>).toBeFocused();` for each element in the order the step states — never
  `page.keyboard`.
- Visual/style expected results (CSS_STYLE capability): `await expect(<member>).toHaveCSS('<property>', '<value from test case>')`.
- Responsive/viewport expected results (VIEWPORT capability): `await featurePage.setViewport(<width>, <height>)`
  using the dimensions stated in the test case (height 800 when only a width is stated), then assert layout with
  contract members exactly as for any other step — never `page.setViewportSize`.
- Requests the step counts or inspects (NETWORK_OBSERVE capability): `const log = featurePage.recordRequests(featurePage.<endpoint member>);`
  before the action, then `expect(log.count()).toBe(<n>)` and the body/header reads the step states. Pick the
  endpoint member by its `triggeredBy`; never write a path. A `toBe(0)` count comes after an assertion on what the
  page shows for that step.
- Storage and time (STORAGE_READ, STORAGE_SEED, CLOCK capabilities): the helpers in C2 of the shared contract, with a
  key from `declaredStorageKeys` that the step names; `installClock()` first, `travelDays(n)` then `page.reload()`.
