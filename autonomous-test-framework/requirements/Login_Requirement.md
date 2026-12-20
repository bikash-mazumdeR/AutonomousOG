# Login - Requirements (Reverse-Engineered PRD)

Evidence tags: **[UI]** observed in the running app, **[UI-SIM]** observed with the gateway response simulated in the test browser, **[CODE]** verified in source, **[API]** verified in the service layer or a real gateway response, **[DATA]** verified in types/config, **[INFERRED]** interpretation, **[UNKNOWN]** cannot be determined.

Conventions: file paths are relative to `seoai-ui/src`. `{gateway}` is the configured gateway address; it defaults to production when unset and is `https://api.nexolvi.ai` in the inspected environment. "Access context" is the response of the access-context call (tenant, super-admin flag, tenants, resources, subscriptions, menu).

---

## 1. Document Information

| Item | Value |
| --- | --- |
| Application / module | Nexolvi admin panel (`seoai-ui`) — Authentication / application shell |
| Page | Login (heading "Welcome to Nexolvi"), component `AuthPage` |
| Route | No dedicated `/login` route. The sign-in screen is rendered at **any** URL (except `/site/*`) whenever there is no live session. |
| Date | 2026-10-08 |
| Scope | The signed-out screen, sign-in, session persistence, hand-off into the application, logout, and the hidden password-reset views. Screens after sign-in are covered only as destinations. |
| Tech stack | React 19 + Vite 6, react-router-dom 7, Tailwind CSS 4, lucide-react. Plain React state; no form or validation library. |

**Source of analysis**

- **Code:** front end only. No backend source exists in the working directory, so server-side validation, lockout and rate limiting are unknown.
- **Running app:** `http://localhost:3000` in headless Chrome at 1366x800, 1150x800, 1149x800 and 390x844. The local environment calls the **production gateway**, so every real request went there.
- **Real requests:** one rejected sign-in with a non-existent login ID, and two successful sign-ins with the supplied test account ("Remember me" checked from a deep link; unchecked from `/login`), each followed by a reload, a second tab, a visit to `/login` and a real logout. Nothing was created, edited or deleted. No token, password or tenant data appears in this document.
- **Test account limits:** an ordinary tenant user in one tenant, so super-admin, tenant-owner and restricted-hours behaviour is code-only.
- **Simulated ([UI-SIM]):** every failure shape other than the real 401, sign-in with a failed access-context call, and the 30-day expiry (stamp back-dated).
- **Not exercised:** return to sign-in after a 401, expiry of the 24-hour token, repeated failed attempts, and the download links (header-only requests).

---

## 2. Overview and Access

- **Purpose:** gate the admin panel — collect a login ID and password, authenticate against the gateway, store a session in the browser and hand the user into the application. [UI][CODE]
- **Workflow:** enter "Work email" and "Password" → optionally change "Remember me for 30 days" → "Sign in" → land on `/` (Dashboard), or see an inline error and retry. [UI]
- **Access:** the page is public and makes no role, permission, tenant or feature-flag check. There is no self-service sign-up; access is granted by an administrator. A signed-in user cannot see the page. [UI][CODE]
- **Role data** is only collected at sign-in (permissions from the token, tenant and super-admin flag from the access context) for the rest of the application. [CODE]
- **After sign-in:**
  - Ordinary tenant user (the test account): Dashboard. [UI]
  - Super admin with no tenant selected: workspace selector, when the access context lists at least one tenant. [CODE]
  - Non-exempt user outside the tenant's allowed hours: full-screen "Login restricted" block. The verdict request was observed [UI]; the block itself is [CODE] only and fails open on any error.

---

## 3. Page Structure

```
Sign-in screen — full viewport, pale diagonal gradient, own vertical scroll
└── Card — white, rounded, max width 1180px; two columns at >= 1150px, stacked below
    ├── Brand panel (left / top) — hero image `/login-hero.webp` with dark overlay
    │   ├── Logo, alt "Nexolvi", not a link
    │   ├── H1 "One platform. Every business connection." (second sentence light blue)
    │   └── Three static highlights (icon + title + body)
    │       ├── "Grow and retain revenue" — "NexoCRM and Engage Flow run pipeline and
    │       │   campaigns off one customer record."
    │       ├── "Publish and serve every customer" — "CMS, Chatbots and Nexo Desk share
    │       │   the same content, context and conversation."
    │       └── "Measure and govern it all" — "Performance Plus and Platform Admin give
    │           one view of results, access and audit."
    └── Form panel (right / bottom, max width 424px)
        ├── H2 "Welcome to Nexolvi"
        ├── "Sign in to access your Nexolvi workspace."
        ├── Error banner (only when an error exists)
        ├── "Work email" field
        ├── "Password" field + show/hide icon button ("Forgot password?" hidden by flag)
        ├── "Remember me for 30 days" checkbox
        ├── "Sign in" button
        ├── "Download desktop app" caption → "For macOS" / "For Windows" links
        └── Footer: "One login. Your entire Nexolvi workspace." /
            "Don't have access? Contact your administrator"
```

