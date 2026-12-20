// @aria-generated project=nexolvi feature=F-01 source=page-map
// Rendered from the verified page map by ARIA Agent 05. Do not edit by hand; regenerate instead.
import { Page, Locator } from '@playwright/test';
import { BasePage } from '../../../pages/BasePage';
import { requireEnv } from '../../../helpers/env';

/**
 * Page object for feature F-01. Every locator resolved to exactly one element during discovery.
 */
export class NexoCRMLeadsPage extends BasePage {
  constructor(page: Page) {
    super(page, 'NexoCRMLeadsPage');
  }

  /** Navigate to the "login" state (/login). */
  async openLogin(): Promise<void> {
    await this.navigate("/login");
  }

  /** Navigate to the "start" state (/) by signing in — it sits behind the login form (see signIn). */
  async openStart(): Promise<void> {
    await this.signIn();
  }

  /** Requests the address of the "start" state (/) directly — no sign-in, no action. What the application shows for that request (the state itself, or a redirect to the login page) is what the step then asserts. Use it only for a step that says the user opens or navigates to that address. */
  async visitStart(): Promise<void> {
    await this.navigate("/");
  }

  /** Requests the address of the "nexocallLeads" state (/nexocall/leads) directly — no sign-in, no action. What the application shows for that request (the state itself, or a redirect to the login page) is what the step then asserts. Use it only for a step that says the user opens or navigates to that address. */
  async visitNexocallLeads(): Promise<void> {
    await this.navigate("/nexocall/leads");
  }

  /** Requests the address of the "nexocallLeadsImports" state (/nexocall/leads/imports) directly — no sign-in, no action. What the application shows for that request (the state itself, or a redirect to the login page) is what the step then asserts. Use it only for a step that says the user opens or navigates to that address. */
  async visitNexocallLeadsImports(): Promise<void> {
    await this.navigate("/nexocall/leads/imports");
  }

  /**
   * Signs in on the "login" state with the account the environment provides (NEXOLVI_EMAIL, NEXOLVI_PASSWORD) and lands on the "start" state (/), returning once dashboardHeading is visible. Verified by discovery; performs actions only and asserts nothing. Call it before any step that needs an authenticated session — never fill the sign-in form with credentials yourself.
   */
  async signIn(): Promise<void> {
    if (await this.resumeSession()) return;
    await this.navigate("/login");
    await this.workEmailInput.fill(requireEnv("NEXOLVI_EMAIL"));
    await this.passwordInput.fill(requireEnv("NEXOLVI_PASSWORD"));
    await this.signInButton.click();
    await this.waitForVisible(this.dashboardHeading);
  }

  /**
   * Returns to the "start" state (/) when this page is still signed in, and
   * reports whether it was. Lets tests that share one page sign in once: after a test ends the session, signIn()
   * fills the form again. Performs actions only and asserts nothing.
   */
  async resumeSession(): Promise<boolean> {
    if (this.page.url() === 'about:blank') return false;
    await this.navigate("/");
    await this.waitForVisible(this.dashboardHeading.or(this.signInButton));
    return this.dashboardHeading.isVisible();
  }

  /** img "Nexolvi" (state: login) */
  get nexolviImage(): Locator {
    return this.page.getByRole("img", { name: "Nexolvi", exact: true });
  }

  /** heading "One platform. Every business connection." (state: login) */
  get onePlatformEveryBusinessConnectionHeading(): Locator {
    return this.page.getByRole("heading", { name: "One platform. Every business connection.", exact: true });
  }

  /** heading "Welcome to Nexolvi" (state: login) */
  get welcomeToNexolviHeading(): Locator {
    return this.page.getByRole("heading", { name: "Welcome to Nexolvi", exact: true });
  }

  /** textbox "Work email" (state: login) */
  get workEmailInput(): Locator {
    return this.page.getByRole("textbox", { name: "Work email", exact: true });
  }

  /** password input "PASSWORD" (state: login) */
  get passwordInput(): Locator {
    return this.page.getByPlaceholder("Enter your password", { exact: true });
  }

  /** button "Show password" (state: login) */
  get showPasswordButton(): Locator {
    return this.page.getByRole("button", { name: "Show password", exact: true });
  }

  /** checkbox "Remember me for 30 days" (state: login) */
  get rememberMeFor30DaysCheckbox(): Locator {
    return this.page.getByRole("checkbox", { name: "Remember me for 30 days", exact: true });
  }

  /** button "Sign in" (state: login) */
  get signInButton(): Locator {
    return this.page.getByRole("button", { name: "Sign in", exact: true });
  }

  /** link "For macOS" (state: login) */
  get forMacosLink(): Locator {
    return this.page.getByRole("link", { name: "For macOS", exact: true });
  }

  /** link "For Windows" (state: login) */
  get forWindowsLink(): Locator {
    return this.page.getByRole("link", { name: "For Windows", exact: true });
  }

  /** link "Contact your administrator" (state: login) */
  get contactYourAdministratorLink(): Locator {
    return this.page.getByRole("link", { name: "Contact your administrator", exact: true });
  }

  /** button — eye icon that toggles password visibility; its accessible name states the next action, so this matches it in both the masked and revealed states (state: login) */
  get passwordVisibilityToggle(): Locator {
    return this.page.locator("button[aria-label=\"Show password\"], button[aria-label=\"Hide password\"]");
  }

  /** div — static text (state: login) */
  get growAndRetainRevenueText(): Locator {
    return this.page.getByText("Grow and retain revenue", { exact: true });
  }

  /** div — static text (state: login) */
  get nexocrmAndEngageFlowRunText(): Locator {
    return this.page.getByText("NexoCRM and Engage Flow run pipeline and campaigns off one customer record.", { exact: true });
  }

  /** div — static text (state: login) */
  get publishAndServeEveryCustomerText(): Locator {
    return this.page.getByText("Publish and serve every customer", { exact: true });
  }

  /** div — static text (state: login) */
  get cmsChatbotsAndNexoDeskText(): Locator {
    return this.page.getByText("CMS, Chatbots and Nexo Desk share the same content, context and conversation.", { exact: true });
  }

  /** div — static text (state: login) */
  get measureAndGovernItAllText(): Locator {
    return this.page.getByText("Measure and govern it all", { exact: true });
  }

  /** div — static text (state: login) */
  get performancePlusAndPlatformAdminText(): Locator {
    return this.page.getByText("Performance Plus and Platform Admin give one view of results, access and audit.", { exact: true });
  }

  /** p — static text (state: login) */
  get signInToAccessYourText(): Locator {
    return this.page.getByText("Sign in to access your Nexolvi workspace.", { exact: true });
  }

  /** span — static text (state: login) */
  get rememberMeFor30DaysText(): Locator {
    return this.page.getByText("Remember me for 30 days", { exact: true });
  }

  /** span — static text (state: login) */
  get oneLoginYourEntireNexolviText(): Locator {
    return this.page.getByText("One login. Your entire Nexolvi workspace.", { exact: true });
  }

  /** span — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: login) */
  get donTHaveAccessText(): Locator {
    return this.page.getByText("Don't have access?");
  }

  /** img "Nexolvi Logo" (state: start) */
  get nexolviLogoImage(): Locator {
    return this.page.getByRole("img", { name: "Nexolvi Logo", exact: true });
  }

  /** button "Engage Flow" (state: start) */
  get engageFlowButton(): Locator {
    return this.page.getByText("Engage Flow", { exact: true });
  }

  /** button "GPT" (state: start) */
  get gptButton(): Locator {
    return this.page.getByText("GPT", { exact: true });
  }

  /** button "NexoGPT" (state: start) */
  get nexogptButton(): Locator {
    return this.page.getByText("NexoGPT", { exact: true });
  }

  /** button "Affiliates" (state: start) */
  get affiliatesButton(): Locator {
    return this.page.getByText("Affiliates", { exact: true });
  }

  /** button "NexoCRM" (state: start) */
  get nexocrmButton(): Locator {
    return this.page.getByText("NexoCRM", { exact: true });
  }

  /** button "Chatbots" (state: start) */
  get chatbotsButton(): Locator {
    return this.page.getByText("Chatbots", { exact: true });
  }

  /** button "Work OS" (state: start) */
  get workOsButton(): Locator {
    return this.page.getByText("Work OS", { exact: true });
  }

  /** button "Verification System" (state: start) */
  get verificationSystemButton(): Locator {
    return this.page.getByText("Verification System", { exact: true });
  }

  /** vertical indicator in banner (state: start) */
  get combobox(): Locator {
    return this.page.getByRole("banner").locator('[aria-label="Vertical"], [title="Vertical"]');
  }

  /** button "B" (state: start) */
  get bButton(): Locator {
    return this.page.getByRole("button", { name: "B", exact: true });
  }

  /** button "Dashboard" (state: start) */
  get dashboardButton(): Locator {
    return this.page.getByRole("button", { name: "Dashboard", exact: true });
  }

  /** button "Blogs" (state: start) */
  get blogsButton(): Locator {
    return this.page.getByRole("button", { name: "Blogs", exact: true });
  }

  /** button "Authors" (state: start) */
  get authorsButton(): Locator {
    return this.page.getByRole("button", { name: "Authors", exact: true });
  }

  /** button "Pages" (state: start) */
  get pagesButton(): Locator {
    return this.page.getByRole("button", { name: "Pages", exact: true });
  }

  /** button "Media" (state: start) */
  get mediaButton(): Locator {
    return this.page.getByRole("button", { name: "Media", exact: true });
  }

  /** button "Menus" (state: start) */
  get menusButton(): Locator {
    return this.page.getByRole("button", { name: "Menus", exact: true });
  }

  /** button "Contact Requests" (state: start) */
  get contactRequestsButton(): Locator {
    return this.page.getByRole("button", { name: "Contact Requests", exact: true });
  }

  /** button "Testimonials" (state: start) */
  get testimonialsButton(): Locator {
    return this.page.getByRole("button", { name: "Testimonials", exact: true });
  }

  /** button "Releases" (state: start) */
  get releasesButton(): Locator {
    return this.page.getByRole("button", { name: "Releases", exact: true });
  }

  /** button "Media Coverage" (state: start) */
  get mediaCoverageButton(): Locator {
    return this.page.getByRole("button", { name: "Media Coverage", exact: true });
  }

  /** button "Events" (state: start) */
  get eventsButton(): Locator {
    return this.page.getByRole("button", { name: "Events", exact: true });
  }

  /** button "Team" (state: start) */
  get teamButton(): Locator {
    return this.page.getByRole("button", { name: "Team", exact: true });
  }

  /** button "Subscribers" (state: start) */
  get subscribersButton(): Locator {
    return this.page.getByRole("button", { name: "Subscribers", exact: true });
  }

  /** button "FAQs" (state: start) */
  get faqsButton(): Locator {
    return this.page.getByRole("button", { name: "FAQs", exact: true });
  }

  /** button "Services" (state: start) */
  get servicesButton(): Locator {
    return this.page.getByRole("button", { name: "Services", exact: true });
  }

  /** button "Service Categories" (state: start) */
  get serviceCategoriesButton(): Locator {
    return this.page.getByRole("button", { name: "Service Categories", exact: true });
  }

  /** button "Docs Library" (state: start) */
  get docsLibraryButton(): Locator {
    return this.page.getByRole("button", { name: "Docs Library", exact: true });
  }

  /** button "Analytics" (state: start) */
  get analyticsButton(): Locator {
    return this.page.getByRole("button", { name: "Analytics", exact: true });
  }

  /** button "Site Audit" (state: start) */
  get siteAuditButton(): Locator {
    return this.page.getByRole("button", { name: "Site Audit", exact: true });
  }

  /** button "Search Console" (state: start) */
  get searchConsoleButton(): Locator {
    return this.page.getByRole("button", { name: "Search Console", exact: true });
  }

  /** button "SEO" (state: start) */
  get seoButton(): Locator {
    return this.page.getByRole("button", { name: "SEO", exact: true });
  }

