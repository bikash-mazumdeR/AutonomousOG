'use strict';

/**
 * @fileoverview The application under test for the Agent 05 mutation check: a sign-in page and a dashboard, served on
 * a free local port. The correct variant behaves as the approved test cases say; every other variant breaks exactly one
 * expected result, so a generated test that still passes on it was not checking what it claims.
 *
 * The sign-in page exercises every capability the harness supports without any gateway simulation: the sign-in is a
 * real (slow) POST to /api/login whose button reads "Signing in…" while in flight, a failed sign-in shows a role=alert
 * banner and keeps the typed values, a visually hidden "Remember me" checkbox is toggled through its label and decides
 * whether the session is remembered for 30 days in local storage or kept in session storage, a "Show password" button
 * reveals the password, and the Tab order runs email → password → remember me → sign in.
 */

import * as http from 'http';
import { AddressInfo } from 'net';

/** A broken copy of the application: what it breaks, and the test cases whose expected results it breaks. */
export interface Mutant {
  id: string;
  breaks: string;
  /** Test cases that must fail on this variant. */
  killedBy: string[];
}

export const MUTANTS: readonly Mutant[] = Object.freeze([
  { id: 'message-changed', breaks: 'the error reads "Invalid email or password"', killedBy: ['TC-001', 'TC-002', 'TC-005', 'TC-011'] },
  { id: 'no-error', breaks: 'a failed sign-in shows no error', killedBy: ['TC-001', 'TC-002', 'TC-005', 'TC-011'] },
  { id: 'dismiss-broken', breaks: 'Dismiss error leaves the error on screen', killedBy: ['TC-002'] },
  { id: 'heading-renamed', breaks: 'the dashboard heading reads "Home"', killedBy: ['TC-003', 'TC-006', 'TC-007', 'TC-008'] },
  { id: 'wrong-account', breaks: 'the account menu shows another account', killedBy: ['TC-003'] },
  { id: 'any-password', breaks: 'any password signs in', killedBy: ['TC-001', 'TC-002', 'TC-011'] },
  { id: 'sign-out-broken', breaks: 'Sign out leaves the user on the dashboard', killedBy: ['TC-004'] },
  { id: 'days-29', breaks: 'Remember me stores an expiry 29 days away', killedBy: ['TC-006'] },
  { id: 'expiry-ignored', breaks: 'an expired remembered session still opens the dashboard', killedBy: ['TC-007'] },
  { id: 'session-leaks-to-local', breaks: 'without Remember me the session is still written to local storage', killedBy: ['TC-008'] },
  { id: 'tab-order-swapped', breaks: 'Tab reaches Sign in before Remember me', killedBy: ['TC-009'] },
  { id: 'checkbox-label-dead', breaks: 'clicking the Remember me label does not toggle the checkbox', killedBy: ['TC-006', 'TC-007', 'TC-010'] },
  { id: 'alert-text-changed', breaks: 'the alert reads "Sign-in failed"', killedBy: ['TC-001', 'TC-002', 'TC-005', 'TC-011'] },
  { id: 'input-trimmed', breaks: 'the typed values are trimmed before they are sent', killedBy: ['TC-005'] },
  { id: 'fields-cleared', breaks: 'a failed sign-in clears the fields', killedBy: ['TC-011'] },
]);

export const CORRECT = 'correct';

/** How long the sign-in request takes to answer, so the in-flight state is real and discovery's settle logic is exercised. */
export const SIGN_IN_DELAY_MS = 600;

/** Days a remembered session stays valid. */
export const REMEMBER_DAYS = 30;

const DAY_MS = 86400000;

interface Credentials {
  email: string;
  password: string;
}

const STYLE = `
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  label[for="remember"] { cursor: pointer; text-decoration: underline; }
  [role="alert"] { border: 1px solid #b00020; padding: 8px; }`;

