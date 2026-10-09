// Hand-written page object for the Agent 05 mutation check's pre-generated specs (--frozen). It is shaped exactly like
// a page object Agent 05 renders from a verified page map: every locator resolves to one element of the mutation app,
// the sign-in reads the account from the environment, and the login request is an endpoint member for recordRequests().
import { Page, Locator } from '@playwright/test';
import { BasePage, Endpoint } from '../../../../tests/pages/BasePage';
import { requireEnv } from '../../../../tests/helpers/env';

/**
 * Page object for the mutation app's sign-in page and dashboard.
 */
export class MutationPage extends BasePage {
  constructor(page: Page) {
    super(page, 'MutationPage');
  }

  /** Navigate to the "start" state (/login), the sign-in form. */
  async openStart(): Promise<void> {
    await this.navigate('/login');
  }

  /** Requests the address of the "dashboard" state (/dashboard) directly; what the application shows is what the step asserts. */
  async visitDashboard(): Promise<void> {
    await this.navigate('/dashboard');
  }

  /**
   * Signs in on the "start" state with the account the environment provides (MUT_APP_EMAIL, MUT_APP_PASSWORD) and
   * lands on the "dashboard" state, returning once dashboardHeading is visible. Performs actions only and asserts nothing.
   */
  async signIn(): Promise<void> {
    await this.navigate('/login');
    await this.emailInput.fill(requireEnv('MUT_APP_EMAIL'));
    await this.passwordInput.fill(requireEnv('MUT_APP_PASSWORD'));
    await this.signInButton.click();
    await this.waitForVisible(this.dashboardHeading);
  }

  /** POST /api/login: sent once by click signInButton in state "start"; JSON body keys email, password, remember. */
  get postApiLoginRequest(): Endpoint {
    return { method: 'POST', pathPattern: '/api/login' };
  }

  /** textbox "Email" (state: start) */
  get emailInput(): Locator {
    return this.page.getByRole('textbox', { name: 'Email', exact: true });
  }

  /** password input labelled "Password" (state: start) */
  get passwordInput(): Locator {
    return this.page.getByLabel('Password', { exact: true });
  }

  /** button "Show password" (state: start) */
  get showPasswordButton(): Locator {
    return this.page.getByRole('button', { name: 'Show password', exact: true });
  }

  /** checkbox "Remember me" (state: start); visually hidden, toggled through rememberMeLabel */
  get rememberMeCheckbox(): Locator {
    return this.page.getByRole('checkbox', { name: 'Remember me', exact: true });
  }

  /** label "Remember me" (state: start): the visible control of rememberMeCheckbox */
  get rememberMeLabel(): Locator {
    return this.page.getByText('Remember me', { exact: true });
  }

  /** button "Sign in" (state: start) */
  get signInButton(): Locator {
    return this.page.getByRole('button', { name: 'Sign in', exact: true });
  }

  /** alert without an accessible name (profile-declared locator): the sign-in error banner (state: start) */
  get errorBanner(): Locator {
    return this.page.locator('div[role="alert"]');
  }

  /** The failure message inside errorBanner (state: start) */
  get errorMessageText(): Locator {
    return this.errorBanner.locator('.message');
  }

  /** button "Dismiss error" inside the error banner (state: start) */
  get dismissErrorButton(): Locator {
    return this.page.getByRole('button', { name: 'Dismiss error', exact: true });
  }

  /** heading "Dashboard" (state: dashboard) */
  get dashboardHeading(): Locator {
    return this.page.getByRole('heading', { name: 'Dashboard', exact: true });
  }

  /** The account identifier the session signed in with, as the account menu shows it (read from MUT_APP_EMAIL at runtime). */
  get accountIdentifierText(): Locator {
    return this.page.getByText(requireEnv('MUT_APP_EMAIL'), { exact: true });
  }

  /** button "Sign out" (state: dashboard) */
  get signOutButton(): Locator {
    return this.page.getByRole('button', { name: 'Sign out', exact: true });
  }
}