  /** button "Backlinks" (state: start) */
  get backlinksButton(): Locator {
    return this.page.getByRole("button", { name: "Backlinks", exact: true });
  }

  /** button "Keywords" (state: start) */
  get keywordsButton(): Locator {
    return this.page.getByRole("button", { name: "Keywords", exact: true });
  }

  /** button "Collapse" (state: start) */
  get collapseButton(): Locator {
    return this.page.getByRole("button", { name: "Collapse", exact: true });
  }

  /** heading "Events" (post-login landing state) */
  get dashboardHeading(): Locator {
    return this.page.getByRole("heading", { name: "Events", exact: true });
  }

  /** span — static text (state: start) */
  get spanText(): Locator {
    return this.page.getByText("/", { exact: true });
  }

  /** span — static text (state: start) */
  get spanText2(): Locator {
    return this.page.getByText("›", { exact: true });
  }

  /** p — static text (state: start) */
  get websiteOverviewText(): Locator {
    return this.page.getByText("Website overview", { exact: true });
  }

  /** div — static text (state: start) */
  get sitesText(): Locator {
    return this.page.getByText("Sites", { exact: true });
  }

  /** p — static text (state: start) */
  get nexolviComText(): Locator {
    return this.page.getByText("nexolvi.com", { exact: true });
  }

  /** p — static text (state: start) */
  get element124PagesLastCrawl2Text(): Locator {
    return this.page.getByText("124 pages · Last crawl 2 hrs ago", { exact: true });
  }

  /** p — static text (state: start) */
  get blogNexolviComText(): Locator {
    return this.page.getByText("blog.nexolvi.com", { exact: true });
  }

  /** p — static text (state: start) */
  get element87PagesLastCrawl4Text(): Locator {
    return this.page.getByText("87 pages · Last crawl 4 hrs ago", { exact: true });
  }

  /** div — static text (state: start) */
  get dText(): Locator {
    return this.page.getByText("D", { exact: true });
  }

  /** p — static text (state: start) */
  get docsNexolviComText(): Locator {
    return this.page.getByText("docs.nexolvi.com", { exact: true });
  }

  /** p — static text (state: start) */
  get element213PagesLastCrawl1Text(): Locator {
    return this.page.getByText("213 pages · Last crawl 1 hr ago", { exact: true });
  }

  /** div — static text (state: start) */
  get topEventsTodayText(): Locator {
    return this.page.getByText("Top Events Today", { exact: true });
  }

  /** button "CMS" (state: nexocallLeads) */
  get cmsButton(): Locator {
    return this.page.getByText("CMS", { exact: true });
  }

  /** button "Settings" (state: nexocallLeads) */
  get settingsButton(): Locator {
    return this.page.getByText("Settings", { exact: true });
  }

  /** button "Leads" (state: nexocallLeads) */
  get leadsButton(): Locator {
    return this.page.getByRole("button", { name: "Leads", exact: true });
  }

  /** button "Import History" (state: nexocallLeads) */
  get importHistoryButton(): Locator {
    return this.page.getByRole("button", { name: "Import History", exact: true });
  }

  /** button "Lead Campaigns" (state: nexocallLeads) */
  get leadCampaignsButton(): Locator {
    return this.page.getByRole("button", { name: "Lead Campaigns", exact: true });
  }

  /** button "Reports" (state: nexocallLeads) */
  get reportsButton(): Locator {
    return this.page.getByRole("complementary").getByRole("button", { name: "Reports", exact: true });
  }

  /** button "Tasks" (state: nexocallLeads) */
  get tasksButton(): Locator {
    return this.page.getByRole("button", { name: "Tasks", exact: true });
  }

  /** button "Pipeline" (state: nexocallLeads) */
  get pipelineButton(): Locator {
    return this.page.getByRole("button", { name: "Pipeline", exact: true });
  }

  /** button "Agents" (state: nexocallLeads) */
  get agentsButton(): Locator {
    return this.page.getByRole("button", { name: "Agents", exact: true });
  }

  /** button "Teams" (state: nexocallLeads) */
  get teamsButton(): Locator {
    return this.page.getByRole("button", { name: "Teams", exact: true });
  }

  /** button "Lead Stages" (state: nexocallLeads) */
  get leadStagesButton(): Locator {
    return this.page.getByRole("button", { name: "Lead Stages", exact: true });
  }

  /** button "Routing" (state: nexocallLeads) */
  get routingButton(): Locator {
    return this.page.getByRole("button", { name: "Routing", exact: true });
  }

  /** button "Activity Log" (state: nexocallLeads) */
  get activityLogButton(): Locator {
    return this.page.getByRole("button", { name: "Activity Log", exact: true });
  }

  /** button "Profile" (state: nexocallLeads) */
  get profileButton(): Locator {
    return this.page.getByRole("button", { name: "Profile", exact: true });
  }

  /** button "Campaigns" (state: nexocallLeads) */
  get campaignsButton(): Locator {
    return this.page.getByRole("button", { name: "Campaigns", exact: true });
  }

  /** button "Leads Bulk" (state: nexocallLeads) */
  get leadsBulkButton(): Locator {
    return this.page.getByRole("button", { name: "Leads Bulk", exact: true });
  }

  /** button "Notification Config" (state: nexocallLeads) */
  get notificationConfigButton(): Locator {
    return this.page.getByRole("button", { name: "Notification Config", exact: true });
  }

  /** heading "Leads" (state: nexocallLeads) */
  get leadsHeading(): Locator {
    return this.page.getByRole("heading", { name: "Leads", exact: true });
  }

  /** button "Offline" (state: nexocallLeads) */
  get offlineButton(): Locator {
    return this.page.getByText("Offline", { exact: true });
  }

  /** button "Transfer" (state: nexocallLeads) */
  get assignButton(): Locator {
    return this.page.getByRole("button", { name: "Transfer", exact: true });
  }

  /** button "Transfer <N>" in bulk action bar (state: nexocallLeads) */
  get transferSelectedButton(): Locator {
    return this.page.getByRole("group", { name: "Bulk actions", exact: true }).getByRole("button", { name: /^Transfer \d+$/ });
  }

  /** button "Import" (state: nexocallLeads) */
  get importButton(): Locator {
    return this.page.getByRole("button", { name: "Import", exact: true });
  }

  /** button "Add a lead" (state: nexocallLeads) */
  get addALeadButton(): Locator {
    return this.page.getByRole("button", { name: "Add lead", exact: true });
  }

  /** button "Export the leads matching the current filters to CSV" (state: nexocallLeads) */
  get exportTheLeadsMatchingTheButton(): Locator {
    return this.page.getByRole("button", { name: "Export leads to CSV", exact: true });
  }

  /** button "View past CSV import jobs" (state: nexocallLeads) */
  get viewPastCsvImportJobsButton(): Locator {
    return this.page.getByRole("button", { name: "Import history", exact: true });
  }

  /** button "Remove filter My Leads" (state: nexocallLeads) */
  get removeFilterMyLeadsButton(): Locator {
    return this.page.getByRole("button", { name: "Remove filter My Leads", exact: true });
  }

  /** textbox "Search leads" (state: nexocallLeads) */
  get searchLeadsInput(): Locator {
    return this.page.getByRole("searchbox", { name: "Search leads", exact: true });
  }

  /** button "Clear all" (state: nexocallLeads) */
  get clearAllButton(): Locator {
    return this.page.getByRole("button", { name: "Clear all", exact: true });
  }

  /** button "Filters (1)" (state: nexocallLeads) */
  get filters1Button(): Locator {
    return this.page.getByRole("button", { name: "Filters (1)", exact: true });
  }

  /** button "Sort: Recently Updated" (state: nexocallLeads) */
  get sortRecentlyUpdatedButton(): Locator {
    return this.page.getByRole("group", { name: "Lead filters", exact: true }).getByRole("button", { name: "Sort: Recently updated", exact: true });
  }

  /** button "Scroll stages left" (state: nexocallLeads) */
  get scrollStagesLeftButton(): Locator {
    return this.page.getByRole("button", { name: "Scroll stages left", exact: true });
  }

  /** button "All 31" (state: nexocallLeads) */
  get all31Button(): Locator {
    return this.page.getByRole("button", { name: "All 31", exact: true });
  }

  /** button "New 15" (state: nexocallLeads) */
  get new15Button(): Locator {
    return this.page.getByRole("button", { name: "New 15", exact: true });
  }

  /** button "Contacted 4" (state: nexocallLeads) */
  get contacted4Button(): Locator {
    return this.page.getByRole("button", { name: "Contacted 4", exact: true });
  }

  /** button "Qualified 2" (state: nexocallLeads) */
  get qualified2Button(): Locator {
    return this.page.getByRole("button", { name: "Qualified 2", exact: true });
  }

  /** button "Site Visit Scheduled 0" (state: nexocallLeads) */
  get siteVisitScheduled0Button(): Locator {
    return this.page.getByRole("button", { name: "Site Visit Scheduled 0", exact: true });
  }

  /** button "Site Visited 1" (state: nexocallLeads) */
  get siteVisited1Button(): Locator {
    return this.page.getByRole("button", { name: "Site Visited 1", exact: true });
  }

  /** button "Negotiation 2" (state: nexocallLeads) */
  get negotiation2Button(): Locator {
    return this.page.getByRole("button", { name: "Negotiation 2", exact: true });
  }

  /** button "Booked 3" (state: nexocallLeads) */
  get booked3Button(): Locator {
    return this.page.getByRole("button", { name: "Booked 3", exact: true });
  }

  /** button "Lost 2" (state: nexocallLeads) */
  get lost2Button(): Locator {
    return this.page.getByRole("button", { name: "Lost 2", exact: true });
  }

  /** button "On Hold 0" (state: nexocallLeads) */
  get onHold0Button(): Locator {
    return this.page.getByRole("button", { name: "On Hold 0", exact: true });
  }

  /** button "Call Schedule 2" (state: nexocallLeads) */
  get callSchedule2Button(): Locator {
    return this.page.getByRole("button", { name: "Call Schedule 2", exact: true });
  }

  /** button "Scroll stages right" (state: nexocallLeads) */
  get scrollStagesRightButton(): Locator {
    return this.page.getByRole("button", { name: "Scroll stages right", exact: true });
  }

  /** button "24 / page" (state: nexocallLeads) */
  get element24PageButton(): Locator {
    return this.page.getByRole("button", { name: "24 / page", exact: true });
  }

  /** button "List view" (state: nexocallLeads) */
  get listViewButton(): Locator {
    return this.page.getByRole("radio", { name: "List view", exact: true });
  }

  /** button "Card view" (state: nexocallLeads) */
  get cardViewButton(): Locator {
    return this.page.getByRole("radio", { name: "Card view", exact: true });
  }

