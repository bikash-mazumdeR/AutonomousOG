// @aria-generated project=nexolvi-new feature=F-01 source=page-map
// Rendered from the verified page map by ARIA Agent 05. Do not edit by hand; regenerate instead.
import { Page, Locator } from '@playwright/test';
import { BasePage, Endpoint } from '../../../pages/BasePage';
import { requireEnv } from '../../../helpers/env';

/**
 * Page object for feature F-01. Every locator resolved to exactly one element during discovery.
 */
export class NexolviAdminPanelPage extends BasePage {
  constructor(page: Page) {
    super(page, 'NexolviAdminPanelPage');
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

  /** Requests the address of the "loginWithAlert" state (/login) directly — no sign-in, no action. What the application shows for that request (the state itself, or a redirect to the login page) is what the step then asserts. Use it only for a step that says the user opens or navigates to that address. */
  async visitLoginWithAlert(): Promise<void> {
    await this.navigate("/login");
  }

  /** Requests the address of the "blank" state (blank) directly — no sign-in, no action. What the application shows for that request (the state itself, or a redirect to the login page) is what the step then asserts. Use it only for a step that says the user opens or navigates to that address. */
  async visitBlank(): Promise<void> {
    await this.navigate("blank");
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

  /**
   * Performs the sign-in discovery verified with values that match no account, from the "login" state, and lands on the "loginWithAlert" state (the error is showing). Performs actions only and asserts nothing. Use it for a precondition that says a sign-in has failed.
   */
  async failSignIn(): Promise<void> {
    await this.workEmailInput.fill("aria_probe_0fe280fc@example.invalid");
    await this.passwordInput.fill("aria_probe_0fe280fc");
    await this.signInButton.click();
  }

  /**
   * Verified action sequence in state "login": fill workEmailInput, fill passwordInput, click signInButton. Performs actions only and asserts nothing (verified by TC-NEXOLVIADMINPANEL-040, TC-NEXOLVIADMINPANEL-069, TC-NEXOLVIADMINPANEL-072, TC-NEXOLVIADMINPANEL-073, TC-NEXOLVIADMINPANEL-081, TC-NEXOLVIADMINPANEL-109).
   * @param {{ workEmailInput: string, passwordInput: string }} values
   */
  async loginClickSignInButtonFlow(values: { workEmailInput: string; passwordInput: string }): Promise<void> {
    await this.workEmailInput.fill(values.workEmailInput);
    await this.passwordInput.fill(values.passwordInput);
    await this.signInButton.click();
  }

  /** POST /auth/login on api.nexolvi.ai: sent 22 time(s) by click signInButton in state "login"; JSON body keys login_id, password. Pass it to recordRequests() before the action that sends it. */
  get postAuthLoginRequest(): Endpoint {
    return { method: "POST", pathPattern: "/auth/login", host: "api.nexolvi.ai" };
  }

  /** GET /users/me/access/compact on api.nexolvi.ai: sent 34 time(s) by click signInButton in state "login". Pass it to recordRequests() before the action that sends it. */
  get getUsersMeAccessCompactRequest(): Endpoint {
    return { method: "GET", pathPattern: "/users/me/access/compact", host: "api.nexolvi.ai" };
  }

  /** GET /users/tenants/* /levels on api.nexolvi.ai: sent 18 time(s) by click signInButton in state "login". Pass it to recordRequests() before the action that sends it. */
  get getUsersTenantsLevelsRequest(): Endpoint {
    return { method: "GET", pathPattern: "/users/tenants/*/levels", host: "api.nexolvi.ai" };
  }

  /** GET /crm/profile/me on api.nexolvi.ai: sent 18 time(s) by click signInButton in state "login". Pass it to recordRequests() before the action that sends it. */
  get getCrmProfileMeRequest(): Endpoint {
    return { method: "GET", pathPattern: "/crm/profile/me", host: "api.nexolvi.ai" };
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

  /** button — eye icon that toggles password visibility; its accessible name states the next action, so this matches it in both the masked and revealed states (state: login) */
  get passwordVisibilityToggle(): Locator {
    return this.page.locator("button[aria-label=\"Show password\"], button[aria-label=\"Hide password\"]");
  }

  /** textbox "Password" (state: login) */
  get passwordInput2(): Locator {
    return this.page.getByRole("textbox", { name: "Password", exact: true });
  }

  /** button "Hide password" (state: login) */
  get hidePasswordButton(): Locator {
    return this.page.getByRole("button", { name: "Hide password", exact: true });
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

  /** button "Landing Pages" (state: start) */
  get landingPagesButton(): Locator {
    return this.page.getByText("Landing Pages", { exact: true });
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

  /** combobox (state: start) */
  get combobox(): Locator {
    return this.page.getByRole("combobox");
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

  /** heading "Dashboard" (state: start) */
  get dashboardHeading(): Locator {
    return this.page.getByRole("heading", { name: "Dashboard", exact: true });
  }

  /** heading "Sites" (state: start) */
  get sitesHeading(): Locator {
    return this.page.getByRole("heading", { name: "Sites", exact: true });
  }

  /** heading "Top events today" (state: start) */
  get topEventsTodayHeading(): Locator {
    return this.page.getByRole("heading", { name: "Top events today", exact: true });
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

  /** alert (state: loginWithAlert) */
  get alert(): Locator {
    return this.page.getByRole("alert");
  }

  /** span — status message (toast / notification) the application shows after the action that triggers it and removes on its own a few seconds later — assert it right after that action (state: loginWithAlert) */
  get loginFailedText(): Locator {
    return this.page.getByText("Login failed", { exact: true });
  }

  /** div — banner shown on the login form after a failed sign-in; its text is the failure message (state: loginWithAlert) */
  get loginErrorAlert(): Locator {
    return this.page.locator("div[role=\"alert\"]");
  }
}