- No header bar, breadcrumb, tabs, table, modal, drawer, toast or pagination. [UI]
- The hero image falls back to solid dark navy if missing. [CODE]
- The page scrolls vertically when the card is taller than the viewport (content height 993px at 1149x800 and 390x844); no horizontal scroll at 390px. [UI]

---

## 4. UI Elements

| ID | Element | Description and behaviour |
| --- | --- | --- |
| UI-01 | Browser tab title | "Nexolvi" on a fresh load. The screen sets no title, so after logout the tab keeps the previous page's title ("Dashboard \| CMS — Nexolvi") until a reload. [UI] |
| UI-02 | Error banner (`role="alert"`) | Pink box, red warning icon, dark red message, above the form. Appears with a short shake (off under reduced motion). No close button. [UI][CODE] |
| UI-03 | Work email | Text input, label shown as "WORK EMAIL", placeholder "you@company.com", auto-focused, autofill hint "username", mobile keyboard hint "email". [UI] |
| UI-04 | Password | Password input, label "PASSWORD", placeholder "Enter your password", autofill hint "current-password". Masked by default; masked characters render larger and wider once a value is present. [UI] |
| UI-05 | Show/hide password | Eye icon named "Show password"; when revealed, eye-off icon named "Hide password". Does not submit. State resets on reload. **Not reachable with Tab.** [UI] |
| UI-06 | "Forgot password?" | Text button beside the "Password" label. **Not rendered** — hard-coded flag is off. [UI][CODE] |
| UI-07 | "Remember me for 30 days" | Custom checkbox (white tick on teal), **checked by default**; box or label toggles it. The choice is not remembered after logout or reload. [UI] |
| UI-08 | "Sign in" | Full-width dark navy submit button. In flight: spinner and "Signing in…". Disabled state is faded with a not-allowed cursor. [UI] |
| UI-09 | "For macOS" / "For Windows" | Pill links with the Apple / Windows logo to `http://cdn.nexolvi.ai/dmg/Nexolvi%20Admin%20Panel-1.0.0-universal.dmg` and `…-universal.exe`. Same tab, no `download` attribute. [UI] |
| UI-10 | "Contact your administrator" | `mailto:info@nexolvi.ai`, underlined on hover, no subject or body prefilled. [UI] |
| UI-11 | Reset view (unreachable) | "Back to sign in" (returns to sign-in, clears the error and password); H2 "Reset your password"; "Enter your work email — we send a secure reset link. It expires in 15 minutes."; "Work email" input sharing its value with UI-03; "Send reset link" button, disabled while empty or in flight, showing "Sending…". [CODE] |
| UI-12 | Sent view (unreachable) | Mail icon; H2 "Check your inbox"; "If an account exists for **{address}**, a reset link is on its way." (falls back to "that address"); "Back to sign in" button. [CODE] |
| UI-13 | App loading screen | Centered spinner with "Loading..." until the session check completes; effectively instant when signed out. [CODE] |

Tab order with an empty form: Work email → Password → checkbox → For macOS → For Windows → Contact your administrator. "Sign in" joins after the checkbox only when enabled. [UI]

---

## 5. Functional Requirements

### FR-001 — Show the sign-in screen when there is no live session
- **Trigger:** loading any URL other than `/site/*` with no token in session storage, and no token in local storage or a passed 30-day expiry.
- The screen renders at the URL the visitor typed; the address bar is **not** rewritten to `/login` (observed at `/`, `/dashboard`, `/crm/leads`, `/does-not-exist`). No gateway request is made while signed out. [UI]
- Initial state: Work email focused and empty, Password empty and masked, checkbox checked, "Sign in" disabled, no banner. [UI]
- `/site/*` paths are public landing pages and never show the screen. [CODE]

### FR-002 — Enable "Sign in" and validate input
- "Sign in" is enabled only when both fields hold at least one character and no request is in flight. [UI]
- There is no other client-side validation: no email format check, trimming, length or complexity rule. **Whitespace-only values count as non-empty** and are sent as typed. [UI][CODE]
- Pressing Enter while the button is disabled does nothing — no request, no message. [UI]

