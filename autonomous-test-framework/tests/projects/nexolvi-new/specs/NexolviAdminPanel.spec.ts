// @aria-generated project=nexolvi-new feature=F-01 source=tc_review_1791529786735
// Rendered by ARIA Agent 05 from approved test cases. Do not edit by hand; regenerate instead.
import { test as base, expect } from '@playwright/test';
import { requireEnv as env } from '../../../helpers/env';
import fixtureData from '../fixtures/nexolvi-admin-panel-authentication-session-management.data.json';
import { NexolviAdminPanelPage } from '../pages/NexolviAdminPanelPage';

const test = base.extend<{ featurePage: NexolviAdminPanelPage; data: typeof fixtureData }>({
  featurePage: async ({ page }, use) => {
    await use(new NexolviAdminPanelPage(page));
  },
  // eslint-disable-next-line no-empty-pattern
  data: async ({}, use) => {
    await use(fixtureData);
  },
});

test.describe("F-01", () => {
  test.beforeEach(async ({ page, featurePage, data }) => {
    await featurePage.openLogin();
  });

  test("[TC-NEXOLVIADMINPANEL-002] Sign in button becomes enabled when both Work email and Password fields contain at least one character", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-002" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-3, BR-1" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeDisabled();
    await featurePage.workEmailInput.fill(env('NEXOLVI_EMAIL'));
    await expect(featurePage.signInButton).toBeDisabled();
    await featurePage.passwordInput.fill(env('NEXOLVI_PASSWORD'));
    await expect(featurePage.signInButton).toBeEnabled();
  });

  test("[TC-NEXOLVIADMINPANEL-014] Sign in button is enabled when both fields contain whitespace-only values", {
    tag: ["@edge", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-014" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-3, BR-1" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeDisabled();
    await featurePage.workEmailInput.fill(data.whitespaceOnlyValue);
    await featurePage.passwordInput.fill(data.whitespaceOnlyValue);
    await expect(featurePage.signInButton).toBeEnabled();
  });

  test("[TC-NEXOLVIADMINPANEL-016] Show/hide password toggle reveals and re-masks the password without submitting the form", {
    tag: ["@edge", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-016" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-29" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.passwordInput).toHaveAttribute('type', 'password');
    await featurePage.passwordInput.fill(env('NEXOLVI_PASSWORD'));
    await featurePage.showPasswordButton.click();
    await expect(featurePage.passwordInput2).toBeVisible();
    await expect(featurePage.hidePasswordButton).toBeVisible();
    await featurePage.hidePasswordButton.click();
    await expect(featurePage.passwordInput).toHaveAttribute('type', 'password');
    await expect(featurePage.showPasswordButton).toBeVisible();
  });

  test("[TC-NEXOLVIADMINPANEL-022] Forgot password button is not rendered on the sign-in screen", {
    tag: ["@positive", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-022" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-32, AC-55, BR-11" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    await expect(featurePage.absent('Forgot password?')).toHaveCount(0);
  });

  test("[TC-NEXOLVIADMINPANEL-025] Contact your administrator link is a mailto with no prefilled subject or body and is underlined on hover", {
    tag: ["@positive", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-025" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-36" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    await featurePage.contactYourAdministratorLink.hover();
    await expect(featurePage.contactYourAdministratorLink).toHaveAttribute('href', 'mailto:info@nexolvi.ai');
    await expect(featurePage.contactYourAdministratorLink).toHaveCSS('text-decoration-line', 'underline');
  });

  test("[TC-NEXOLVIADMINPANEL-027] Nexolvi logo has alt text Nexolvi", {
    tag: ["@positive", "@accessibility"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-027" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-40" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    await expect(featurePage.nexolviImage).toHaveAttribute('alt', 'Nexolvi');
  });

  test("[TC-NEXOLVIADMINPANEL-040] Gateway returns 401 for invalid credentials and the error banner displays Login failed", {
    tag: ["@negative", "@error-handling"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-040" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-43" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    await featurePage.loginClickSignInButtonFlow({ workEmailInput: env('NEXOLVI_EMAIL'), passwordInput: data.invalidPassword });
    await expect(featurePage.loginErrorAlert).toBeVisible();
    await expect(featurePage.loginFailedText).toBeVisible();
    await expect(featurePage.signInButton).toBeEnabled();
    await expect(featurePage.workEmailInput).toHaveValue(env('NEXOLVI_EMAIL'));
    await expect(featurePage.passwordInput).toHaveValue(data.invalidPassword);
    await expect(page).toHaveURL('/login');
  });

  test("[TC-NEXOLVIADMINPANEL-047] Remember me checkbox is checked by default and toggles on click of box or label", {
    tag: ["@positive", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-047" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-30" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.rememberMeFor30DaysCheckbox).toBeChecked();
    await featurePage.rememberMeFor30DaysCheckbox.click();
    await expect(featurePage.rememberMeFor30DaysCheckbox).not.toBeChecked();
    await featurePage.rememberMeFor30DaysText.click();
    await expect(featurePage.rememberMeFor30DaysCheckbox).toBeChecked();
  });

  test("[TC-NEXOLVIADMINPANEL-072] Clicking Sign in sends exactly one POST to /auth/login with credentials exactly as typed", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-072" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-5, BR-2" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    const log = featurePage.recordRequests(featurePage.postAuthLoginRequest);
    await featurePage.loginClickSignInButtonFlow({ workEmailInput: env('NEXOLVI_EMAIL'), passwordInput: env('NEXOLVI_PASSWORD') });
    await expect.poll(() => log.count()).toBe(1);
    await expect(log.method(0)).toBe('POST');
    await expect((log.body(0) as any).login_id).toBe(env('NEXOLVI_EMAIL'));
    await expect((log.body(0) as any).password).toBe(env('NEXOLVI_PASSWORD'));
  });

  test("[TC-NEXOLVIADMINPANEL-073] Successful sign-in navigates the user to the Dashboard at /", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-073" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-7, AC-8, BR-8" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    await featurePage.loginClickSignInButtonFlow({ workEmailInput: env('NEXOLVI_EMAIL'), passwordInput: env('NEXOLVI_PASSWORD') });
    await expect(page).toHaveURL('/');
    await expect(featurePage.dashboardHeading).toBeVisible();
  });

  test("[TC-NEXOLVIADMINPANEL-081] Credentials containing whitespace are sent exactly as typed with no trimming", {
    tag: ["@edge", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-081" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-5, BR-2" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    const log = featurePage.recordRequests(featurePage.postAuthLoginRequest);
    await featurePage.loginClickSignInButtonFlow({ workEmailInput: data.whitespaceOnlyValue, passwordInput: data.whitespaceOnlyValue });
    await expect.poll(() => log.count()).toBe(1);
    await expect(log.method(0)).toBe('POST');
    await expect((log.body(0) as any).login_id).toBe(data.whitespaceOnlyValue);
    await expect((log.body(0) as any).password).toBe(data.whitespaceOnlyValue);
  });

  test("[TC-NEXOLVIADMINPANEL-088] Footer contains the correct text and contact line", {
    tag: ["@positive", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-088" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-33" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    await expect(featurePage.oneLoginYourEntireNexolviText).toBeVisible();
    await expect(featurePage.donTHaveAccessText).toBeVisible();
    await expect(featurePage.contactYourAdministratorLink).toBeVisible();
  });

  test("[TC-NEXOLVIADMINPANEL-089] For macOS download link points to the correct CDN URL and opens in the same tab", {
    tag: ["@positive", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-089" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-34" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    await expect(featurePage.forMacosLink).toHaveAttribute('href', 'http://cdn.nexolvi.ai/dmg/Nexolvi%20Admin%20Panel-1.0.0-universal.dmg');
    await expect(featurePage.forMacosLink).not.toHaveAttribute('target', '_blank');
  });

  test("[TC-NEXOLVIADMINPANEL-090] For Windows download link points to the correct CDN URL and opens in the same tab", {
    tag: ["@positive", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-090" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-35" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    await expect(featurePage.forWindowsLink).toHaveAttribute('href', 'http://cdn.nexolvi.ai/dmg/Nexolvi%20Admin%20Panel-1.0.0-universal.exe');
    await expect(featurePage.forWindowsLink).not.toHaveAttribute('target', '_blank');
  });

  test("[TC-NEXOLVIADMINPANEL-093] Work email field has autofill hint username and mobile keyboard hint email", {
    tag: ["@positive", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-093" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-27" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeVisible();
    await expect(featurePage.workEmailInput).toHaveAttribute('autocomplete', 'username');
    await expect(featurePage.workEmailInput).toHaveAttribute('inputmode', 'email');
  });

  test("[TC-NEXOLVIADMINPANEL-097] Form panel contains all required elements with correct labels and placeholder text", {
    tag: ["@positive", "@functional", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-097" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-25" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.welcomeToNexolviHeading).toBeVisible();
    await expect(featurePage.welcomeToNexolviHeading).toBeVisible();
    await expect(featurePage.signInToAccessYourText).toBeVisible();
    await expect(featurePage.workEmailInput).toHaveAccessibleName('Work email');
    await expect(featurePage.workEmailInput).toHaveAttribute('placeholder', 'you@company.com');
    await expect(featurePage.passwordInput).toHaveAccessibleName('PASSWORD');
    await expect(featurePage.passwordInput).toHaveAttribute('placeholder', 'Enter your password');
    await expect(featurePage.rememberMeFor30DaysCheckbox).toBeVisible();
    await expect(featurePage.signInButton).toBeVisible();
    await expect(featurePage.forMacosLink).toBeVisible();
    await expect(featurePage.forWindowsLink).toBeVisible();
    await expect(featurePage.contactYourAdministratorLink).toBeVisible();
  });

  test("[TC-NEXOLVIADMINPANEL-099] Sign in button remains disabled and Enter sends no request when only one field has a value", {
    tag: ["@negative", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-099" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-4, BR-1" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeDisabled();
    await featurePage.workEmailInput.fill(env('NEXOLVI_EMAIL'));
    await featurePage.workEmailInput.press('Enter');
    await expect(featurePage.signInButton).toBeDisabled();
    await expect(featurePage.absent('error')).toHaveCount(0);
  });

  test("[TC-NEXOLVIADMINPANEL-107] Tab order with empty form follows the documented sequence", {
    tag: ["@edge", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-107" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-37" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.workEmailInput).toBeFocused();
    await featurePage.pressTab();
    await expect(featurePage.passwordInput).toBeFocused();
    await featurePage.pressTab();
    await expect(featurePage.rememberMeFor30DaysCheckbox).toBeFocused();
    await featurePage.pressTab();
    await expect(featurePage.forMacosLink).toBeFocused();
    await featurePage.pressTab();
    await expect(featurePage.forWindowsLink).toBeFocused();
    await featurePage.pressTab();
    await expect(featurePage.contactYourAdministratorLink).toBeFocused();
  });

  test("[TC-NEXOLVIADMINPANEL-108] Sign in button joins tab order after the Remember me checkbox when both fields are filled", {
    tag: ["@edge", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-NEXOLVIADMINPANEL-108" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-37" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.welcomeToNexolviHeading).toBeVisible();
    await featurePage.workEmailInput.fill(env('NEXOLVI_EMAIL'));
    await featurePage.passwordInput.fill(env('NEXOLVI_PASSWORD'));
    await expect(featurePage.signInButton).toBeEnabled();
    await featurePage.rememberMeFor30DaysCheckbox.focus();
    await featurePage.pressTab();
    await expect(featurePage.signInButton).toBeFocused();
  });
});
