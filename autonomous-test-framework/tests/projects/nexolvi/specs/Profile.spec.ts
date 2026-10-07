// @aria-generated project=nexolvi feature=F-01 source=tc_review_1791373292079
// Rendered by ARIA Agent 05 from approved test cases. Do not edit by hand; regenerate instead.
import { test as base, expect, Page } from '@playwright/test';
import { requireEnv as env } from '../../../helpers/env';
import fixtureData from '../fixtures/profile-feature.data.json';
import { ProfilePage } from '../pages/ProfilePage';

const test = base.extend<{ featurePage: ProfilePage; data: typeof fixtureData }>({
  featurePage: async ({ page }, use) => {
    await use(new ProfilePage(page));
  },
  // eslint-disable-next-line no-empty-pattern
  data: async ({}, use) => {
    await use(fixtureData);
  },
});

// One signed-in page shared by the tests that start behind the login form (see the session block below).
let sessionPage: Page;
const sessionTest = test.extend({
  // eslint-disable-next-line no-empty-pattern
  page: async ({}, use) => {
    await use(sessionPage);
  },
});

test.describe("F-01", () => {
  test.beforeEach(async ({ page, featurePage, data }) => {
    await featurePage.openLogin();
    await expect(featurePage.welcomeToNexolviHeading).toBeVisible();
  });

  test("[TC-PROFILE-001] Sign In button is disabled when Email field is empty and Password is populated", {
    tag: ["@negative", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-PROFILE-001" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-2, BR-4" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.passwordInput.fill(env('NEXOLVI_PASSWORD'));
    await expect(featurePage.signInButton).toBeDisabled();
  });

  test("[TC-PROFILE-002] Sign In button is disabled when Password field is empty and Email is populated", {
    tag: ["@negative", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-PROFILE-002" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-2, BR-4" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.workEmailInput.fill(env('NEXOLVI_EMAIL'));
    await expect(featurePage.signInButton).toBeDisabled();
  });

  test("[TC-PROFILE-003] Sign In button is disabled when both Email and Password fields are empty", {
    tag: ["@edge", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-PROFILE-003" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-2, BR-4" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.signInButton).toBeDisabled();
  });

  test("[TC-PROFILE-004] Valid credentials redirect the user to the Nexo Desk Dashboard", {
    tag: ["@positive", "@smoke", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-PROFILE-004" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-3" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.workEmailInput.fill(env('NEXOLVI_EMAIL'));
    await featurePage.passwordInput.fill(env('NEXOLVI_PASSWORD'));
    await featurePage.signInButton.click();
    await expect(featurePage.dashboardHeading).toBeVisible();
  });

  test("[TC-PROFILE-018] Login page displays required fields and Sign In button", {
    tag: ["@positive", "@smoke", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-PROFILE-018" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-1" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.workEmailInput).toBeVisible();
    await expect(featurePage.passwordInput).toBeVisible();
    await expect(featurePage.rememberMeFor30DaysCheckbox).toBeVisible();
    await expect(featurePage.signInButton).toBeVisible();
  });
});

// These tests start behind the login form, so they share one page and sign in once: signIn() resumes the session
// while it lasts and signs in again after a test ends it. They run in order on one worker; a failure restarts the
// worker, which opens a new page, so the tests after it still run.
sessionTest.describe("F-01 signed-in session", () => {
  sessionTest.describe.configure({ mode: 'default' });

  sessionTest.beforeAll(async ({ browser }) => {
    sessionPage = await browser.newPage();
  });

  sessionTest.afterAll(async () => {
    await sessionPage?.context().close();
  });

  sessionTest.beforeEach(async ({ page, featurePage, data }) => {
    await featurePage.openStart();
  });

  sessionTest("[TC-PROFILE-007] Clicking Profile opens My Profile modal with correct header, description, and pre-populated fields", {
    tag: ["@positive", "@smoke", "@functional", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-PROFILE-007" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-8, AC-9, AC-10, AC-11, AC-12" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.dashboardHeading).toBeVisible();
    await featurePage.bButton.click();
    await featurePage.profileMenuItem.click();
    await expect(featurePage.myProfileDialog).toBeVisible();
    await expect(featurePage.myProfileHeading).toHaveText('My Profile');
    await expect(featurePage.viewAndEditYourAccountText).toHaveText('View and edit your account information.');
    await expect(featurePage.closeButton).toBeVisible();
    await expect(featurePage.nameInput).toBeVisible();
    await expect(featurePage.emailInput).toBeVisible();
    await expect(featurePage.phoneInput).toBeVisible();
  });

  sessionTest("[TC-PROFILE-008] Name, Email, and Phone fields in My Profile modal are individually editable", {
    tag: ["@edge", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-PROFILE-008" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-13" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.bButton.click();
    await featurePage.profileMenuItem.click();
    await expect(featurePage.myProfileDialog).toBeVisible();
    await expect(featurePage.nameInput).toBeVisible();
    await expect(featurePage.emailInput).toBeVisible();
    await expect(featurePage.phoneInput).toBeVisible();
    await featurePage.nameInput.fill(data.updatedName);
    await expect(featurePage.nameInput).toHaveValue(data.updatedName);
    await featurePage.emailInput.fill(data.updatedEmail);
    await expect(featurePage.emailInput).toHaveValue(data.updatedEmail);
    await featurePage.phoneInput.fill(data.updatedPhone);
    await expect(featurePage.phoneInput).toHaveValue(data.updatedPhone);
  });

  sessionTest("[TC-PROFILE-013] Clicking the Close X button closes the My Profile modal", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-PROFILE-013" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-18" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.bButton.click();
    await featurePage.profileMenuItem.click();
    await expect(featurePage.myProfileDialog).toBeVisible();
    await featurePage.closeButton.click();
    await expect(featurePage.myProfileDialog).not.toBeVisible();
  });

  sessionTest("[TC-PROFILE-017] Non-numeric characters in Phone field shows Enter a valid phone number error", {
    tag: ["@negative", "@error-handling"],
    annotation: [
      { type: "TC Key", description: "TC-PROFILE-017" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-23, BR-3" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.bButton.click();
    await featurePage.profileMenuItem.click();
    await expect(featurePage.myProfileDialog).toBeVisible();
    await featurePage.phoneInput.fill(data.nonNumericPhone);
    await featurePage.saveChangesButton.click();
    await expect(featurePage.enterAValidPhoneNumberText).toBeVisible();
  });
});