### FR-003 — Submit credentials
- **Trigger:** click "Sign in" or press Enter in a field, with the button enabled.
- Any existing banner is removed. The button is disabled and shows "Signing in…"; the fields and checkbox stay editable. [UI]
- One `POST {gateway}/auth/login` is sent with `{ login_id, password }` exactly as typed. [UI][API]
- The gateway took about 3 seconds on both real sign-ins (an observation, not a target). There is no client-side timeout, cancel or retry. [UI][CODE]

### FR-004 — Successful sign-in
- **Trigger:** a 2xx response with a token at `data.accessToken`, `data.access_token`, `accessToken` or `access_token`. The real response was HTTP 200 with `data.accessToken`. [UI][CODE]
- **Steps:**
  1. User id, tenant id and permissions are read from the token (`sub`, `tenant_id`, `permissions`). The real token has **no `permissions` entry**, so the stored list is empty. [UI]
  2. The access context is fetched from `GET {gateway}/users/me/access/compact`. **Two identical requests** were sent on every real sign-in, 0.1–0.2s apart, both 200. [UI]
  3. A user record is assembled: id = token subject (fallback: typed login ID); email = typed login ID; name = the login ID text before "@"; tenant = access context, then token; super-admin = access context, otherwise **false**; permissions = token. The derived name appears in the avatar tooltip and user menu. [UI][CODE]
  4. Any previous session is removed from both storage locations, then the new one is stored (see "Remember me" below) and the access context is cached in local storage. [CODE]
  5. The tenant's permission-level catalogue is requested; it returned **403** for the test account with no visible effect. [UI]
  6. The user is navigated to `/`; the restricted-login verdict is then requested (200 observed). [UI]
- **Result:** application shell with the Dashboard, no success message. The user **always lands on `/`**; a sign-in started at `/crm/leads?po=1` ended on `/`. [UI]
- **"Remember me" checked:** token and user go to local storage with an expiry 30 days ahead; reloads and new tabs stay signed in. [UI]
- **"Remember me" unchecked:** token and user go to session storage with no expiry; a reload stays signed in, a new tab shows the sign-in screen. [UI]
- **Token lifetime:** the token is valid for **24 hours** in both modes and the front end has no refresh step. By code, the first call answered 401 after it lapses returns the user to sign-in (not observed). [UI][CODE]
- **Cookie:** the login response sets a cookie the front end never sends or reads; its contents were not examined. [UI][CODE]
- **If the access-context call fails,** sign-in still succeeds: tenant comes from the token, super-admin is false, no context is stored, and a back-off starts for later refreshes. Only a console warning is produced. [UI-SIM]

### FR-005 — Failed sign-in
- **Trigger:** non-2xx response, unusable 2xx response, or network failure.
- The banner shows one message (section 7). The button returns to enabled "Sign in", both values are kept, focus and URL do not change, and nothing is stored. [UI][UI-SIM]
- Any keystroke in either field removes the banner; toggling the checkbox or show/hide does not. [UI]
- The front end has no attempt limit, CAPTCHA, MFA, SSO or lockout UI. [CODE]

### FR-006 — Restore an existing session
- On app load with a stored token, the stored user and cached access context are applied, a background refresh of the context is attempted and the application is shown. The token is **not** validated with the server; an invalid token is found only when a later call returns 401. [CODE]
- A remembered session expires 30 days after sign-in (fixed, not sliding): the token, user and expiry are deleted and the sign-in screen is shown. The cached access context is **left** in local storage. [UI-SIM][CODE]
- Sessions stored without an expiry stamp (older builds) never expire client-side. [CODE]
- A signed-in user who visits `/login` is redirected to `/` by the catch-all route. [UI]

### FR-007 — Logout and forced sign-out
- **Logout (observed):** [UI]
  1. Avatar menu in the header (items "Profile", "Logout") → "Logout".
  2. Dialog "Log out?" with text "Are you sure you want to log out? Any unsaved changes will be lost." and buttons "Cancel" / "Log out". "Cancel" leaves the user signed in on the same page.
  3. "Log out" removes the session from both storage locations and **empties local storage completely**; non-authentication entries in session storage remain.
  4. **No request is sent to the gateway.**
  5. The address becomes `/login` (no page reload) and the sign-in screen shows in its initial state with no message. Browser Back changes the address to `/` and still shows the sign-in screen.
- **Any authenticated call returning 401** clears the session and the selected website, then hard-reloads to `/login` with no explanatory message. [CODE] — not triggered.

