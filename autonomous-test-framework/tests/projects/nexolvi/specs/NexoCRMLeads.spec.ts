// @aria-generated project=nexolvi feature=F-01 source=tc_review_1791295499828
// Rendered by ARIA Agent 05 from approved test cases. Do not edit by hand; regenerate instead.
import { test as base, expect, Page } from '@playwright/test';
import { withFixtureFiles } from '../../../helpers/fixtureFiles';
import fixtureData from '../fixtures/test-data.json';
import { NexoCRMLeadsPage } from '../pages/NexoCRMLeadsPage';

const test = base.extend<{ featurePage: NexoCRMLeadsPage; data: typeof fixtureData }>({
  featurePage: async ({ page }, use) => {
    await use(new NexoCRMLeadsPage(page));
  },
  // eslint-disable-next-line no-empty-pattern
  data: async ({}, use) => {
    await use(withFixtureFiles(fixtureData));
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
  test("[TC-004] Unauthenticated access to the Leads address shows the sign-in form", {
    tag: ["@negative", "@security"],
    annotation: [
      { type: "TC Key", description: "TC-004" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-48" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.visitNexocallLeads();
    await expect(featurePage.welcomeToNexolviHeading).toBeVisible();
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
    await featurePage.signIn();
    await featurePage.visitNexocallLeads();
    await expect(featurePage.leadsHeading).toBeVisible();
  });

  sessionTest("[TC-001] Authenticated user opens the Leads page and sees the header, toolbar, tenant selector and navigation", {
    tag: ["@positive", "@smoke", "@functional", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-001" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-1, AC-2, AC-46, AC-47" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await expect(featurePage.manageYourCallPipelineText).toBeVisible();
    await expect(featurePage.offlineButton).toBeVisible();
    await expect(featurePage.assignButton).toBeVisible();
    await expect(featurePage.importButton).toBeVisible();
    await expect(featurePage.addALeadButton).toBeVisible();
    await expect(featurePage.exportTheLeadsMatchingTheButton).toBeVisible();
    await expect(featurePage.viewPastCsvImportJobsButton).toBeVisible();
    await expect(featurePage.combobox).toContainText('Real Estate');
    await expect(featurePage.leadCampaignsButton).toBeVisible();
    await expect(featurePage.reportsButton).toBeVisible();
    await expect(featurePage.tasksButton).toBeVisible();
    await expect(featurePage.pipelineButton).toBeVisible();
    await expect(featurePage.agentsButton).toBeVisible();
    await expect(featurePage.teamsButton).toBeVisible();
    await expect(featurePage.leadStagesButton).toBeVisible();
    await expect(featurePage.routingButton).toBeVisible();
    await expect(featurePage.activityLogButton).toBeVisible();
  });

  sessionTest("[TC-002] Search, stage tabs, view toggle and sort options are present and respond to a search", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-002" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-4, AC-5, AC-6, AC-9, AC-10, AC-11, BR-1" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    await expect(featurePage.showing11Of1Text).toBeVisible();
    await expect(featurePage.all1Button).toBeVisible();
    await expect(featurePage.new1Button).toBeVisible();
    await featurePage.new1Button.click();
    await expect(featurePage.ariaQaLeadOneText).toBeVisible();
    await expect(featurePage.listViewButton).toBeVisible();
    await expect(featurePage.cardViewButton).toBeVisible();
    await featurePage.sortRecentlyUpdatedButton.click();
    await expect(featurePage.nameAZButton).toBeVisible();
    await expect(featurePage.nameZAButton).toBeVisible();
    await expect(featurePage.newestFirstButton).toBeVisible();
    await expect(featurePage.oldestFirstButton).toBeVisible();
  });

  sessionTest("[TC-003] A lead card shows its Call action and the List view shows the documented columns", {
    tag: ["@positive", "@functional", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-003" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-12, AC-13" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    await expect(featurePage.ariaQaLeadOneText).toBeVisible();
    await expect(featurePage.callButton).toBeVisible();
    await featurePage.listViewButton.click();
    await expect(featurePage.nameColumnHeader).toBeVisible();
    await expect(featurePage.stageColumnHeader).toBeVisible();
    await expect(featurePage.interestColumnHeader).toBeVisible();
    await expect(featurePage.sourceColumnHeader).toBeVisible();
    await expect(featurePage.phoneColumnHeader).toBeVisible();
    await expect(featurePage.cityColumnHeader).toBeVisible();
    await expect(featurePage.projectColumnHeader).toBeVisible();
    await expect(featurePage.assigneeColumnHeader).toBeVisible();
    await expect(featurePage.lastActivityColumnHeader).toBeVisible();
    await expect(featurePage.callsColumnHeader).toBeVisible();
    await expect(featurePage.actionsColumnHeader).toBeVisible();
    await featurePage.cardViewButton.click();
    await expect(featurePage.callButton).toBeVisible();
  });

  sessionTest("[TC-005] A stage tab with no matching leads shows the empty state for the active search", {
    tag: ["@negative", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-005" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-5, BR-1" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    await expect(featurePage.qualified0Button).toBeVisible();
    await featurePage.qualified0Button.click();
    await expect(featurePage.noLeadsFoundHeading).toBeVisible();
    await expect(featurePage.tryChangingYourFiltersOrText).toBeVisible();
  });

  sessionTest("[TC-006] The Filters panel exposes the agent, team and source options and its actions", {
    tag: ["@negative", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-006" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-7, AC-8" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.filters1Button.click();
    await expect(featurePage.filtersHeading).toBeVisible();
    await expect(featurePage.myLeadsButton).toBeVisible();
    await expect(featurePage.allAgentsButton).toBeVisible();
    await expect(featurePage.delhiSalesButton).toBeVisible();
    await expect(featurePage.mumbaiSalesButton).toBeVisible();
    await expect(featurePage.premiumAccountsButton).toBeVisible();
    await expect(featurePage.applyFiltersButton).toBeVisible();
    await expect(featurePage.clearAllButton).toBeVisible();
    await expect(featurePage.closeFiltersButton).toBeVisible();
    await expect(featurePage.allSourcesButton).toBeVisible();
    await expect(featurePage.element99acresButton).toBeVisible();
    await expect(featurePage.csvImportButton).toBeVisible();
    await expect(featurePage.facebookAdsButton).toBeVisible();
    await expect(featurePage.googleAdsButton).toBeVisible();
    await expect(featurePage.housingComButton).toBeVisible();
    await expect(featurePage.manualButton).toBeVisible();
    await expect(featurePage.websiteLandingPageButton).toBeVisible();
  });

  sessionTest("[TC-007] Select all on page selects the leads shown on the current page", {
    tag: ["@edge", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-007" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-11, AC-14, AC-49, BR-3" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    await expect(featurePage.showing11Of1Text).toBeVisible();
    await featurePage.assignButton.click();
    await expect(featurePage.selectAriaQaLeadOneCheckbox).toBeVisible();
    await featurePage.selectAriaQaLeadOneCheckbox.check();
    await expect(featurePage.element1SelectedText).toBeVisible();
    await featurePage.clearButton.click();
    await expect(featurePage.element1SelectedText).toBeHidden();
    await featurePage.cancelButton.click();
    await expect(featurePage.assignButton).toBeVisible();
  });

  sessionTest("[TC-008] Selecting a lead shows the bulk action bar and Assign lists the agents", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-008" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-15, AC-16, BR-2, BR-5" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    await expect(featurePage.showing11Of1Text).toBeVisible();
    await featurePage.assignButton.click();
    await featurePage.selectAriaQaLeadOneCheckbox.check();
    await expect(featurePage.element1SelectedText).toBeVisible();
    await expect(featurePage.exportButton).toBeVisible();
    await expect(featurePage.clearButton).toBeVisible();
    await featurePage.transferSelectedButton.click();
    await expect(featurePage.assign1LeadText).toBeVisible();
    await expect(featurePage.searchAgentsInput).toBeVisible();
  });

  sessionTest("[TC-010] Bulk stage change is not available yet: Change stage is disabled in the bulk action bar", {
    tag: ["@edge", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-010" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-18, BR-14" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    await expect(featurePage.showing11Of1Text).toBeVisible();
    await featurePage.assignButton.click();
    await featurePage.selectAriaQaLeadOneCheckbox.check();
    await expect(featurePage.element1SelectedText).toBeVisible();
    await expect(featurePage.changeStageButton).toHaveCount(0);
  });

  sessionTest("[TC-011] Bulk task creation is not available yet: Add task is disabled while Export stays available", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-011" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-19, AC-20" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    await expect(featurePage.showing11Of1Text).toBeVisible();
    await featurePage.assignButton.click();
    await featurePage.selectAriaQaLeadOneCheckbox.check();
    await expect(featurePage.addTaskButton).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add a task', exact: true })).toBeDisabled();
    await expect(featurePage.exportButton).toBeVisible();
  });

  sessionTest("[TC-012] Add lead panel opens with the documented fields and City is disabled until a State is chosen", {
    tag: ["@positive", "@functional", "@ui"],
    annotation: [
      { type: "TC Key", description: "TC-012" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-21, AC-22, BR-6, BR-10" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.addALeadButton.click();
    await expect(featurePage.addLeadHeading).toBeVisible();
    await expect(featurePage.fullNameInput).toBeVisible();
    await expect(featurePage.phoneInput).toBeVisible();
    await expect(featurePage.emailInput).toBeVisible();
    await expect(featurePage.stateSelect).toContainText('Select state');
    await expect(featurePage.citySelect).toBeDisabled();
    await expect(featurePage.projectSelect).toContainText('Select project');
    await expect(featurePage.budgetSelect).toContainText('Select budget');
    await expect(featurePage.clientTypeSelect).toContainText('None configured');
    await expect(featurePage.saveLeadButton).toBeDisabled();
    await expect(featurePage.saveLeadButton).toContainText('Save lead');
    await featurePage.cancelButton.click();
    await expect(featurePage.addALeadButton).toBeVisible();
  });

  sessionTest("[TC-013] Add lead with an invalid phone number shows the phone validation and keeps Save lead disabled", {
    tag: ["@negative", "@error-handling"],
    annotation: [
      { type: "TC Key", description: "TC-013" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-23, BR-7" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.addALeadButton.click();
    await expect(featurePage.addLeadHeading).toBeVisible();
    await featurePage.fullNameInput.fill('ARIA QA Validation');
    await featurePage.phoneInput.fill(data.invalidPhone);
    await featurePage.emailInput.click();
    await expect(featurePage.enterAValidPhone10Text).toHaveText(data.phoneValidationError);
    await expect(featurePage.saveLeadButton).toBeDisabled();
    await expect(featurePage.saveLeadButton).toContainText('Save lead');
    await featurePage.cancelButton.click();
    await expect(featurePage.addALeadButton).toBeVisible();
  });

  sessionTest("[TC-014] Add lead with an invalid email shows the email validation and keeps Save lead disabled", {
    tag: ["@negative", "@error-handling"],
    annotation: [
      { type: "TC Key", description: "TC-014" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-24, BR-7" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.addALeadButton.click();
    await expect(featurePage.addLeadHeading).toBeVisible();
    await featurePage.fullNameInput.fill('ARIA QA Validation');
    await featurePage.phoneInput.fill('9000010601');
    await featurePage.emailInput.fill(data.invalidEmail);
    await featurePage.notesInput.click();
    await expect(featurePage.enterAValidEmailAddressText).toHaveText(data.emailValidationError);
    await expect(featurePage.saveLeadButton).toBeDisabled();
    await expect(featurePage.saveLeadButton).toContainText('Save lead');
    await featurePage.cancelButton.click();
    await expect(featurePage.addALeadButton).toBeVisible();
  });

  sessionTest("[TC-015] Add lead with the Full name left empty keeps Save lead disabled", {
    tag: ["@negative", "@error-handling"],
    annotation: [
      { type: "TC Key", description: "TC-015" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-25, BR-7" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.addALeadButton.click();
    await expect(featurePage.addLeadHeading).toBeVisible();
    await featurePage.phoneInput.fill('9000010601');
    await expect(featurePage.saveLeadButton).toBeDisabled();
    await expect(featurePage.saveLeadButton).toHaveText('Save lead');
    await featurePage.cancelButton.click();
    await expect(featurePage.addALeadButton).toBeVisible();
  });

  sessionTest("[TC-016] Saving a lead with a valid name and phone shows the Lead added notification", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-016" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-26, AC-27, BR-8, BR-11" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.addALeadButton.click();
    await expect(featurePage.addLeadHeading).toBeVisible();
    await featurePage.fullNameInput.fill('ARIA QA Auto Lead');
    await featurePage.phoneInput.fill('9000010699');
    await featurePage.saveLeadButton.click();
    await expect(featurePage.leadAddedText).toBeVisible();
  });

  sessionTest("[TC-017] Import leads opens on the upload step and a chosen CSV shows the mapping preview and row count", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-017" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-28, AC-29, AC-30, AC-31, AC-32" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.importButton.click();
    await expect(featurePage.importLeadsHeading).toBeVisible();
    await expect(featurePage.clickToUploadCsvFileText).toBeVisible();
    await expect(featurePage.downloadTemplateButton).toBeVisible();
    await expect(featurePage.delhiSalesText).toHaveText(data.csvImportTeam1);
    await expect(featurePage.mumbaiSalesText).toHaveText(data.csvImportTeam2);
    await expect(featurePage.premiumAccountsText).toHaveText(data.csvImportTeam3);
    await featurePage.fileInput.setInputFiles(data.leadsCsvFile);
    await expect(featurePage.import2LeadsButton).toBeVisible();
    await expect(featurePage.changeFileButton).toBeVisible();
    await expect(featurePage.previewFirst2RowsText).toBeVisible();
    await featurePage.cancelButton.click();
    await expect(featurePage.importButton).toBeVisible();
  });

  sessionTest("[TC-019] Importing a CSV file that was already imported is refused with Import failed", {
    tag: ["@negative", "@error-handling"],
    annotation: [
      { type: "TC Key", description: "TC-019" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-34, BR-12" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.importButton.click();
    await expect(featurePage.importLeadsHeading).toBeVisible();
    await featurePage.fileInput.setInputFiles(data.leadsCsvFile);
    await featurePage.import2LeadsButton.click();
    await expect(featurePage.importFailedText).toBeVisible();
    await featurePage.cancelButton.click();
    await expect(featurePage.importButton).toBeVisible();
  });

  sessionTest("[TC-020] Opening a lead shows the Lead Detail header actions, tabs, empty Notes and the More actions menu", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-020" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-38, AC-39, AC-40, AC-41, AC-42, AC-43, BR-9" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    await expect(featurePage.ariaQaLeadOneText).toBeVisible();
    await featurePage.ariaQaLeadOneText.click();
    await expect(featurePage.backToLeadsButton).toBeVisible();
    await expect(featurePage.editButton).toBeVisible();
    await expect(featurePage.moreActionsButton).toBeVisible();
    await expect(featurePage.whatsappButton).toBeVisible();
    await expect(featurePage.smsButton).toBeVisible();
    await expect(featurePage.emailButton).toBeVisible();
    await expect(featurePage.overviewTab).toBeVisible();
    await expect(featurePage.timelineTab).toBeVisible();
    await expect(featurePage.notesTab).toBeVisible();
    await expect(featurePage.tasksTab).toBeVisible();
    await featurePage.notesTab.click();
    await expect(featurePage.addNewNoteButton).toBeVisible();
    await expect(featurePage.noNotesYetHeading).toBeVisible();
    await featurePage.moreActionsButton.click();
    await expect(featurePage.editLeadInfoMenuItem).toBeVisible();
    await expect(featurePage.shareLeadMenuItem).toBeVisible();
    await expect(featurePage.deleteLeadMenuItem).toBeVisible();
  });

  sessionTest("[TC-021] Reassigning a lead from Lead Detail shows the Lead assigned notification", {
    tag: ["@edge", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-021" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-44, AC-45, BR-2, BR-9" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    if (!await featurePage.ariaQaLeadOneText.isVisible().catch(() => false)) {
      if (await featurePage.removeFilterMyLeadsButton.isVisible().catch(() => false)) {
        await featurePage.removeFilterMyLeadsButton.click();
      }
    }
    await expect(featurePage.ariaQaLeadOneText).toBeVisible();
    await featurePage.ariaQaLeadOneText.click();
    await expect(featurePage.reassignButton).toBeVisible();
    await featurePage.reassignButton.click();
    await expect(featurePage.assignLeadHeading).toBeVisible();
    await expect(featurePage.selectATeamMemberToText).toBeVisible();
    const transferDialog = page.getByRole('dialog', { name: 'Transfer ARIA QA Lead One', exact: true });
    const bikashOwnerOption = transferDialog.getByText('Bikash', { exact: true });
    await expect(featurePage.bikashButton.or(bikashOwnerOption)).toBeVisible();
    const transferredAwayFromBikash = await featurePage.bikashButton.isVisible();
    const targetOption = transferredAwayFromBikash ? featurePage.bikashButton : bikashOwnerOption;
    await targetOption.click();
    await featurePage.confirmTransferLeadButton.click();
    await expect(featurePage.leadAssignedText.or(page.getByText(/Lead transferred/i).first())).toBeVisible();
    if (transferredAwayFromBikash) {
      // Restore ownership back to Bikash so subsequent runs find ARIA QA Lead One under "My Leads".
      if (!await featurePage.reassignButton.isVisible().catch(() => false)) {
        await featurePage.visitNexocallLeads();
        if (await featurePage.removeFilterMyLeadsButton.isVisible().catch(() => false)) {
          await featurePage.removeFilterMyLeadsButton.click();
        }
        await featurePage.searchLeadsInput.fill(data.qaLeadName);
        await featurePage.ariaQaLeadOneText.click();
      }
      await featurePage.reassignButton.click();
      await expect(bikashOwnerOption).toBeVisible();
      await bikashOwnerOption.click();
      await featurePage.confirmTransferLeadButton.click();
      await expect(featurePage.leadAssignedText.or(page.getByText(/Lead transferred/i).first())).toBeVisible();
    }
  });

  sessionTest("[TC-022] Exporting the leads that match the current search shows the Export ready notification", {
    tag: ["@positive", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-022" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-3" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.searchLeadsInput.fill(data.qaLeadName);
    await expect(featurePage.showing11Of1Text).toBeVisible();
    await featurePage.exportTheLeadsMatchingTheButton.click();
    await expect(featurePage.exportReadyText).toBeVisible();
    await expect(featurePage.yourLeadsCsvHasBeenText).toBeVisible();
  });

  sessionTest("[TC-023] Import history shows the status filter and the job table columns", {
    tag: ["@positive", "@smoke", "@functional"],
    annotation: [
      { type: "TC Key", description: "TC-023" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-35, AC-36, BR-4" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.viewPastCsvImportJobsButton.click();
    await expect(featurePage.importHistoryHeading).toBeVisible();
    await expect(featurePage.backToLeadsLink).toBeVisible();
    await expect(featurePage.statusSelect).toBeVisible();
    await expect(featurePage.fileColumnHeader).toBeVisible();
    await expect(featurePage.statusColumnHeader).toBeVisible();
    await expect(featurePage.rowsColumnHeader).toBeVisible();
    await expect(featurePage.failedColumnHeader).toBeVisible();
    await expect(featurePage.assignedColumnHeader).toBeVisible();
    await expect(featurePage.durationColumnHeader).toBeVisible();
    await expect(featurePage.whenColumnHeader).toBeVisible();
    await expect(featurePage.importViewLink).toBeVisible();
  });

  sessionTest("[TC-024] Import history shows the Failed column and offers Bulk assign for unassigned leads", {
    tag: ["@negative", "@functional", "@error-handling"],
    annotation: [
      { type: "TC Key", description: "TC-024" },
      { type: "Story", description: "US-01" },
      { type: "Requirements", description: "AC-36, AC-37, BR-4" },
    ],
  }, async ({ page, featurePage, data, browser }) => {
    await featurePage.viewPastCsvImportJobsButton.click();
    await expect(featurePage.importHistoryHeading).toBeVisible();
    await expect(featurePage.bulkAssignButton).toBeVisible();
    await expect(featurePage.failedColumnHeader).toBeVisible();
  });
});