  /** button "WhatsApp Chandresh Gupta" (state: nexocallLeads) */
  get whatsappChandreshGuptaButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Chandresh Gupta", exact: true });
  }

  /** button "WhatsApp Aditya Pandey" (state: nexocallLeads) */
  get whatsappAdityaPandeyButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Aditya Pandey", exact: true });
  }

  /** button "WhatsApp Aryan Madan" (state: nexocallLeads) */
  get whatsappAryanMadanButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Aryan Madan", exact: true });
  }

  /** button "WhatsApp Aryan Mittal" (state: nexocallLeads) */
  get whatsappAryanMittalButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Aryan Mittal", exact: true });
  }

  /** button "WhatsApp Tarun Uppal" (state: nexocallLeads) */
  get whatsappTarunUppalButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Tarun Uppal", exact: true });
  }

  /** button "WhatsApp Mira Saxena" (state: nexocallLeads) */
  get whatsappMiraSaxenaButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Mira Saxena", exact: true });
  }

  /** button "WhatsApp Krishna Bhatt" (state: nexocallLeads) */
  get whatsappKrishnaBhattButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Krishna Bhatt", exact: true });
  }

  /** button "WhatsApp Test Plus91" (state: nexocallLeads) */
  get whatsappTestPlus91Button(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Test Plus91", exact: true });
  }

  /** button "WhatsApp Pradeep Roy" (state: nexocallLeads) */
  get whatsappPradeepRoyButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Pradeep Roy", exact: true });
  }

  /** button "WhatsApp Sirisha" (state: nexocallLeads) */
  get whatsappSirishaButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Sirisha", exact: true });
  }

  /** button "WhatsApp Test Plain" (state: nexocallLeads) */
  get whatsappTestPlainButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Test Plain", exact: true });
  }

  /** button "WhatsApp Test PlusNoSpace" (state: nexocallLeads) */
  get whatsappTestPlusnospaceButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Test PlusNoSpace", exact: true });
  }

  /** button "WhatsApp Test Country12" (state: nexocallLeads) */
  get whatsappTestCountry12Button(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Test Country12", exact: true });
  }

  /** button "WhatsApp Test Hyphens" (state: nexocallLeads) */
  get whatsappTestHyphensButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Test Hyphens", exact: true });
  }

  /** button "WhatsApp Bina Bhalla" (state: nexocallLeads) */
  get whatsappBinaBhallaButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Bina Bhalla", exact: true });
  }

  /** button "WhatsApp FB Lead 1" (state: nexocallLeads) */
  get whatsappFbLead1Button(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp FB Lead 1", exact: true });
  }

  /** button "WhatsApp KAPIL KUMAR 5555" (state: nexocallLeads) */
  get whatsappKapilKumar5555Button(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp KAPIL KUMAR 5555", exact: true });
  }

  /** button "WhatsApp Ananya Deshmukh" (state: nexocallLeads) */
  get whatsappAnanyaDeshmukhButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Ananya Deshmukh", exact: true });
  }

  /** button "WhatsApp Tanvi Desai" (state: nexocallLeads) */
  get whatsappTanviDesaiButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Tanvi Desai", exact: true });
  }

  /** button "WhatsApp S" (state: nexocallLeads) */
  get whatsappSButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp S", exact: true });
  }

  /** button "WhatsApp Ayush ozontel" (state: nexocallLeads) */
  get whatsappAyushOzontelButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Ayush ozontel", exact: true });
  }

  /** button "First page" (state: nexocallLeads) */
  get firstPageButton(): Locator {
    return this.page.getByRole("button", { name: "First page", exact: true });
  }

  /** button "Previous page" (state: nexocallLeads) */
  get previousPageButton(): Locator {
    return this.page.getByRole("button", { name: "Previous page", exact: true });
  }

  /** button "1" (state: nexocallLeads) */
  get element1Button(): Locator {
    return this.page.getByRole("button", { name: "1", exact: true });
  }

  /** button "2" (state: nexocallLeads) */
  get element2Button(): Locator {
    return this.page.getByRole("button", { name: "2", exact: true });
  }

  /** button "Next page" (state: nexocallLeads) */
  get nextPageButton(): Locator {
    return this.page.getByRole("button", { name: "Next page", exact: true });
  }

  /** button "Last page" (state: nexocallLeads) */
  get lastPageButton(): Locator {
    return this.page.getByRole("button", { name: "Last page", exact: true });
  }

  /** textbox "Page number" (state: nexocallLeads) */
  get pageNumberInput(): Locator {
    return this.page.getByRole("textbox", { name: "Page number", exact: true });
  }

  /** button "Go" (state: nexocallLeads) */
  get goButton(): Locator {
    return this.page.getByRole("button", { name: "Go", exact: true });
  }

  /** button "Clear search" (state: nexocallLeads) */
  get clearSearchButton(): Locator {
    return this.page.getByRole("button", { name: "Clear search", exact: true });
  }

  /** button "All 0" (state: nexocallLeads) */
  get all0Button(): Locator {
    return this.page.getByRole("button", { name: "All 0", exact: true });
  }

  /** button "New 0" (state: nexocallLeads) */
  get new0Button(): Locator {
    return this.page.getByRole("button", { name: "New 0", exact: true });
  }

  /** button "Contacted 0" (state: nexocallLeads) */
  get contacted0Button(): Locator {
    return this.page.getByRole("button", { name: "Contacted 0", exact: true });
  }

  /** button "Qualified 0" (state: nexocallLeads) */
  get qualified0Button(): Locator {
    return this.page.getByRole("tab", { name: "Qualified 0", exact: true });
  }

  /** button "Site Visited 0" (state: nexocallLeads) */
  get siteVisited0Button(): Locator {
    return this.page.getByRole("button", { name: "Site Visited 0", exact: true });
  }

  /** button "Negotiation 0" (state: nexocallLeads) */
  get negotiation0Button(): Locator {
    return this.page.getByRole("button", { name: "Negotiation 0", exact: true });
  }

  /** button "Booked 0" (state: nexocallLeads) */
  get booked0Button(): Locator {
    return this.page.getByRole("button", { name: "Booked 0", exact: true });
  }

  /** button "Lost 0" (state: nexocallLeads) */
  get lost0Button(): Locator {
    return this.page.getByRole("button", { name: "Lost 0", exact: true });
  }

  /** button "Call Schedule 0" (state: nexocallLeads) */
  get callSchedule0Button(): Locator {
    return this.page.getByRole("button", { name: "Call Schedule 0", exact: true });
  }

  /** heading "No leads found" (state: nexocallLeads) */
  get noLeadsFoundHeading(): Locator {
    return this.page.getByText("No leads found", { exact: true });
  }

  /** button "Call Chandresh Gupta" (state: nexocallLeads) */
  get callChandreshGuptaButton(): Locator {
    return this.page.getByRole("button", { name: "Call Chandresh Gupta", exact: true });
  }

  /** button "Call Aditya Pandey" (state: nexocallLeads) */
  get callAdityaPandeyButton(): Locator {
    return this.page.getByRole("button", { name: "Call Aditya Pandey", exact: true });
  }

  /** button "Call Aryan Madan" (state: nexocallLeads) */
  get callAryanMadanButton(): Locator {
    return this.page.getByRole("button", { name: "Call Aryan Madan", exact: true });
  }

  /** button "Call Aryan Mittal" (state: nexocallLeads) */
  get callAryanMittalButton(): Locator {
    return this.page.getByRole("button", { name: "Call Aryan Mittal", exact: true });
  }

  /** button "Call Tarun Uppal" (state: nexocallLeads) */
  get callTarunUppalButton(): Locator {
    return this.page.getByRole("button", { name: "Call Tarun Uppal", exact: true });
  }

  /** button "Call Mira Saxena" (state: nexocallLeads) */
  get callMiraSaxenaButton(): Locator {
    return this.page.getByRole("button", { name: "Call Mira Saxena", exact: true });
  }

  /** button "Call Krishna Bhatt" (state: nexocallLeads) */
  get callKrishnaBhattButton(): Locator {
    return this.page.getByRole("button", { name: "Call Krishna Bhatt", exact: true });
  }

  /** button "Call Test Plus91" (state: nexocallLeads) */
  get callTestPlus91Button(): Locator {
    return this.page.getByRole("button", { name: "Call Test Plus91", exact: true });
  }

  /** button "Call Pradeep Roy" (state: nexocallLeads) */
  get callPradeepRoyButton(): Locator {
    return this.page.getByRole("button", { name: "Call Pradeep Roy", exact: true });
  }

  /** button "Call Sirisha" (state: nexocallLeads) */
  get callSirishaButton(): Locator {
    return this.page.getByRole("button", { name: "Call Sirisha", exact: true });
  }

  /** button "Call Test Plain" (state: nexocallLeads) */
  get callTestPlainButton(): Locator {
    return this.page.getByRole("button", { name: "Call Test Plain", exact: true });
  }

  /** button "Call Test PlusNoSpace" (state: nexocallLeads) */
  get callTestPlusnospaceButton(): Locator {
    return this.page.getByRole("button", { name: "Call Test PlusNoSpace", exact: true });
  }

  /** button "Call Test Country12" (state: nexocallLeads) */
  get callTestCountry12Button(): Locator {
    return this.page.getByRole("button", { name: "Call Test Country12", exact: true });
  }

  /** button "Call Test Hyphens" (state: nexocallLeads) */
  get callTestHyphensButton(): Locator {
    return this.page.getByRole("button", { name: "Call Test Hyphens", exact: true });
  }

  /** button "Call Bina Bhalla" (state: nexocallLeads) */
  get callBinaBhallaButton(): Locator {
    return this.page.getByRole("button", { name: "Call Bina Bhalla", exact: true });
  }

  /** button "Call FB Lead 1" (state: nexocallLeads) */
  get callFbLead1Button(): Locator {
    return this.page.getByRole("button", { name: "Call FB Lead 1", exact: true });
  }

  /** button "Call KAPIL KUMAR 5555" (state: nexocallLeads) */
  get callKapilKumar5555Button(): Locator {
    return this.page.getByRole("button", { name: "Call KAPIL KUMAR 5555", exact: true });
  }

  /** button "Call Ananya Deshmukh" (state: nexocallLeads) */
  get callAnanyaDeshmukhButton(): Locator {
    return this.page.getByRole("button", { name: "Call Ananya Deshmukh", exact: true });
  }

  /** button "Call Tanvi Desai" (state: nexocallLeads) */
  get callTanviDesaiButton(): Locator {
    return this.page.getByRole("button", { name: "Call Tanvi Desai", exact: true });
  }

  /** button "Call S" (state: nexocallLeads) */
  get callSButton(): Locator {
    return this.page.getByRole("button", { name: "Call S", exact: true });
  }

  /** button "Call Ayush ozontel" (state: nexocallLeads) */
  get callAyushOzontelButton(): Locator {
    return this.page.getByRole("button", { name: "Call Ayush ozontel", exact: true });
  }

  /** button "Remove filter CSV Import" (state: nexocallLeads) */
  get removeFilterCsvImportButton(): Locator {
    return this.page.getByRole("button", { name: "Remove filter CSV Import", exact: true });
  }

  /** button "Filters (2)" (state: nexocallLeads) */
  get filters2Button(): Locator {
    return this.page.getByRole("button", { name: "Filters (2)", exact: true });
  }

  /** button "All 12" (state: nexocallLeads) */
  get all12Button(): Locator {
    return this.page.getByRole("button", { name: "All 12", exact: true });
  }

  /** button "New 6" (state: nexocallLeads) */
  get new6Button(): Locator {
    return this.page.getByRole("button", { name: "New 6", exact: true });
  }

  /** button "Negotiation 1" (state: nexocallLeads) */
  get negotiation1Button(): Locator {
    return this.page.getByRole("button", { name: "Negotiation 1", exact: true });
  }

  /** button "Booked 1" (state: nexocallLeads) */
  get booked1Button(): Locator {
    return this.page.getByRole("button", { name: "Booked 1", exact: true });
  }

  /** button "Lost 1" (state: nexocallLeads) */
  get lost1Button(): Locator {
    return this.page.getByRole("button", { name: "Lost 1", exact: true });
  }

  /** button "WhatsApp Ira Chatterjee" (state: nexocallLeads) */
  get whatsappIraChatterjeeButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp Ira Chatterjee", exact: true });
  }

  /** status (state: nexocallLeads) */
  get status(): Locator {
    return this.page.getByRole("status");
  }

  /** div — status message (toast / notification) the application shows after the action that triggers it and removes on its own a few seconds later — assert it right after that action (state: nexocallLeads) */
  get exportReadyText(): Locator {
    return this.page.getByText("Export ready", { exact: true });
  }

  /** div — status message (toast / notification) the application shows after the action that triggers it and removes on its own a few seconds later — assert it right after that action (state: nexocallLeads) */
  get yourLeadsCsvHasBeenText(): Locator {
    return this.page.getByText("Your leads CSV has been downloaded.", { exact: true });
  }

  /** button "All 33" (state: nexocallLeads) */
  get all33Button(): Locator {
    return this.page.getByRole("button", { name: "All 33", exact: true });
  }

  /** button "New 17" (state: nexocallLeads) */
  get new17Button(): Locator {
    return this.page.getByRole("button", { name: "New 17", exact: true });
  }

  /** button "WhatsApp ARIA QA Lead One" (state: nexocallLeads) */
  get whatsappAriaQaLeadOneButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp ARIA QA Lead One", exact: true });
  }

  /** button "WhatsApp ARIA QA Lead Two" (state: nexocallLeads) */
  get whatsappAriaQaLeadTwoButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp ARIA QA Lead Two", exact: true });
  }

  /** div — static text (state: nexocallLeads) */
  get nText(): Locator {
    return this.page.getByText("N", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get nexocallText(): Locator {
    return this.page.getByText("nexocall", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get nexocallLeadsText(): Locator {
    return this.page.getByText("nexocall leads", { exact: true });
  }

  /** p — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeads) */
  get manageYourCallPipelineText(): Locator {
    return this.page.getByText("Manage your call pipeline.");
  }

  /** span — static text (state: nexocallLeads) */
  get element33LeadsText(): Locator {
    return this.page.getByText("33 leads", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get myLeadsText(): Locator {
    return this.page.getByText("My Leads", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get showing124Of33Text(): Locator {
    return this.page.getByText("Showing 1–24 of 33 leads", { exact: true });
  }

  /** div — static text (state: nexocallLeads) */
  get kbText(): Locator {
    return this.page.getByText("KB", { exact: true });
  }

  /** b — static text (state: nexocallLeads) */
  get krishnaBhattText(): Locator {
    return this.page.getByText("Krishna Bhatt", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get xxxxxx6012Text(): Locator {
    return this.page.getByText("xxxxxx6012", { exact: true });
  }

  /** span — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeads) */
  get suratText(): Locator {
    return this.page.getByText("Surat");
  }

  /** p — static text (state: nexocallLeads) */
  get testingText(): Locator {
    return this.page.getByText("Testing", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get bikash1CallText(): Locator {
    return this.page.getByText("Bikash · 1 call · —", { exact: true });
  }

  /** div — static text (state: nexocallLeads) */
  get kkText(): Locator {
    return this.page.getByText("KK", { exact: true });
  }

  /** b — static text (state: nexocallLeads) */
  get kapilKumar5555Text(): Locator {
    return this.page.getByText("KAPIL KUMAR 5555", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get xxxxxx2757Text(): Locator {
    return this.page.getByText("xxxxxx2757", { exact: true });
  }

  /** p — static text (state: nexocallLeads) */
  get testNoteText(): Locator {
    return this.page.getByText("Test note", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get bikash75CallsText(): Locator {
    return this.page.getByText("Bikash · 75 calls · —", { exact: true });
  }

  /** p — static text (state: nexocallLeads) */
  get testEditedText(): Locator {
    return this.page.getByText("Test edited", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get bikash2CallsText(): Locator {
    return this.page.getByText("Bikash · 2 calls · —", { exact: true });
  }

  /** span — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeads) */
  get goToPageText(): Locator {
    return this.page.getByText("Go to page");
  }

  /** b — text that is a value bound in the test data, as the page shows it — the record the test data names; it can be clicked to open that record (state: nexocallLeads) */
  get ariaQaLeadOneText(): Locator {
    return this.page.getByText("ARIA QA Lead One", { exact: true });
  }

  /** button "All 1" (state: nexocallLeads) */
  get all1Button(): Locator {
    return this.page.getByRole("tab", { name: "All 1", exact: true });
  }

  /** button "New 1" (state: nexocallLeads) */
  get new1Button(): Locator {
    return this.page.getByRole("tab", { name: "New 1", exact: true });
  }

  /** columnheader "Name" (state: nexocallLeads) */
  get nameColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Name", exact: true });
  }

  /** columnheader "Stage" (state: nexocallLeads) */
  get stageColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Stage", exact: true });
  }

  /** columnheader "Interest" (state: nexocallLeads) */
  get interestColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Interest", exact: true });
  }

  /** columnheader "Source" (state: nexocallLeads) */
  get sourceColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Source", exact: true });
  }

  /** columnheader "Phone" (state: nexocallLeads) */
  get phoneColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Phone", exact: true });
  }

  /** columnheader "City" (state: nexocallLeads) */
  get cityColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "City", exact: true });
  }

  /** columnheader "Project" (state: nexocallLeads) */
  get projectColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Project", exact: true });
  }

  /** columnheader "Assignee" (state: nexocallLeads) */
  get assigneeColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Assignee", exact: true });
  }

  /** columnheader "Last activity" (state: nexocallLeads) */
  get lastActivityColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Last activity", exact: true });
  }

  /** columnheader "Calls" (state: nexocallLeads) */
  get callsColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Calls", exact: true });
  }

  /** columnheader "Actions" (state: nexocallLeads) */
  get actionsColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Actions", exact: true });
  }

  /** button "Call ARIA QA Lead One" (state: nexocallLeads) */
  get callAriaQaLeadOneButton(): Locator {
    return this.page.getByRole("button", { name: "Call ARIA QA Lead One", exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get element1LeadText(): Locator {
    return this.page.getByText("1 lead", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get showing11Of1Text(): Locator {
    return this.page.getByText("Showing 1–1 of 1", { exact: true });
  }

  /** button "Call" (state: nexocallLeads) */
  get callButton(): Locator {
    return this.page.getByRole("button", { name: "Call", exact: true });
  }

  /** div — static text (state: nexocallLeads) */
  get aqText(): Locator {
    return this.page.getByText("AQ", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get xxxxxx0601Text(): Locator {
    return this.page.getByText("xxxxxx0601", { exact: true });
  }

  /** span — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeads) */
  get manualText(): Locator {
    return this.page.getByText("Manual");
  }

  /** span — static text (state: nexocallLeads) */
  get spanText3(): Locator {
    return this.page.getByText("·", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get bikash0CallsText(): Locator {
    return this.page.getByText("Bikash · 0 calls · —", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get element0LeadsText(): Locator {
    return this.page.getByText("0 leads", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get noLeadsText(): Locator {
    return this.page.getByText("No leads", { exact: true });
  }

  /** p — static text (state: nexocallLeads) */
  get tryChangingYourFiltersOrText(): Locator {
    return this.page.getByText("Try changing your filters or add a new lead.", { exact: true });
  }

  /** button "Cancel" (state: nexocallLeads) */
  get cancelButton(): Locator {
    return this.page.getByRole("button", { name: "Cancel", exact: true });
  }

  /** checkbox "Select all leads on this page" (state: nexocallLeads) */
  get selectAllOnPage1Checkbox(): Locator {
    return this.page.getByRole("checkbox", { name: "Select all leads on this page", exact: true });
  }

  /** button "Change stage" (state: nexocallLeads) */
  get changeStageButton(): Locator {
    return this.page.getByRole("button", { name: "Change stage", exact: true });
  }

  /** button "Add task" (state: nexocallLeads) */
  get addTaskButton(): Locator {
    return this.page.getByRole("button", { name: "Add task", exact: true });
  }

  /** button "Export" (state: nexocallLeads) */
  get exportButton(): Locator {
    return this.page.getByRole("button", { name: "Export", exact: true });
  }

  /** button "Clear" (state: nexocallLeads) */
  get clearButton(): Locator {
    return this.page.getByRole("button", { name: "Clear selection", exact: true });
  }

  /** checkbox "Select ARIA QA Lead One" (state: nexocallLeads) */
  get selectAriaQaLeadOneCheckbox(): Locator {
    return this.page.getByRole("checkbox", { name: "Select ARIA QA Lead One", exact: true });
  }

  /** b — static text (state: nexocallLeads) */
  get selectAllOnPage1Text(): Locator {
    return this.page.getByText("Select all on page (1)", { exact: true });
  }

  /** b — static text (state: nexocallLeads) */
  get element1SelectedText(): Locator {
    return this.page.getByText("1 selected", { exact: true });
  }

  /** button "WhatsApp ARIA QA Auto Lead" (state: nexocallLeads) */
  get whatsappAriaQaAutoLeadButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp ARIA QA Auto Lead", exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get element34LeadsText(): Locator {
    return this.page.getByText("34 leads", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get showing124Of34Text(): Locator {
    return this.page.getByText("Showing 1–24 of 34 leads", { exact: true });
  }

  /** div — status message (toast / notification) the application shows after the action that triggers it and removes on its own a few seconds later — assert it right after that action (state: nexocallLeads) */
  get leadAddedText(): Locator {
    return this.page.getByText("Lead added", { exact: true });
  }

  /** div — status message (toast / notification) the application shows after the action that triggers it and removes on its own a few seconds later — assert it right after that action (state: nexocallLeads) */
  get ariaQaAutoLeadCreatedText(): Locator {
    return this.page.getByText("ARIA QA Auto Lead created successfully", { exact: true });
  }

  /** button "All 34" (state: nexocallLeads) */
  get all34Button(): Locator {
    return this.page.getByRole("button", { name: "All 34", exact: true });
  }

  /** button "New 18" (state: nexocallLeads) */
  get new18Button(): Locator {
    return this.page.getByRole("button", { name: "New 18", exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get element35LeadsText(): Locator {
    return this.page.getByText("35 leads", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get showing124Of35Text(): Locator {
    return this.page.getByText("Showing 1–24 of 35 leads", { exact: true });
  }

  /** button "All 35" (state: nexocallLeads) */
  get all35Button(): Locator {
    return this.page.getByRole("button", { name: "All 35", exact: true });
  }

  /** button "New 19" (state: nexocallLeads) */
  get new19Button(): Locator {
    return this.page.getByRole("button", { name: "New 19", exact: true });
  }

  /** div — status message (toast / notification) the application shows after the action that triggers it and removes on its own a few seconds later — assert it right after that action (state: nexocallLeads) */
  get importFailedText(): Locator {
    return this.page.getByText("Import failed", { exact: true });
  }

  /** button "All 36" (state: nexocallLeads) */
  get all36Button(): Locator {
    return this.page.getByRole("button", { name: "All 36", exact: true });
  }

  /** button "New 20" (state: nexocallLeads) */
  get new20Button(): Locator {
    return this.page.getByRole("button", { name: "New 20", exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get element36LeadsText(): Locator {
    return this.page.getByText("36 leads", { exact: true });
  }

  /** span — static text (state: nexocallLeads) */
  get showing124Of36Text(): Locator {
    return this.page.getByText("Showing 1–24 of 36 leads", { exact: true });
  }

  /** dialog "Filters" (state: nexocallLeadsFiltersDialog) */
  get filtersDialog(): Locator {
    return this.page.getByRole("dialog");
  }

  /** heading "Filters" (state: nexocallLeadsFiltersDialog) */
  get filtersHeading(): Locator {
    return this.page.getByRole("heading", { name: "Filters 1 applied", exact: true });
  }

  /** button "Close filters" (state: nexocallLeadsFiltersDialog) */
  get closeFiltersButton(): Locator {
    return this.page.getByRole("button", { name: "Close", exact: true });
  }

  /** checkbox "dlf new project" (state: nexocallLeadsFiltersDialog) */
  get dlfNewProjectCheckbox(): Locator {
    return this.page.getByRole("checkbox", { name: "dlf new project", exact: true });
  }

  /** button "All sources" (state: nexocallLeadsFiltersDialog) */
  get allSourcesButton(): Locator {
    return this.page.getByRole("button", { name: "All sources", exact: true });
  }

  /** button "99acres" (state: nexocallLeadsFiltersDialog) */
  get element99acresButton(): Locator {
    return this.page.getByRole("button", { name: "99acres", exact: true });
  }

  /** button "CSV Import" (state: nexocallLeadsFiltersDialog) */
  get csvImportButton(): Locator {
    return this.page.getByRole("button", { name: "CSV Import", exact: true });
  }

  /** button "CSV Import — Delhi May" (state: nexocallLeadsFiltersDialog) */
  get csvImportDelhiMayButton(): Locator {
    return this.page.getByRole("button", { name: "CSV Import — Delhi May", exact: true });
  }

  /** button "CSV Import — Mumbai May" (state: nexocallLeadsFiltersDialog) */
  get csvImportMumbaiMayButton(): Locator {
    return this.page.getByRole("button", { name: "CSV Import — Mumbai May", exact: true });
  }

  /** button "Facebook Ads" (state: nexocallLeadsFiltersDialog) */
  get facebookAdsButton(): Locator {
    return this.page.getByRole("button", { name: "Facebook Ads", exact: true });
  }

  /** button "Facebook & Instagram Ads (Meta)" (state: nexocallLeadsFiltersDialog) */
  get facebookInstagramAdsMetaButton(): Locator {
    return this.page.getByRole("button", { name: "Facebook & Instagram Ads (Meta)", exact: true });
  }

  /** button "Google Ads" (state: nexocallLeadsFiltersDialog) */
  get googleAdsButton(): Locator {
    return this.page.getByRole("button", { name: "Google Ads", exact: true });
  }

  /** button "Housing.com" (state: nexocallLeadsFiltersDialog) */
  get housingComButton(): Locator {
    return this.page.getByRole("button", { name: "Housing.com", exact: true });
  }

  /** button "MagicBricks," (state: nexocallLeadsFiltersDialog) */
  get magicbricksButton(): Locator {
    return this.page.getByRole("button", { name: "MagicBricks,", exact: true });
  }

  /** button "Manual" (state: nexocallLeadsFiltersDialog) */
  get manualButton(): Locator {
    return this.page.getByRole("button", { name: "Manual", exact: true });
  }

  /** button "QA EE Sync Test" (state: nexocallLeadsFiltersDialog) */
  get qaEeSyncTestButton(): Locator {
    return this.page.getByRole("button", { name: "QA EE Sync Test", exact: true });
  }

  /** button "QA Local Import" (state: nexocallLeadsFiltersDialog) */
  get qaLocalImportButton(): Locator {
    return this.page.getByRole("button", { name: "QA Local Import", exact: true });
  }

  /** button "QA Test" (state: nexocallLeadsFiltersDialog) */
  get qaTestButton(): Locator {
    return this.page.getByRole("button", { name: "QA Test", exact: true });
  }

  /** button "Referrals & Channel Partners" (state: nexocallLeadsFiltersDialog) */
  get referralsChannelPartnersButton(): Locator {
    return this.page.getByRole("button", { name: "Referrals & Channel Partners", exact: true });
  }

  /** button "Website / Landing Page" (state: nexocallLeadsFiltersDialog) */
  get websiteLandingPageButton(): Locator {
    return this.page.getByRole("button", { name: "Website / Landing Page", exact: true });
  }

  /** button "My Leads" (state: nexocallLeadsFiltersDialog) */
  get myLeadsButton(): Locator {
    return this.page.getByRole("button", { name: "My leads", exact: true });
  }

  /** button "All agents" (state: nexocallLeadsFiltersDialog) */
  get allAgentsButton(): Locator {
    return this.page.getByRole("button", { name: "All agents", exact: true });
  }

  /** button "Delhi Sales" (state: nexocallLeadsFiltersDialog) */
  get delhiSalesButton(): Locator {
    return this.page.getByRole("button", { name: "Delhi Sales", exact: true });
  }

  /** button "Mumbai Sales" (state: nexocallLeadsFiltersDialog) */
  get mumbaiSalesButton(): Locator {
    return this.page.getByRole("button", { name: "Mumbai Sales", exact: true });
  }

  /** button "Premium Accounts" (state: nexocallLeadsFiltersDialog) */
  get premiumAccountsButton(): Locator {
    return this.page.getByRole("button", { name: "Premium Accounts", exact: true });
  }

  /** checkbox "Abhishek" (state: nexocallLeadsFiltersDialog) */
  get abhishekCheckbox(): Locator {
    return this.page.getByRole("checkbox", { name: "Abhishek", exact: true });
  }

  /** span — static text (state: nexocallLeadsFiltersDialog) */
  get element1AppliedText(): Locator {
    return this.page.getByText("1 applied", { exact: true });
  }

  /** span — static text (state: nexocallLeadsFiltersDialog) */
  get dlfNewProjectText(): Locator {
    return this.page.getByText("dlf new project", { exact: true });
  }

  /** span — static text (state: nexocallLeadsFiltersDialog) */
  get abhishekText(): Locator {
    return this.page.getByText("Abhishek", { exact: true });
  }

  /** span — static text (state: nexocallLeadsFiltersDialog) */
  get meText(): Locator {
    return this.page.getByText("(me)", { exact: true });
  }

  /** span — static text (state: nexocallLeadsFiltersDialog) */
  get bikashProfileText(): Locator {
    return this.page.getByText("Bikash Profile", { exact: true });
  }

  /** span — static text (state: nexocallLeadsFiltersDialog) */
  get kapilText(): Locator {
    return this.page.getByText("Kapil", { exact: true });
  }

  /** span — static text (state: nexocallLeadsFiltersDialog) */
  get srinivasText(): Locator {
    return this.page.getByText("Srinivas", { exact: true });
  }

  /** span — static text (state: nexocallLeadsFiltersDialog) */
  get tejiText(): Locator {
    return this.page.getByText("Teji", { exact: true });
  }

  /** checkbox "Bikash" (state: nexocallLeadsFiltersDialog) */
  get bikashMeCheckbox(): Locator {
    return this.page.getByRole("checkbox", { name: "Bikash", exact: true });
  }

  /** checkbox "Bikash Profile" (state: nexocallLeadsFiltersDialog) */
  get bikashProfileCheckbox(): Locator {
    return this.page.getByRole("checkbox", { name: "Bikash Profile", exact: true });
  }

  /** checkbox "Kapil" (state: nexocallLeadsFiltersDialog) */
  get kapilCheckbox(): Locator {
    return this.page.getByRole("checkbox", { name: "Kapil", exact: true });
  }

  /** checkbox "Srinivas" (state: nexocallLeadsFiltersDialog) */
  get srinivasCheckbox(): Locator {
    return this.page.getByRole("checkbox", { name: "Srinivas", exact: true });
  }

  /** checkbox "Teji" (state: nexocallLeadsFiltersDialog) */
  get tejiCheckbox(): Locator {
    return this.page.getByRole("checkbox", { name: "Teji", exact: true });
  }

  /** radiogroup "Filter date by" (state: nexocallLeadsFiltersDialog) */
  get filterDateByElement(): Locator {
    return this.page.getByRole("radiogroup");
  }

  /** radio "Created date" (state: nexocallLeadsFiltersDialog) */
  get createdDateRadio(): Locator {
    return this.page.getByRole("radio", { name: "Created date", exact: true });
  }

  /** radio "Updated date" (state: nexocallLeadsFiltersDialog) */
  get updatedDateRadio(): Locator {
    return this.page.getByRole("radio", { name: "Updated date", exact: true });
  }

  /** button "Today" (state: nexocallLeadsFiltersDialog) */
  get todayButton(): Locator {
    return this.page.getByRole("button", { name: "Today", exact: true });
  }

  /** button "Yesterday" (state: nexocallLeadsFiltersDialog) */
  get yesterdayButton(): Locator {
    return this.page.getByRole("button", { name: "Yesterday", exact: true });
  }

  /** button "Last 7 days" (state: nexocallLeadsFiltersDialog) */
  get last7DaysButton(): Locator {
    return this.page.getByRole("button", { name: "Last 7 days", exact: true });
  }

  /** button "Last 30 days" (state: nexocallLeadsFiltersDialog) */
  get last30DaysButton(): Locator {
    return this.page.getByRole("button", { name: "Last 30 days", exact: true });
  }

  /** button "This month" (state: nexocallLeadsFiltersDialog) */
  get thisMonthButton(): Locator {
    return this.page.getByRole("button", { name: "This month", exact: true });
  }

  /** button "Go to the Previous Month" (state: nexocallLeadsFiltersDialog) */
  get goToThePreviousMonthButton(): Locator {
    return this.page.getByRole("button", { name: "Go to the Previous Month", exact: true });
  }

  /** button "Go to the Next Month" (state: nexocallLeadsFiltersDialog) */
  get goToTheNextMonthButton(): Locator {
    return this.page.getByRole("button", { name: "Go to the Next Month", exact: true });
  }

  /** grid "October 2026" (state: nexocallLeadsFiltersDialog) */
  get october2026Element(): Locator {
    return this.page.getByRole("grid");
  }

  /** gridcell "Sunday, September 27th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundaySeptember27th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Sunday, September 27th, 2026", exact: true });
  }

  /** button "Sunday, September 27th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundaySeptember27th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Sunday, September 27th, 2026", exact: true });
  }

  /** gridcell "Monday, September 28th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondaySeptember28th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Monday, September 28th, 2026", exact: true });
  }

  /** button "Monday, September 28th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondaySeptember28th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Monday, September 28th, 2026", exact: true });
  }

  /** gridcell "Tuesday, September 29th, 2026" (state: nexocallLeadsFiltersDialog) */
  get tuesdaySeptember29th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Tuesday, September 29th, 2026", exact: true });
  }

  /** button "Tuesday, September 29th, 2026" (state: nexocallLeadsFiltersDialog) */
  get tuesdaySeptember29th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Tuesday, September 29th, 2026", exact: true });
  }

  /** gridcell "Wednesday, September 30th, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdaySeptember30th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Wednesday, September 30th, 2026", exact: true });
  }

  /** button "Wednesday, September 30th, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdaySeptember30th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Wednesday, September 30th, 2026", exact: true });
  }

  /** gridcell "Thursday, October 1st, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober1st2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Thursday, October 1st, 2026", exact: true });
  }

  /** button "Thursday, October 1st, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober1st2026Button(): Locator {
    return this.page.getByRole("button", { name: "Thursday, October 1st, 2026", exact: true });
  }

  /** gridcell "Friday, October 2nd, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober2nd2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Friday, October 2nd, 2026", exact: true });
  }

  /** button "Friday, October 2nd, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober2nd2026Button(): Locator {
    return this.page.getByRole("button", { name: "Friday, October 2nd, 2026", exact: true });
  }

  /** gridcell "Saturday, October 3rd, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober3rd2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Saturday, October 3rd, 2026", exact: true });
  }

  /** button "Saturday, October 3rd, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober3rd2026Button(): Locator {
    return this.page.getByRole("button", { name: "Saturday, October 3rd, 2026", exact: true });
  }

  /** gridcell "Sunday, October 4th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundayOctober4th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Sunday, October 4th, 2026", exact: true });
  }

  /** button "Sunday, October 4th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundayOctober4th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Sunday, October 4th, 2026", exact: true });
  }

  /** gridcell "Monday, October 5th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondayOctober5th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Monday, October 5th, 2026", exact: true });
  }

  /** button "Monday, October 5th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondayOctober5th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Monday, October 5th, 2026", exact: true });
  }

  /** gridcell "Today, Tuesday, October 6th, 2026" (state: nexocallLeadsFiltersDialog) */
  get todayTuesdayOctober6th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Today, Tuesday, October 6th, 2026", exact: true });
  }

  /** button "Today, Tuesday, October 6th, 2026" (state: nexocallLeadsFiltersDialog) */
  get todayTuesdayOctober6th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Today, Tuesday, October 6th, 2026", exact: true });
  }

  /** gridcell "Wednesday, October 7th, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdayOctober7th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Wednesday, October 7th, 2026", exact: true });
  }

  /** button "Wednesday, October 7th, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdayOctober7th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Wednesday, October 7th, 2026", exact: true });
  }

  /** gridcell "Thursday, October 8th, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober8th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Thursday, October 8th, 2026", exact: true });
  }

  /** button "Thursday, October 8th, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober8th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Thursday, October 8th, 2026", exact: true });
  }

  /** gridcell "Friday, October 9th, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober9th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Friday, October 9th, 2026", exact: true });
  }

  /** button "Friday, October 9th, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober9th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Friday, October 9th, 2026", exact: true });
  }

  /** gridcell "Saturday, October 10th, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober10th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Saturday, October 10th, 2026", exact: true });
  }

  /** button "Saturday, October 10th, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober10th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Saturday, October 10th, 2026", exact: true });
  }

  /** gridcell "Sunday, October 11th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundayOctober11th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Sunday, October 11th, 2026", exact: true });
  }

  /** button "Sunday, October 11th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundayOctober11th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Sunday, October 11th, 2026", exact: true });
  }

  /** gridcell "Monday, October 12th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondayOctober12th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Monday, October 12th, 2026", exact: true });
  }

  /** button "Monday, October 12th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondayOctober12th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Monday, October 12th, 2026", exact: true });
  }

  /** gridcell "Tuesday, October 13th, 2026" (state: nexocallLeadsFiltersDialog) */
  get tuesdayOctober13th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Tuesday, October 13th, 2026", exact: true });
  }

  /** button "Tuesday, October 13th, 2026" (state: nexocallLeadsFiltersDialog) */
  get tuesdayOctober13th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Tuesday, October 13th, 2026", exact: true });
  }

  /** gridcell "Wednesday, October 14th, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdayOctober14th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Wednesday, October 14th, 2026", exact: true });
  }

  /** button "Wednesday, October 14th, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdayOctober14th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Wednesday, October 14th, 2026", exact: true });
  }

  /** gridcell "Thursday, October 15th, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober15th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Thursday, October 15th, 2026", exact: true });
  }

  /** button "Thursday, October 15th, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober15th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Thursday, October 15th, 2026", exact: true });
  }

  /** gridcell "Friday, October 16th, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober16th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Friday, October 16th, 2026", exact: true });
  }

  /** button "Friday, October 16th, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober16th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Friday, October 16th, 2026", exact: true });
  }

  /** gridcell "Saturday, October 17th, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober17th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Saturday, October 17th, 2026", exact: true });
  }

  /** button "Saturday, October 17th, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober17th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Saturday, October 17th, 2026", exact: true });
  }

  /** gridcell "Sunday, October 18th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundayOctober18th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Sunday, October 18th, 2026", exact: true });
  }

  /** button "Sunday, October 18th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundayOctober18th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Sunday, October 18th, 2026", exact: true });
  }

  /** gridcell "Monday, October 19th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondayOctober19th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Monday, October 19th, 2026", exact: true });
  }

  /** button "Monday, October 19th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondayOctober19th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Monday, October 19th, 2026", exact: true });
  }

  /** gridcell "Tuesday, October 20th, 2026" (state: nexocallLeadsFiltersDialog) */
  get tuesdayOctober20th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Tuesday, October 20th, 2026", exact: true });
  }

  /** button "Tuesday, October 20th, 2026" (state: nexocallLeadsFiltersDialog) */
  get tuesdayOctober20th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Tuesday, October 20th, 2026", exact: true });
  }

  /** gridcell "Wednesday, October 21st, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdayOctober21st2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Wednesday, October 21st, 2026", exact: true });
  }

  /** button "Wednesday, October 21st, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdayOctober21st2026Button(): Locator {
    return this.page.getByRole("button", { name: "Wednesday, October 21st, 2026", exact: true });
  }

  /** gridcell "Thursday, October 22nd, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober22nd2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Thursday, October 22nd, 2026", exact: true });
  }

  /** button "Thursday, October 22nd, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober22nd2026Button(): Locator {
    return this.page.getByRole("button", { name: "Thursday, October 22nd, 2026", exact: true });
  }

  /** gridcell "Friday, October 23rd, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober23rd2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Friday, October 23rd, 2026", exact: true });
  }

  /** button "Friday, October 23rd, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober23rd2026Button(): Locator {
    return this.page.getByRole("button", { name: "Friday, October 23rd, 2026", exact: true });
  }

  /** gridcell "Saturday, October 24th, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober24th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Saturday, October 24th, 2026", exact: true });
  }

  /** button "Saturday, October 24th, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober24th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Saturday, October 24th, 2026", exact: true });
  }

  /** gridcell "Sunday, October 25th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundayOctober25th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Sunday, October 25th, 2026", exact: true });
  }

  /** button "Sunday, October 25th, 2026" (state: nexocallLeadsFiltersDialog) */
  get sundayOctober25th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Sunday, October 25th, 2026", exact: true });
  }

  /** gridcell "Monday, October 26th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondayOctober26th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Monday, October 26th, 2026", exact: true });
  }

  /** button "Monday, October 26th, 2026" (state: nexocallLeadsFiltersDialog) */
  get mondayOctober26th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Monday, October 26th, 2026", exact: true });
  }

  /** gridcell "Tuesday, October 27th, 2026" (state: nexocallLeadsFiltersDialog) */
  get tuesdayOctober27th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Tuesday, October 27th, 2026", exact: true });
  }

  /** button "Tuesday, October 27th, 2026" (state: nexocallLeadsFiltersDialog) */
  get tuesdayOctober27th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Tuesday, October 27th, 2026", exact: true });
  }

  /** gridcell "Wednesday, October 28th, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdayOctober28th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Wednesday, October 28th, 2026", exact: true });
  }

  /** button "Wednesday, October 28th, 2026" (state: nexocallLeadsFiltersDialog) */
  get wednesdayOctober28th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Wednesday, October 28th, 2026", exact: true });
  }

  /** gridcell "Thursday, October 29th, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober29th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Thursday, October 29th, 2026", exact: true });
  }

  /** button "Thursday, October 29th, 2026" (state: nexocallLeadsFiltersDialog) */
  get thursdayOctober29th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Thursday, October 29th, 2026", exact: true });
  }

  /** gridcell "Friday, October 30th, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober30th2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Friday, October 30th, 2026", exact: true });
  }

  /** button "Friday, October 30th, 2026" (state: nexocallLeadsFiltersDialog) */
  get fridayOctober30th2026Button(): Locator {
    return this.page.getByRole("button", { name: "Friday, October 30th, 2026", exact: true });
  }

  /** gridcell "Saturday, October 31st, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober31st2026Element(): Locator {
    return this.page.getByRole("gridcell", { name: "Saturday, October 31st, 2026", exact: true });
  }

  /** button "Saturday, October 31st, 2026" (state: nexocallLeadsFiltersDialog) */
  get saturdayOctober31st2026Button(): Locator {
    return this.page.getByRole("button", { name: "Saturday, October 31st, 2026", exact: true });
  }

  /** button "Apply filters" (state: nexocallLeadsFiltersDialog) */
  get applyFiltersButton(): Locator {
    return this.page.getByRole("button", { name: "Apply filters", exact: true });
  }

  /** heading "Add lead" (state: nexocallLeadsAddLeadDialog) */
  get addLeadHeading(): Locator {
    return this.page.getByRole("heading", { name: "Add lead", exact: true });
  }

  /** button "Close" (state: nexocallLeadsAddLeadDialog) */
  get closeButton(): Locator {
    return this.page.getByRole("button", { name: "Close", exact: true });
  }

  /** textbox "Full name *" (state: nexocallLeadsAddLeadDialog) */
  get fullNameInput(): Locator {
    return this.page.getByRole("textbox", { name: "Full name", exact: true });
  }

  /** textbox "Phone *" (state: nexocallLeadsAddLeadDialog) */
  get phoneInput(): Locator {
    return this.page.getByRole("textbox", { name: "Phone", exact: true });
  }

  /** textbox "Email" (state: nexocallLeadsAddLeadDialog) */
  get emailInput(): Locator {
    return this.page.getByRole("textbox", { name: "Email", exact: true });
  }

  /** b — static text (state: nexocallLeadsAddLeadDialog) */
  get openText(): Locator {
    return this.page.getByText("Open", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get emailText(): Locator {
    return this.page.getByText("Email", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get stateText(): Locator {
    return this.page.getByText("State", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get cityText(): Locator {
    return this.page.getByText("City", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get projectText(): Locator {
    return this.page.getByText("Project", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get budgetText(): Locator {
    return this.page.getByText("Budget", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get clientTypeText(): Locator {
    return this.page.getByText("Client type", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get productTypeText(): Locator {
    return this.page.getByText("Product type", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get stageText(): Locator {
    return this.page.getByText("Stage", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get interestLevelText(): Locator {
    return this.page.getByText("Interest level", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get leadSourceText(): Locator {
    return this.page.getByText("Lead source", { exact: true });
  }

  /** label — static text (state: nexocallLeadsAddLeadDialog) */
  get notesText(): Locator {
    return this.page.getByText("Notes", { exact: true });
  }

  /** div — static text (state: nexocallLeadsAddLeadDialog) */
  get uText(): Locator {
    return this.page.getByText("U", { exact: true });
  }

  /** span — static text (state: nexocallLeadsAddLeadDialog) */
  get routingRulesWillPickAnText(): Locator {
    return this.page.getByText("Routing rules will pick an owner", { exact: true });
  }

  /** combobox (state: nexocallLeadsAddLeadDialog) */
  get stateSelect(): Locator {
    return this.page.locator("label:text-is(\"State\") + button");
  }

  /** combobox (state: nexocallLeadsAddLeadDialog) */
  get citySelect(): Locator {
    return this.page.locator("label:text-is(\"City\") + button");
  }

  /** combobox (state: nexocallLeadsAddLeadDialog) */
  get projectSelect(): Locator {
    return this.page.locator("label:text-is(\"Project\") + button");
  }

  /** combobox (state: nexocallLeadsAddLeadDialog) */
  get budgetSelect(): Locator {
    return this.page.locator("label:text-is(\"Budget\") + button");
  }

  /** combobox (state: nexocallLeadsAddLeadDialog) */
  get clientTypeSelect(): Locator {
    return this.page.locator("label:text-is(\"Client type\") + button");
  }

  /** combobox (state: nexocallLeadsAddLeadDialog) */
  get productTypeSelect(): Locator {
    return this.page.locator("label:text-is(\"Product type\") + button");
  }

  /** combobox (state: nexocallLeadsAddLeadDialog) */
  get stageSelect(): Locator {
    return this.page.locator("label:text-is(\"Stage\") + button");
  }

  /** combobox (state: nexocallLeadsAddLeadDialog) */
  get interestLevelSelect(): Locator {
    return this.page.locator("label:text-is(\"Interest level\") + button");
  }

  /** textbox "Notes" (state: nexocallLeadsAddLeadDialog) */
  get notesInput(): Locator {
    return this.page.getByRole("textbox", { name: "Notes", exact: true });
  }

  /** button "Save lead" (state: nexocallLeadsAddLeadDialog) */
  get saveLeadButton(): Locator {
    return this.page.getByRole("button", { name: "Save lead", exact: true });
  }

  /** label — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeadsAddLeadDialog) */
  get fullNameText(): Locator {
    return this.page.getByText("Full name");
  }

  /** label — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeadsAddLeadDialog) */
  get phoneText(): Locator {
    return this.page.getByText("Phone");
  }

  /** span — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeadsAddLeadDialog) */
  get duplicateCheckText(): Locator {
    return this.page.getByText("Duplicate check");
  }

  /** p — static text (state: nexocallLeadsAddLeadDialog) */
  get enterAValidPhone10Text(): Locator {
    return this.page.getByText("Enter a valid phone (10–15 digits, optional +)", { exact: true });
  }

  /** p — static text (state: nexocallLeadsAddLeadDialog) */
  get enterAValidEmailAddressText(): Locator {
    return this.page.getByText("Enter a valid email address", { exact: true });
  }

  /** heading "Import leads" (state: nexocallLeadsImportLeadsDialog) */
  get importLeadsHeading(): Locator {
    return this.page.getByRole("heading", { name: "Import leads", exact: true });
  }

  /** button "Download template" (state: nexocallLeadsImportLeadsDialog) */
  get downloadTemplateButton(): Locator {
    return this.page.getByRole("button", { name: "Download template", exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get uploadText(): Locator {
    return this.page.getByText("Upload", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get mapColumnsText(): Locator {
    return this.page.getByText("Map columns", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get validateText(): Locator {
    return this.page.getByText("Validate", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get confirmText(): Locator {
    return this.page.getByText("Confirm", { exact: true });
  }

  /** p — static text (state: nexocallLeadsImportLeadsDialog) */
  get optionalBindLeadsToAText(): Locator {
    return this.page.getByText("Optional: bind leads to a team via the filename", { exact: true });
  }

  /** code — static text (state: nexocallLeadsImportLeadsDialog) */
  get delhiSalesMayLeadsCsvText(): Locator {
    return this.page.getByText("delhi-sales-may-leads.csv", { exact: true });
  }

  /** code — static text (state: nexocallLeadsImportLeadsDialog) */
  get csvText(): Locator {
    return this.page.getByText(".csv", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get availableTeamsText(): Locator {
    return this.page.getByText("Available teams:", { exact: true });
  }

  /** code — static text (state: nexocallLeadsImportLeadsDialog) */
  get delhiSalesText(): Locator {
    return this.page.getByText("delhi-sales", { exact: true });
  }

  /** code — static text (state: nexocallLeadsImportLeadsDialog) */
  get mumbaiSalesText(): Locator {
    return this.page.getByText("mumbai-sales", { exact: true });
  }

  /** code — static text (state: nexocallLeadsImportLeadsDialog) */
  get premiumAccountsText(): Locator {
    return this.page.getByText("premium-accounts", { exact: true });
  }

  /** p — static text (state: nexocallLeadsImportLeadsDialog) */
  get clickToUploadCsvFileText(): Locator {
    return this.page.getByText("Click to upload CSV file", { exact: true });
  }

  /** p — static text (state: nexocallLeadsImportLeadsDialog) */
  get orDragAndDropYourText(): Locator {
    return this.page.getByText("or drag and drop your file here", { exact: true });
  }

  /** p — static text (state: nexocallLeadsImportLeadsDialog) */
  get requiredColumnsNamePhoneOptionalText(): Locator {
    return this.page.getByText("Required columns: Name, Phone · Optional: Email, City, Notes, Tags", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get element22ColumnsForThisVerticalText(): Locator {
    return this.page.getByText("(22 columns for this vertical)", { exact: true });
  }

  /** input — file input, usually hidden behind a styled drop zone — give it a file with setInputFiles(<bound file path>); never click it or assert it visible (state: nexocallLeadsImportLeadsDialog) */
  get fileInput(): Locator {
    return this.page.locator("input[type=\"file\"]");
  }

  /** p — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeadsImportLeadsDialog) */
  get prefixTheFilenameWithAText(): Locator {
    return this.page.getByText("Prefix the filename with a team slug to restrict routing to that team — e.g.");
  }

  /** p — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeadsImportLeadsDialog) */
  get otherwiseUploadAnyText(): Locator {
    return this.page.getByText(". Otherwise upload any");
  }

  /** p — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeadsImportLeadsDialog) */
  get andEveryActiveRuleCompetesText(): Locator {
    return this.page.getByText("and every active rule competes for each row.");
  }

  /** p — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeadsImportLeadsDialog) */
  get exampleCsvFormatText(): Locator {
    return this.page.getByText("Example CSV format");
  }

  /** button "Change file" (state: nexocallLeadsImportLeadsDialog) */
  get changeFileButton(): Locator {
    return this.page.getByRole("button", { name: "Change file", exact: true });
  }

  /** combobox (state: nexocallLeadsImportLeadsDialog) */
  get leadSourceOptionalSelect(): Locator {
    return this.page.locator("label:text-is(\"Lead source (optional)\") + button");
  }

  /** columnheader "Name name" (state: nexocallLeadsImportLeadsDialog) */
  get nameNameColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Name name", exact: true });
  }

  /** columnheader "Phone phone" (state: nexocallLeadsImportLeadsDialog) */
  get phonePhoneColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Phone phone", exact: true });
  }

  /** columnheader "Source source" (state: nexocallLeadsImportLeadsDialog) */
  get sourceSourceColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Source source", exact: true });
  }

  /** columnheader "Stage stage" (state: nexocallLeadsImportLeadsDialog) */
  get stageStageColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Stage stage", exact: true });
  }

  /** columnheader "Email email" (state: nexocallLeadsImportLeadsDialog) */
  get emailEmailColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Email email", exact: true });
  }

  /** columnheader "City city" (state: nexocallLeadsImportLeadsDialog) */
  get cityCityColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "City city", exact: true });
  }

  /** button "Import 2 leads" (state: nexocallLeadsImportLeadsDialog) */
  get import2LeadsButton(): Locator {
    return this.page.getByRole("button", { name: "Import 2 leads", exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get ariaQaLeadsCsvText(): Locator {
    return this.page.getByText("aria-qa-leads.csv", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get element2RowsText(): Locator {
    return this.page.getByText("2 rows", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get unboundGlobalRoutingText(): Locator {
    return this.page.getByText("Unbound · global routing", { exact: true });
  }

  /** label — static text (state: nexocallLeadsImportLeadsDialog) */
  get leadSourceOptionalText(): Locator {
    return this.page.getByText("Lead source (optional)", { exact: true });
  }

  /** label — static text (state: nexocallLeadsImportLeadsDialog) */
  get mapCsvColumnsToLeadText(): Locator {
    return this.page.getByText("Map CSV columns to lead fields", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get sampleAriaQaImportAlphaText(): Locator {
    return this.page.getByText("Sample: ARIA QA Import Alpha", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get sample9000010602Text(): Locator {
    return this.page.getByText("Sample: 9000010602", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get sampleManualText(): Locator {
    return this.page.getByText("Sample: Manual", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get sampleNewText(): Locator {
    return this.page.getByText("Sample: New", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get sampleAriaQaAlphaExampleText(): Locator {
    return this.page.getByText("Sample: aria.qa.alpha@example.test", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImportLeadsDialog) */
  get samplePuneText(): Locator {
    return this.page.getByText("Sample: Pune", { exact: true });
  }

  /** label — static text (state: nexocallLeadsImportLeadsDialog) */
  get previewFirst2RowsText(): Locator {
    return this.page.getByText("Preview (first 2 rows)", { exact: true });
  }

  /** td — static text (state: nexocallLeadsImportLeadsDialog) */
  get ariaQaImportAlphaText(): Locator {
    return this.page.getByText("ARIA QA Import Alpha", { exact: true });
  }

  /** td — static text (state: nexocallLeadsImportLeadsDialog) */
  get element9000010602Text(): Locator {
    return this.page.getByText("9000010602", { exact: true });
  }

  /** td — static text (state: nexocallLeadsImportLeadsDialog) */
  get ariaQaAlphaExampleTestText(): Locator {
    return this.page.getByText("aria.qa.alpha@example.test", { exact: true });
  }

  /** td — static text (state: nexocallLeadsImportLeadsDialog) */
  get puneText(): Locator {
    return this.page.getByText("Pune", { exact: true });
  }

  /** td — static text (state: nexocallLeadsImportLeadsDialog) */
  get ariaQaImportBetaText(): Locator {
    return this.page.getByText("ARIA QA Import Beta", { exact: true });
  }

  /** td — static text (state: nexocallLeadsImportLeadsDialog) */
  get element9000010603Text(): Locator {
    return this.page.getByText("9000010603", { exact: true });
  }

  /** td — static text (state: nexocallLeadsImportLeadsDialog) */
  get ariaQaBetaExampleTestText(): Locator {
    return this.page.getByText("aria.qa.beta@example.test", { exact: true });
  }

  /** td — static text (state: nexocallLeadsImportLeadsDialog) */
  get mumbaiText(): Locator {
    return this.page.getByText("Mumbai", { exact: true });
  }

  /** heading "Import history" (state: nexocallLeadsImports) */
  get importHistoryHeading(): Locator {
    return this.page.getByRole("heading", { name: "Import history", exact: true });
  }

  /** link "Back to leads" (state: nexocallLeadsImports) */
  get backToLeadsLink(): Locator {
    return this.page.getByRole("link", { name: "Back to leads", exact: true });
  }

  /** button "Bulk assign" (state: nexocallLeadsImports) */
  get bulkAssignButton(): Locator {
    return this.page.getByRole("button", { name: "Bulk assign", exact: true });
  }

  /** link "nexo-desk-leads-import.csv" (state: nexocallLeadsImports) */
  get nexoDeskLeadsImportCsvLink(): Locator {
    return this.page.getByRole("link", { name: "nexo-desk-leads-import.csv", exact: true });
  }

  /** link "30K_testing.csv" (state: nexocallLeadsImports) */
  get element30kTestingCsvLink(): Locator {
    return this.page.getByRole("link", { name: "30K_testing.csv", exact: true });
  }

  /** link "30K_test.csv" (state: nexocallLeadsImports) */
  get element30kTestCsvLink(): Locator {
    return this.page.getByRole("link", { name: "30K_test.csv", exact: true });
  }

  /** link "sample-leads-10-v4-.csv" (state: nexocallLeadsImports) */
  get sampleLeads10V4CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-10-v4-.csv", exact: true });
  }

  /** link "sample-leads-10-v4.csv" (state: nexocallLeadsImports) */
  get sampleLeads10V4CsvLink2(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-10-v4.csv", exact: true });
  }

  /** link "sample-leads-10-v3.csv" (state: nexocallLeadsImports) */
  get sampleLeads10V3CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-10-v3.csv", exact: true });
  }

  /** link "sample-leads-10-v2.csv" (state: nexocallLeadsImports) */
  get sampleLeads10V2CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-10-v2.csv", exact: true });
  }

  /** link "sample-leads-10.csv" (state: nexocallLeadsImports) */
  get sampleLeads10CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-10.csv", exact: true });
  }

  /** link "qa-import-local-1780148154.csv" (state: nexocallLeadsImports) */
  get qaImportLocal1780148154CsvLink(): Locator {
    return this.page.getByRole("link", { name: "qa-import-local-1780148154.csv", exact: true });
  }

  /** link "sample-leads-500.csv" (state: nexocallLeadsImports) */
  get sampleLeads500CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-500.csv", exact: true });
  }

  /** link "sample-leads-2k-1-4.csv" (state: nexocallLeadsImports) */
  get sampleLeads2k14Link(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-2k-1-4.csv", exact: true });
  }

  /** link "sample-leads-2k-1-3.csv" (state: nexocallLeadsImports) */
  get sampleLeads2k13Link(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-2k-1-3.csv", exact: true });
  }

  /** link "qa-ee-sync-1780045472.csv" (state: nexocallLeadsImports) */
  get qaEeSync1780045472CsvLink(): Locator {
    return this.page.getByRole("link", { name: "qa-ee-sync-1780045472.csv", exact: true });
  }

  /** link "sample-leads-2k-1-2.csv" (state: nexocallLeadsImports) */
  get sampleLeads2k12Link(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-2k-1-2.csv", exact: true });
  }

  /** link "sample-leads-2k-1.csv" (state: nexocallLeadsImports) */
  get sampleLeads2k1CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-2k-1.csv", exact: true });
  }

  /** link "sample-leads-2k.csv" (state: nexocallLeadsImports) */
  get sampleLeads2kCsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads-2k.csv", exact: true });
  }

  /** link "sample-leads (5).csv" (state: nexocallLeadsImports) */
  get sampleLeads5CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads (5).csv", exact: true });
  }

  /** link "sample-leads (4).csv" (state: nexocallLeadsImports) */
  get sampleLeads4CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads (4).csv", exact: true });
  }

  /** link "sample-leads (3).csv" (state: nexocallLeadsImports) */
  get sampleLeads3CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads (3).csv", exact: true });
  }

  /** link "sample-leads (2).csv" (state: nexocallLeadsImports) */
  get sampleLeads2CsvLink(): Locator {
    return this.page.getByRole("link", { name: "sample-leads (2).csv", exact: true });
  }

  /** button "Previous" (state: nexocallLeadsImports) */
  get previousButton(): Locator {
    return this.page.getByRole("button", { name: "Previous", exact: true });
  }

  /** button "Next" (state: nexocallLeadsImports) */
  get nextButton(): Locator {
    return this.page.getByRole("button", { name: "Next", exact: true });
  }

  /** combobox "Import type" (state: nexocallLeadsImports) */
  get statusSelect(): Locator {
    return this.page.getByRole("combobox", { name: "Import type", exact: true });
  }

  /** link "View", the first import job row (state: nexocallLeadsImports) */
  get importViewLink(): Locator {
    return this.page.getByRole("link", { name: "View", exact: true }).first();
  }

  /** columnheader "File" (state: nexocallLeadsImports) */
  get fileColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "File", exact: true });
  }

  /** columnheader "Status" (state: nexocallLeadsImports) */
  get statusColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Status", exact: true });
  }

  /** columnheader "Rows" (state: nexocallLeadsImports) */
  get rowsColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Rows", exact: true });
  }

  /** columnheader "Failed" (state: nexocallLeadsImports) */
  get failedColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Failed", exact: true });
  }

  /** columnheader "Assigned" (state: nexocallLeadsImports) */
  get assignedColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Assigned", exact: true });
  }

  /** columnheader "Duration" (state: nexocallLeadsImports) */
  get durationColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "Duration", exact: true });
  }

  /** columnheader "When" (state: nexocallLeadsImports) */
  get whenColumnHeader(): Locator {
    return this.page.getByRole("columnheader", { name: "When", exact: true });
  }

  /** link "aria-qa-leads.csv" (state: nexocallLeadsImports) */
  get ariaQaLeadsCsvLink(): Locator {
    return this.page.getByRole("link", { name: "aria-qa-leads.csv", exact: true });
  }

  /** span — static text (state: nexocallLeadsImports) */
  get nexocallImportsText(): Locator {
    return this.page.getByText("nexocall imports", { exact: true });
  }

  /** p — static text (state: nexocallLeadsImports) */
  get element47569UnassignedLeadsText(): Locator {
    return this.page.getByText("47,569 unassigned leads", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImports) */
  get element30JobsText(): Locator {
    return this.page.getByText("30 jobs", { exact: true });
  }

  /** span — static text (state: nexocallLeadsImports) */
  get page1Of2Text(): Locator {
    return this.page.getByText("Page 1 of 2", { exact: true });
  }

  /** textbox "Search agents" (state: nexocallLeadsDialog) */
  /** combobox "Transfer to" inside Transfer 1 lead dialog (state: nexocallLeadsDialog) */
  get searchAgentsInput(): Locator {
    return this.page.getByRole("dialog", { name: "Transfer 1 lead", exact: true }).getByRole("combobox", { name: "Transfer to", exact: true });
  }

  /** button "A Abhishek" (state: nexocallLeadsDialog) */
  get aAbhishekButton(): Locator {
    return this.page.getByRole("button", { name: "A Abhishek", exact: true });
  }

  /** button "B Bikash" (state: nexocallLeadsDialog) */
  get bBikashButton(): Locator {
    return this.page.getByRole("button", { name: "B Bikash", exact: true });
  }

  /** button "BP Bikash Profile" (state: nexocallLeadsDialog) */
  get bpBikashProfileButton(): Locator {
    return this.page.getByRole("button", { name: "BP Bikash Profile", exact: true });
  }

  /** button "K Kapil" (state: nexocallLeadsDialog) */
  get kKapilButton(): Locator {
    return this.page.getByRole("button", { name: "K Kapil", exact: true });
  }

  /** button "S Srinivas" (state: nexocallLeadsDialog) */
  get sSrinivasButton(): Locator {
    return this.page.getByRole("button", { name: "S Srinivas", exact: true });
  }

  /** button "T Teji" (state: nexocallLeadsDialog) */
  get tTejiButton(): Locator {
    return this.page.getByRole("button", { name: "T Teji", exact: true });
  }

  /** b — static text (state: nexocallLeadsDialog) */
  /** heading "Transfer 1 lead" (state: nexocallLeadsDialog) */
  get assign1LeadText(): Locator {
    return this.page.getByRole("heading", { name: "Transfer 1 lead", exact: true });
  }

  /** button "Recently Updated" (state: nexocallLeadsDialog) */
  get recentlyUpdatedButton(): Locator {
    return this.page.getByRole("button", { name: "Recently Updated", exact: true });
  }

  /** button "Name A-Z" (state: nexocallLeadsDialog) */
  get nameAZButton(): Locator {
    return this.page.getByRole("menuitemradio", { name: "Name A-Z", exact: true });
  }

  /** button "Name Z-A" (state: nexocallLeadsDialog) */
  get nameZAButton(): Locator {
    return this.page.getByRole("menuitemradio", { name: "Name Z-A", exact: true });
  }

  /** button "Newest First" (state: nexocallLeadsDialog) */
  get newestFirstButton(): Locator {
    return this.page.getByRole("menuitemradio", { name: "Newest first", exact: true });
  }

  /** button "Oldest First" (state: nexocallLeadsDialog) */
  get oldestFirstButton(): Locator {
    return this.page.getByRole("menuitemradio", { name: "Oldest first", exact: true });
  }

  /** button "Back to Leads" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get backToLeadsButton(): Locator {
    return this.page.getByRole("button", { name: "Back to leads", exact: true });
  }

  /** button "Edit" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get editButton(): Locator {
    return this.page.getByRole("button", { name: "Edit", exact: true });
  }

  /** button "More actions" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get moreActionsButton(): Locator {
    return this.page.getByRole("button", { name: "More actions", exact: true });
  }

  /** heading "ARIA QA Lead One" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get ariaQaLeadOneHeading(): Locator {
    return this.page.getByRole("heading", { name: "ARIA QA Lead One", exact: true });
  }

  /** button "******0601" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get element0601Button(): Locator {
    return this.page.getByRole("button", { name: "******0601", exact: true });
  }

  /** button "ar**************@example.test" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get arExampleTestButton(): Locator {
    return this.page.getByRole("button", { name: "ar**************@example.test", exact: true });
  }

  /** button "WhatsApp" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get whatsappButton(): Locator {
    return this.page.getByRole("button", { name: "WhatsApp", exact: true });
  }

  /** button "SMS" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get smsButton(): Locator {
    return this.page.getByRole("button", { name: "SMS", exact: true });
  }

  /** button "Email" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get emailButton(): Locator {
    return this.page.getByRole("button", { name: "Email", exact: true });
  }

  /** tablist (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get tablist(): Locator {
    return this.page.getByRole("tablist");
  }

  /** tab "Overview" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get overviewTab(): Locator {
    return this.page.getByRole("tab", { name: "Overview", exact: true });
  }

  /** tab "Timeline" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get timelineTab(): Locator {
    return this.page.getByRole("tab", { name: "Timeline", exact: true });
  }

  /** tab "Notes" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get notesTab(): Locator {
    return this.page.getByRole("tab", { name: "Notes", exact: true });
  }

  /** tab "Tasks" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get tasksTab(): Locator {
    return this.page.getByRole("tab", { name: "Tasks", exact: true });
  }

  /** tabpanel "Overview" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get overviewPanel(): Locator {
    return this.page.getByRole("tabpanel");
  }

  /** button "Transfer" inside Lead detail dialog (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get reassignButton(): Locator {
    return this.page.getByRole("dialog", { name: "Lead detail", exact: true }).getByRole("button", { name: "Transfer", exact: true });
  }

  /** span — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get addedText(): Locator {
    return this.page.getByText("Added");
  }

  /** span — static text inside a longer line — the element also holds other text, so assert it with toBeVisible or toContainText, never toHaveText (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get element6Oct20260906Text(): Locator {
    return this.page.getByText("6 Oct 2026, 09:06 pm");
  }

  /** div — status message (toast / notification) the application shows after the action that triggers it and removes on its own a few seconds later — assert it right after that action (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get leadAssignedText(): Locator {
    return this.page.getByText("Lead assigned", { exact: true });
  }

  /** div — status message (toast / notification) the application shows after the action that triggers it and removes on its own a few seconds later — assert it right after that action (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get assignedToBikashText(): Locator {
    return this.page.getByText("Assigned to Bikash", { exact: true });
  }

  /** button "Add note" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get addNewNoteButton(): Locator {
    return this.page.getByRole("button", { name: "Add note", exact: true });
  }

  /** heading "No notes yet" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Dialog) */
  get noNotesYetHeading(): Locator {
    return this.page.getByText("No notes yet", { exact: true });
  }

  /** menu "More actions" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Menu) */
  get moreActionsMenu(): Locator {
    return this.page.getByRole("menu");
  }

  /** menuitem "Edit lead info" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Menu) */
  get editLeadInfoMenuItem(): Locator {
    return this.page.getByRole("menuitem", { name: "Edit lead info", exact: true });
  }

  /** menuitem "Share lead" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Menu) */
  get shareLeadMenuItem(): Locator {
    return this.page.getByRole("menuitem", { name: "Share lead", exact: true });
  }

  /** separator (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Menu) */
  get separator(): Locator {
    return this.page.getByRole("separator");
  }

  /** menuitem "Delete lead" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7Menu) */
  get deleteLeadMenuItem(): Locator {
    return this.page.getByRole("menuitem", { name: "Delete lead", exact: true });
  }

  /** heading "Transfer ARIA QA Lead One" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7AssignLeadDialog) */
  get assignLeadHeading(): Locator {
    return this.page.getByRole("dialog", { name: "Transfer ARIA QA Lead One", exact: true }).getByRole("heading", { name: "Transfer ARIA QA Lead One", exact: true });
  }

  /** button "Abhishek" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7AssignLeadDialog) */
  get abhishekButton(): Locator {
    return this.page.getByRole("button", { name: "Abhishek", exact: true });
  }

  /** button "Bikash Profile" inside Transfer dialog */
  get bikashButton(): Locator {
    return this.page.getByRole("dialog", { name: "Transfer ARIA QA Lead One", exact: true }).getByText("Bikash Profile", { exact: true });
  }

  /** button "Bikash Profile" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7AssignLeadDialog) */
  get bikashProfileButton(): Locator {
    return this.page.getByRole("button", { name: "Bikash Profile", exact: true });
  }

  /** button "Kapil" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7AssignLeadDialog) */
  get kapilButton(): Locator {
    return this.page.getByRole("button", { name: "Kapil", exact: true });
  }

  /** button "Srinivas" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7AssignLeadDialog) */
  get srinivasButton(): Locator {
    return this.page.getByRole("button", { name: "Srinivas", exact: true });
  }

  /** button "Teji" (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7AssignLeadDialog) */
  get tejiButton(): Locator {
    return this.page.getByRole("button", { name: "Teji", exact: true });
  }

  /** button "Transfer" inside Transfer ARIA QA Lead One dialog */
  get confirmTransferLeadButton(): Locator {
    return this.page.getByRole("dialog", { name: "Transfer ARIA QA Lead One", exact: true }).getByRole("button", { name: "Transfer", exact: true });
  }

  /** p — static text (state: nexocallLeads79492b77C25f43d9Ac1e80da8e1d6cd7AssignLeadDialog) */
  get selectATeamMemberToText(): Locator {
    return this.page.getByText(/The new owner takes over the lead and its follow-ups\./);
  }
}