function page(title: string, body: string, script: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>${STYLE}</style></head>`
    + `<body>${body}<script>${script}</script></body></html>`;
}

/** Text of the failure alert for a variant. */
function alertMessage(variant: string): string {
  if (variant === 'message-changed') return 'Invalid email or password';
  if (variant === 'alert-text-changed') return 'Sign-in failed';
  return 'Incorrect email or password';
}

function loginPage(variant: string): string {
  const rememberDays = variant === 'days-29' ? REMEMBER_DAYS - 1 : REMEMBER_DAYS;
  const labelFor = variant === 'checkbox-label-dead' ? '' : ' for="remember"';
  const tabOrder = variant === 'tab-order-swapped' ? { remember: ' tabindex="4"', signIn: ' tabindex="3"' } : { remember: '', signIn: '' };
  const sendValue = variant === 'input-trimmed' ? '(value) => value.trim()' : '(value) => value';
  const showError = variant === 'no-error' ? '' : 'alert.hidden = false; text.textContent = message;';
  const dismiss = variant === 'dismiss-broken' ? '' : 'alert.hidden = true;';
  const clearFields = variant === 'fields-cleared' ? "email.value = ''; password.value = '';" : '';
  const storeSession = variant === 'session-leaks-to-local'
    ? "localStorage.setItem('session', email.value); localStorage.setItem('sessionExpiresAt', String(Date.now() + REMEMBER_MS));"
    : "sessionStorage.setItem('session', email.value);";
  return page('Sign in', `
    <main>
      <h1>Welcome back</h1>
      <form id="form">
        <label for="email">Email</label><input id="email" type="text" inputmode="email" autocomplete="username">
        <label for="password">Password</label><input id="password" type="password" autocomplete="current-password">
        <button type="button" id="toggle" aria-label="Show password" tabindex="-1">👁</button>
        <input id="remember" type="checkbox" class="sr-only"${tabOrder.remember}><label${labelFor}>Remember me</label>
        <button type="submit" id="submit" disabled${tabOrder.signIn}>Sign in</button>
      </form>
      <div role="alert" hidden><span id="alert-text" class="message"></span> <button type="button" id="dismiss">Dismiss error</button></div>
    </main>`, `
    const REMEMBER_MS = ${rememberDays} * ${DAY_MS};
    const send = ${sendValue};
    const [form, email, password, remember, submit, toggle] = ['form', 'email', 'password', 'remember', 'submit', 'toggle'].map((id) => document.getElementById(id));
    const alert = document.querySelector('[role="alert"]');
    const text = document.getElementById('alert-text');
    const refresh = () => { submit.disabled = email.value.length === 0 || password.value.length === 0; };
    email.addEventListener('input', refresh);
    password.addEventListener('input', refresh);
    toggle.addEventListener('click', () => {
      const reveal = password.type === 'password';
      password.type = reveal ? 'text' : 'password';
      toggle.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      submit.disabled = true;
      submit.textContent = 'Signing in…';
      const response = await fetch('/api/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: send(email.value), password: send(password.value), remember: remember.checked }),
      });
      const result = await response.json().catch(() => ({}));
      submit.textContent = 'Sign in';
      if (response.ok) {
        if (remember.checked) { localStorage.setItem('session', email.value); localStorage.setItem('sessionExpiresAt', String(Date.now() + REMEMBER_MS)); }
        else { ${storeSession} }
        location.href = '/dashboard';
        return;
      }
      const message = result.message || 'Sign-in failed';
      ${showError}
      ${clearFields}
      refresh();
    });
    document.getElementById('dismiss').addEventListener('click', () => { ${dismiss} });`);
}

function dashboardPage(variant: string): string {
  const heading = variant === 'heading-renamed' ? 'Home' : 'Dashboard';
  const account = variant === 'wrong-account' ? "'someone.else@example.test'" : 'session';
  const signOut = variant === 'sign-out-broken' ? '' : "localStorage.removeItem('session'); localStorage.removeItem('sessionExpiresAt'); sessionStorage.removeItem('session'); location.href = '/login';";
  const expiryCheck = variant === 'expiry-ignored' ? 'true' : "Number(localStorage.getItem('sessionExpiresAt')) > Date.now()";
  return page(heading, `
    <header><nav aria-label="Account"><span id="account"></span> <button type="button" id="sign-out">Sign out</button></nav></header>
    <main><h1>${heading}</h1><p>Your workspace is ready.</p></main>`, `
    const remembered = localStorage.getItem('session') && (${expiryCheck}) ? localStorage.getItem('session') : null;
    const session = sessionStorage.getItem('session') || remembered;
    if (!session) { localStorage.removeItem('session'); localStorage.removeItem('sessionExpiresAt'); location.replace('/login'); }
    document.getElementById('account').textContent = ${account};
    document.getElementById('sign-out').addEventListener('click', () => { ${signOut} });`);
}

/** The running application; `variant` can be switched between test runs. */
export interface MutationApp {
  baseURL: string;
  variant: string;
  close(): Promise<void>;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => resolve(raw));
  });
}

/** Answers POST /api/login after a real delay: 200 for the one account, 401 with a message otherwise. */
async function signIn(req: http.IncomingMessage, res: http.ServerResponse, variant: string, creds: Credentials): Promise<void> {
  let body: { email?: unknown; password?: unknown } = {};
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    body = {};
  }
  await new Promise((resolve) => { setTimeout(resolve, SIGN_IN_DELAY_MS); });
  const accepted = body.email === creds.email && (variant === 'any-password' || body.password === creds.password);
  if (accepted) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
  else res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ message: alertMessage(variant) }));
}

/**
 * Serves the application on a free local port.
 * @param {Credentials} creds - The one account that signs in
 * @returns {Promise<MutationApp>}
 */
export async function startApp(creds: Credentials): Promise<MutationApp> {
  const app = { variant: CORRECT } as MutationApp;
  const server = http.createServer((req, res) => {
    const route = (req.url || '/').split('?')[0];
    if (route === '/' || route === '/login') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(loginPage(app.variant));
    } else if (route === '/dashboard') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(dashboardPage(app.variant));
    } else if (route === '/api/login' && req.method === 'POST') {
      signIn(req, res, app.variant, creds).catch(() => res.writeHead(500).end());
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  app.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  app.close = () => new Promise<void>((resolve) => { server.close(() => resolve()); });
  return app;
}
