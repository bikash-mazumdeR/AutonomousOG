'use strict';

/**
 * @fileoverview The application under test for the Agent 05 mutation check: a sign-in page and a dashboard, served on
 * a free local port. The correct variant behaves as the approved test cases say; every other variant breaks exactly one
 * expected result, so a generated test that still passes on it was not checking what it claims.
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
  { id: 'message-changed', breaks: 'the error reads "Invalid email or password"', killedBy: ['TC-001', 'TC-002'] },
  { id: 'no-error', breaks: 'a failed sign-in shows no error', killedBy: ['TC-001', 'TC-002'] },
  { id: 'dismiss-broken', breaks: 'Dismiss error leaves the error on screen', killedBy: ['TC-002'] },
  { id: 'heading-renamed', breaks: 'the dashboard heading reads "Home"', killedBy: ['TC-003'] },
  { id: 'wrong-account', breaks: 'the account menu shows another account', killedBy: ['TC-003'] },
  { id: 'any-password', breaks: 'any password signs in', killedBy: ['TC-001', 'TC-002'] },
  { id: 'sign-out-broken', breaks: 'Sign out leaves the user on the dashboard', killedBy: ['TC-004'] },
]);

export const CORRECT = 'correct';

interface Credentials {
  email: string;
  password: string;
}

function page(title: string, body: string, script: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>`
    + `<body>${body}<script>${script}</script></body></html>`;
}

function loginPage(variant: string, creds: Credentials): string {
  const message = variant === 'message-changed' ? 'Invalid email or password' : 'Incorrect email or password';
  const accepts = variant === 'any-password'
    ? `email.value === ${JSON.stringify(creds.email)}`
    : `email.value === ${JSON.stringify(creds.email)} && password.value === ${JSON.stringify(creds.password)}`;
  const showError = variant === 'no-error' ? '' : "alert.hidden = false; text.textContent = MESSAGE;";
  const dismiss = variant === 'dismiss-broken' ? '' : 'alert.hidden = true;';
  return page('Sign in', `
    <main>
      <h1>Welcome back</h1>
      <form id="form">
        <label for="email">Email</label><input id="email" type="email" autocomplete="off">
        <label for="password">Password</label><input id="password" type="password">
        <button type="submit">Sign in</button>
      </form>
      <div role="alert" hidden><span id="alert-text"></span> <button type="button" id="dismiss">Dismiss error</button></div>
    </main>`, `
    const MESSAGE = ${JSON.stringify(message)};
    const [form, email, password] = ['form', 'email', 'password'].map((id) => document.getElementById(id));
    const alert = document.querySelector('[role="alert"]');
    const text = document.getElementById('alert-text');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      setTimeout(() => {
        if (${accepts}) { localStorage.setItem('session', email.value); location.href = '/dashboard'; return; }
        ${showError}
      }, 300);
    });
    document.getElementById('dismiss').addEventListener('click', () => { ${dismiss} });`);
}

function dashboardPage(variant: string): string {
  const heading = variant === 'heading-renamed' ? 'Home' : 'Dashboard';
  const account = variant === 'wrong-account' ? "'someone.else@example.test'" : "localStorage.getItem('session')";
  const signOut = variant === 'sign-out-broken' ? '' : "localStorage.removeItem('session'); location.href = '/login';";
  return page(heading, `
    <header><nav aria-label="Account"><span id="account"></span> <button type="button" id="sign-out">Sign out</button></nav></header>
    <main><h1>${heading}</h1><p>Your workspace is ready.</p></main>`, `
    if (!localStorage.getItem('session')) location.replace('/login');
    document.getElementById('account').textContent = ${account};
    document.getElementById('sign-out').addEventListener('click', () => { ${signOut} });`);
}

/** The running application; `variant` can be switched between test runs. */
export interface MutationApp {
  baseURL: string;
  variant: string;
  close(): Promise<void>;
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
      res.writeHead(200, { 'content-type': 'text/html' }).end(loginPage(app.variant, creds));
    } else if (route === '/dashboard') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(dashboardPage(app.variant));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  app.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  app.close = () => new Promise<void>((resolve) => { server.close(() => resolve()); });
  return app;
}