### FR-008 — Download and contact links
- The download links open in the same tab. Both `http://` addresses answer with a permanent redirect to `https://`; whether the files exist was not verified. [UI][API]
- "Contact your administrator" opens the mail client. [UI]

### FR-009 — Password reset (built, switched off)
- The reset view would send `POST {gateway}/auth/forgot-password` with `{ login_id }`. Any 2xx would show "Check your inbox" without confirming the account exists; a failure would show the server's message or "Could not send the reset link". [CODE]
- The entry point is hidden by a hard-coded flag; a code note says the gateway does not serve the endpoint yet. [CODE]

---

## 6. Fields and Stored Data

| Field | Type | Default | Sent as | Notes |
| --- | --- | --- | --- | --- |
| Work email | Text, required | Empty, focused | `login_id` | Deliberately free text because tenants may issue a non-email login ID. Seeds the stored email and display name. |
| Password | Password, required | Empty | `password` | Kept after a failed sign-in. |
| Remember me for 30 days | Checkbox, optional | Checked | Not sent | Selects storage location and expiry. Day count is a front-end constant (30). |

Backend validation is not verified; an unknown login ID returns 401.

**Stored in the browser on success** (key names and shapes observed): [UI][CODE]

| Key | Content | Location |
| --- | --- | --- |
| `access_token`, `token` (legacy duplicate) | The access token | Local storage if "Remember me" is checked, otherwise session storage |
| `currentUser` | `id`, `email`, `name`, `tenant_id`, `permissions`, `is_super_admin`, `access_token` (third copy of the token), `access_context` (second copy) | Same as the token |
| `auth_expires_at` | Now + 30 days | Local storage, only when "Remember me" is checked |
| `access_context` | `memberId`, `tenantId`, `tenantName`, `tenantLogo`, `tenantSlug`, `isOwner`, `isSuperAdmin`, `tenants[]`, `teamManagement`, `resources`, `subscriptions[]`, `industrySlug`, `menu[]` | **Always local storage** |
| `selectedWebsite` | `resourceId`, `name`, `level`; written by the application shell after landing | Always local storage |

---

## 7. Error Messages and States

| Response | Banner text | Evidence |
| --- | --- | --- |
| Real 401, text under `error.message` (invalid credentials) | **"Login failed"** | [UI][API] |
| Non-2xx with a top-level text `message` | That message verbatim (e.g. "Invalid credentials", "Too many attempts") | [UI-SIM] |
| Non-2xx with an object `message` | **"[object Object]"** | [UI-SIM] |
| Non-2xx with a list `message` | Items joined with commas, no spaces | [UI-SIM] |
| Non-2xx with a non-JSON body | Raw body text (e.g. "Internal Server Error") | [UI-SIM] |
| Non-2xx with an empty body | "Login failed" | [UI-SIM] |
| 2xx with an empty body | "Empty response from server" | [UI-SIM] |
| 2xx with a non-JSON body | "Invalid JSON response from server" | [UI-SIM] |
| 2xx JSON without a token | "Access token not found in login response" | [UI-SIM] |
| 2xx JSON with `message` = "Invalid credentials" | "Invalid credentials" | [UI-SIM] |
| Network failure | The browser's own text (Chrome: "Failed to fetch") | [UI-SIM] |

Other states not covered by a functional requirement:

- **Session expired or 401:** the sign-in screen appears with no explanation. [UI-SIM][CODE]
- **403 on the permission-level catalogue:** no visible effect; the user stays on the Dashboard. [UI]
- Empty, no-results, read-only and permission-denied states do not apply to this page.

---

## 8. API / Integration Requirements

| API | Trigger | Request | Response and handling |
| --- | --- | --- | --- |
| `POST {gateway}/auth/login` | "Sign in" / Enter | `{ login_id, password }`; no auth header, tenant header or correlation id [UI] | 200 `{ statusCode, data: { accessToken } }` plus an unused set-cookie header. Rejection: 401 `{ statusCode, timestamp, path, error: { message: "Invalid credentials", error: "Unauthorized", statusCode } }`. No retry or timeout. [API] |
| `GET {gateway}/users/me/access/compact` | After a token is received (twice) | Bearer token, correlation id; no tenant or user header [UI] | 200, context wrapped in `data`. Failure is non-fatal; a 5xx or network failure starts an exponential back-off (2s doubling, max 60s) for later background refreshes, which a sign-in-time call bypasses. [UI-SIM][CODE] |
| `GET {gateway}/users/tenants/{tenantId}/levels` | Once, after the access context | Auth headers | **403 for the test account**; nothing visible. [UI] |
| `GET {gateway}/crm/profile/me` | 0.3–0.6s after the token, then every 5 minutes | Bearer token, tenant and user headers [UI] | 200; the UI reads the `restrictedLogin` verdict. Fails open. [CODE] |
| `POST {gateway}/auth/forgot-password` | "Send reset link" (unreachable) | `{ login_id }`, correlation id | Body ignored; any 2xx is success. [CODE] |
| `POST {gateway}/auth/signup` | **No UI calls it** | `{ login_id, password, client_name }` | `{ message }` [CODE] |
| Logout | "Log out" confirmed | **No request is sent** [UI] | — |

