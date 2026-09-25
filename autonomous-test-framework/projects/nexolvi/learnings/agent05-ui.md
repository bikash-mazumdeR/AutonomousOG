# Project notes — Nexolvi (Nexo Desk admin) · Agent 05 UI

These notes apply ONLY to this project. They have LOWER authority than the approved test case and
the verified page contract: they never change an expected result, a test value or a locator. When a note and the
approved test case disagree, the approved test case wins.

1. Sign-in is asynchronous and slow: the form posts to `https://api.nexolvi.ai/auth/login`, which takes roughly
   2–5 seconds to answer. While it is in flight the button becomes `signingInButton` with the text "Signing in…".
   That is a TRANSIENT state, never an end state. Do not capture it as the result of the sign-in step, do not bind
   locators from it, and do not report "no progress" while it is showing — the state that follows is the Nexo Desk
   Dashboard (valid credentials) or the login page carrying the "Login failed" alert (invalid credentials).
2. The Sign In button is disabled until BOTH the Email and Password fields hold at least one character. Any plan that
   clicks Sign In must fill both fields first; a click on the disabled button cannot advance discovery.
3. Valid credentials are never literals. They are read from the environment through the AUT profile
   (`validEmail` → `NEXOLVI_EMAIL`, `validPassword` → `NEXOLVI_PASSWORD`). A test body must reference the fixture's
   runtime binding; it must never inline the email address or the password, and it must never substitute a synthetic
   value for them — only the real account reaches the dashboard.
4. The password visibility toggle is a button whose accessible name states its NEXT action: "Show password" while the
   password is masked, and the name changes once the password is revealed. Use the locator recorded for the state you
   are in rather than reusing the masked state's locator after the toggle; assert masking with the input's `type`
   attribute (`password` vs `text`), not by reading the value.
5. Failed sign-in renders the exact text "Login failed" in the page DOM — it is not a browser dialog, so it is never
   asserted with a dialog handler. The same message is shown for all three invalid combinations (bad email, bad
   password, both), so the message text alone does not distinguish them. The message lives in a `div[role="alert"]`
   that carries NO accessible name, so discovery cannot identify it on its own; it is supplied by the AUT profile as
   the declared locator `loginErrorAlert`. Assert the message on that member.
6. After a failed sign-in the user stays on the login page; the dashboard is reached only by a successful sign-in.

## Standing findings

These notes are read for every Nexolvi requirement, and test case keys start again from the first key in each one,
so they name behaviour, never a test case key.

7. **The dashboard is served at the same address as the login page.** Signing in successfully leaves the browser at
   `/` — Nexo Desk swaps the view without changing the route, and a signed-out `/` shows the login form. So a URL is
   never evidence of which state the application is in: `await expect(page).toHaveURL('/')` holds on the login page
   AND on the dashboard, and an expected result phrased as "remains on the login page at <base url>" cannot be
   asserted with the URL alone. Prove the login state with a login-form member (`welcomeToNexolviHeading`,
   `signInButton`) or with `loginErrorAlert`, and prove the dashboard with `dashboardHeading`. See generic UI
   learnings 14 and 15.
8. **A page map may hold both views in one state.** When discovery sees the login form and the signed-in shell at `/`
   in one run, it records them as one state named `start` (the Login page map does), so the `(state: start)` comment
   of a dashboard member is unreliable there and `verifiedStates[*].urlPath` is `/` for every step. Never derive a URL
   assertion from such a state.
9. **A literal presented as the account's credential is not test text.** A step that calls a literal the valid or
   registered email or password must bind it. The real account values are replaced by their placeholders before
   generation and bound to `NEXOLVI_EMAIL` / `NEXOLVI_PASSWORD`; any other literal presented as valid (`'admin'` as
   "the valid password", say) is NOT the account's value, so inlining it silently turns a one-invalid-field case into
   an all-invalid duplicate. Report it per generic UI learning 13.
10. **A test that does not authenticate should not spend the real credentials.** Tests that only check masking, the
    eye toggle or the disabled Sign In button may still be bound to `{{validPassword}}` / `{{validEmail}}`, which puts
    the real password into traces and screenshots of tests that never sign in. That binding is Agent 02/04's to change
    (`{{anyPassword}}` / `{{anyEmail}}`); Agent 05 follows whatever the approved test case binds.