Backend processing behind these endpoints (credential rules, lockout, rate limits, audit) is **[UNKNOWN]**. Production hosting rewrites every non-asset path to the app entry, so `/login` resolves on a direct visit. [DATA]

---

## 9. Non-Functional / UX Requirements

- **Responsive:** at >= 1150px two columns (brand panel about 48% wide); below that the card is edge-to-edge with the brand panel stacked above the form. Verified at 1150px, 1149px and 390px. [UI]
- **Accessibility:** labels are bound to fields; the banner is announced as an alert; the logo has alt text; decorative logos in the download links are hidden from assistive tech. The show/hide button is out of tab order, and no focus indicator was found for the custom checkbox. [UI][CODE]
- **Motion:** error shake (0.4s) and reset-view rise animation (0.28s), both off under reduced motion. [CODE]
- **Theme:** fixed light colours; the page does not follow the app theme. [CODE]
- **Resilience:** no timeout, retry or offline detection on sign-in. [CODE]
- No performance target, idle timeout or analytics tracking is defined for this page. [CODE]

---

## 10. Acceptance Criteria

Criteria describe current behaviour, including behaviour flagged as a discrepancy.

| ID | Covers | Scenario | Expected |
| --- | --- | --- | --- |
| AC-01 | FR-001 | Open `/login`, `/` or any non-`/site/` path with no session | Sign-in screen in its initial state; address bar unchanged; no gateway request |
| AC-02 | FR-002 | Only one field has a value | "Sign in" disabled; Enter sends nothing and shows no message |
| AC-03 | FR-002 | Both fields hold at least one character, including spaces only | "Sign in" enabled |
| AC-04 | UI-05 | Click the eye icon, then click again | Password shown and control named "Hide password"; then masked and "Show password" |
| AC-05 | FR-003 | Click "Sign in" with both fields filled | Exactly one POST to `/auth/login` with the typed values; button disabled and reads "Signing in…" until it resolves |
| AC-06 | FR-005 | Gateway rejects with its current 401 body | Banner "Login failed"; button enabled; values and URL unchanged; nothing stored |
| AC-07 | FR-005 | Rejection with a top-level text `message` | Banner shows that text exactly |
| AC-08 | FR-005 | Gateway unreachable | Banner shows the browser's network error text; form usable |
| AC-09 | FR-005 | 2xx that is empty, not JSON, or has no token | "Empty response from server" / "Invalid JSON response from server" / "Access token not found in login response" |
| AC-10 | FR-005 | Type in either field while a banner is shown | Banner disappears |
| AC-11 | FR-004 | Valid credentials | One sign-in request and two access-context requests; Dashboard at `/`; no success message |
| AC-12 | FR-004 | Success with "Remember me" checked | Token and user in local storage with a 30-day expiry; nothing auth-related in session storage |
| AC-13 | FR-004 | Success with "Remember me" unchecked | Token and user in session storage, no expiry; reload stays signed in; new tab shows the sign-in screen |
| AC-14 | FR-004 | Sign in after opening a deep link | User lands on `/`, not the deep link |
| AC-15 | FR-004 | Access-context call fails after a valid token | User still signed in at `/`; tenant from the token; super-admin false |
| AC-16 | FR-006 | App loads with a remembered session past its expiry | Token, user and expiry removed; sign-in screen shown |
| AC-17 | FR-006 | Visit `/login` with a live session | Redirect to `/` |
| AC-18 | FR-007 | Choose "Logout" from the avatar menu | "Log out?" dialog; "Cancel" leaves the user signed in on the same page |
| AC-19 | FR-007 | Click "Log out" in the dialog | No gateway request; local storage empty; address `/login`; sign-in screen in its initial state; Back still shows it |
| AC-20 | FR-008, FR-009 | Inspect the sign-in screen | Download links point to the configured CDN addresses; contact link is `mailto:info@nexolvi.ai`; "Forgot password?" is absent |
| AC-21 | NFR | Resize across 1150px | Side by side at >= 1150px; stacked below, brand panel first, no horizontal overflow |

---
