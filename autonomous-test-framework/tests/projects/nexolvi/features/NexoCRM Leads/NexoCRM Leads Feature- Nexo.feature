Feature: NexoCRM Leads Module — US-01 NexoCRM Leads Module — Full Feature
  As a sales operations user
  I want to manage, import, assign, and track leads through a pipeline
  So that efficiently handle high-volume sales operations from a single interface

  @positive @ac-1 @ac-2 @ac-46 @ac-47 @smoke @functional @ui @tc-001
  Scenario: [TC-001] Authenticated user opens the Leads page and sees the header, toolbar, tenant selector and navigation
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user views the page header
    Then the subtitle "Manage your call pipeline." is displayed
    When the user views the toolbar
    Then the "Offline" button is displayed
    And the "Assign" button is displayed
    And the "Import" button is displayed
    And the "Add a lead" button is displayed
    And the "Export the leads matching the current filters to CSV" button is displayed
    And the "View past CSV import jobs" button is displayed
    When the user views the tenant selector at the top of the page
    Then the tenant selector shows "Real Estate"
    When the user views the left navigation
    Then the "Lead Campaigns" button is displayed
    And the "Reports" button is displayed
    And the "Tasks" button is displayed
    And the "Pipeline" button is displayed
    And the "Agents" button is displayed
    And the "Teams" button is displayed
    And the "Lead Stages" button is displayed
    And the "Routing" button is displayed
    And the "Activity Log" button is displayed

  @positive @ac-4 @ac-5 @ac-6 @ac-9 @ac-10 @ac-11 @br-1 @functional @tc-002
  Scenario: [TC-002] Search, stage tabs, view toggle and sort options are present and respond to a search
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the pagination label reads "Showing 1–1 of 1 leads"
    And the "All 1" stage tab is displayed
    And the "New 1" stage tab is displayed
    When the user clicks the "New 1" stage tab that the search result shows
    Then the lead {{qaLeadName}} is displayed
    When the user views the view toggle
    Then the "List view" button is displayed
    And the "Card view" button is displayed
    When the user clicks the "Sort: Recently Updated" control
    Then the "Name A-Z" button is displayed
    And the "Name Z-A" button is displayed
    And the "Newest First" button is displayed
    And the "Oldest First" button is displayed

  @positive @ac-12 @ac-13 @functional @ui @tc-003
  Scenario: [TC-003] A lead card shows its Call action and the List view shows the documented columns
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the lead {{qaLeadName}} is displayed
    And the "Call" button is displayed
    When the user clicks the "List view" button
    Then the "Name" column header is displayed
    And the "Stage" column header is displayed
    And the "Interest" column header is displayed
    And the "Source" column header is displayed
    And the "Phone" column header is displayed
    And the "City" column header is displayed
    And the "Project" column header is displayed
    And the "Assignee" column header is displayed
    And the "Last activity" column header is displayed
    And the "Calls" column header is displayed
    And the "Actions" column header is displayed
    When the user clicks the "Card view" button
    Then the "Call" button is displayed

  @negative @ac-48 @security @tc-004
  Scenario: [TC-004] Unauthenticated access to the Leads address shows the sign-in form
    When the user navigates directly to {{leadsPageUrl}}
    Then the "Welcome to Nexolvi" heading is displayed
    And the "Sign in" button is displayed

  @negative @ac-5 @br-1 @functional @tc-005
  Scenario: [TC-005] A stage tab with no matching leads shows the empty state for the active search
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the "Qualified 0" stage tab is displayed
    When the user clicks the "Qualified 0" stage tab
    Then the heading "No leads found" is displayed
    And the text "Try changing your filters or add a new lead." is displayed

  @negative @ac-7 @ac-8 @functional @tc-006
  Scenario: [TC-006] The Filters panel exposes the agent, team and source options and its actions
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "Filters (1)" button
    Then the "Filters" heading is displayed
    And the "My Leads" button is displayed
    And the "All agents" button is displayed
    And the "Delhi Sales" button is displayed
    And the "Mumbai Sales" button is displayed
    And the "Premium Accounts" button is displayed
    And the "Apply filters" button is displayed
    And the "Clear all" button is displayed
    And the "Close filters" button is displayed
    When the user views the Source options in the Filters panel
    Then the "All sources" button is displayed
    And the "99acres" button is displayed
    And the "CSV Import" button is displayed
    And the "Facebook Ads" button is displayed
    And the "Google Ads" button is displayed
    And the "Housing.com" button is displayed
    And the "Manual" button is displayed
    And the "Website / Landing Page" button is displayed

  @edge @ac-11 @ac-14 @ac-49 @br-3 @functional @tc-007
  Scenario: [TC-007] Select all on page selects the leads shown on the current page
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the pagination label reads "Showing 1–1 of 1 leads"
    When the user clicks the "Assign" button
    Then the "Select all leads on this page" checkbox is displayed
    And the text "Select all on page (1)" is displayed
    When the user checks the "Select all leads on this page" checkbox
    Then the text "1 selected" is displayed
    When the user clicks the "Clear" button
    Then the "Assign" button is displayed

  @positive @ac-15 @ac-16 @br-2 @br-5 @functional @tc-008
  Scenario: [TC-008] Selecting a lead shows the bulk action bar and Assign lists the agents
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the pagination label reads "Showing 1–1 of 1 leads"
    When the user clicks the "Assign" button and checks the checkbox that selects {{qaLeadName}}
    And with test data "{{qaLeadName}}"
    Then the text "1 selected" is displayed
    And the "Export" button is displayed
    And the "Clear" button is displayed
    When the user clicks the "Assign" button in the bulk action bar
    Then the text "Assign 1 lead" is displayed
    And the "Search agents" field is displayed

  @negative @ac-17 @br-5 @functional @error-handling @tc-009
  Scenario: [TC-009] Partial failure during Bulk Assign shows separate success and failure counts
    Given the user has an authenticated session, navigates to {{leadsPageUrl}}, and selects multiple leads
    Then the bulk action bar is displayed
    When the user triggers Bulk Assign and the operation results in a partial failure
    Then the system displays success and failure counts separately rather than a single generic toast with the text "Lead upload Failed"

  @edge @ac-18 @br-14 @functional @tc-010
  Scenario: [TC-010] Bulk stage change is not available yet: Change stage is disabled in the bulk action bar
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the pagination label reads "Showing 1–1 of 1 leads"
    When the user clicks the "Assign" button and checks the checkbox that selects {{qaLeadName}}
    And with test data "{{qaLeadName}}"
    Then the text "1 selected" is displayed
    And the "Change stage" button is disabled

  @positive @ac-19 @ac-20 @functional @tc-011
  Scenario: [TC-011] Bulk task creation is not available yet: Add task is disabled while Export stays available
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the pagination label reads "Showing 1–1 of 1 leads"
    When the user clicks the "Assign" button and checks the checkbox that selects {{qaLeadName}}
    And with test data "{{qaLeadName}}"
    Then the "Add task" button is disabled
    And the "Export" button is displayed

  @positive @ac-21 @ac-22 @br-6 @br-10 @functional @ui @tc-012
  Scenario: [TC-012] Add lead panel opens with the documented fields and City is disabled until a State is chosen
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "Add a lead" button
    Then the "Add lead" heading is displayed
    When the user views the Contact section of the Add lead panel
    Then the "Full name *" field is displayed
    And the "Phone *" field is displayed
    And the "Email" field is displayed
    And the State dropdown shows "Select state"
    And the City dropdown is disabled
    When the user views the Requirement section of the Add lead panel
    Then the Project dropdown shows "Select project"
    And the Budget dropdown shows "Select budget"
    And the Product type dropdown shows "Select product type"
    And the "Save lead" button is disabled
    When the user clicks the "Cancel" button
    Then the "Add a lead" button is displayed

  @negative @ac-23 @br-7 @error-handling @tc-013
  Scenario: [TC-013] Add lead with an invalid phone number shows the phone validation and keeps Save lead disabled
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "Add a lead" button
    Then the "Add lead" heading is displayed
    When the user enters "ARIA QA Validation" in the "Full name *" field, enters {{invalidPhone}} in the "Phone *" field and clicks the "Email" field
    And with test data "{{invalidPhone}}"
    Then the validation {{phoneValidationError}} is displayed
    And the "Save lead" button is disabled
    When the user clicks the "Cancel" button
    Then the "Add a lead" button is displayed

  @negative @ac-24 @br-7 @error-handling @tc-014
  Scenario: [TC-014] Add lead with an invalid email shows the email validation and keeps Save lead disabled
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "Add a lead" button
    Then the "Add lead" heading is displayed
    When the user enters "ARIA QA Validation" in the "Full name *" field, enters "9000010601" in the "Phone *" field, enters {{invalidEmail}} in the "Email" field and clicks the "Notes" field
    And with test data "{{invalidEmail}}"
    Then the validation {{emailValidationError}} is displayed
    And the "Save lead" button is disabled
    When the user clicks the "Cancel" button
    Then the "Add a lead" button is displayed

  @negative @ac-25 @br-7 @error-handling @tc-015
  Scenario: [TC-015] Add lead with the Full name left empty keeps Save lead disabled
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "Add a lead" button
    Then the "Add lead" heading is displayed
    When the user enters "9000010601" in the "Phone *" field and leaves the "Full name *" field empty
    And with test data "9000010601"
    Then the "Save lead" button is disabled
    When the user clicks the "Cancel" button
    Then the "Add a lead" button is displayed

  @positive @ac-26 @ac-27 @br-8 @br-11 @functional @tc-016
  Scenario: [TC-016] Saving a lead with a valid name and phone shows the Lead added notification
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "Add a lead" button
    Then the "Add lead" heading is displayed
    When the user enters "ARIA QA Auto Lead" in the "Full name *" field, enters "9000010699" in the "Phone *" field and clicks the "Save lead" button
    And with test data "Full name: ARIA QA Auto Lead
Phone: 9000010699"
    Then the notification "Lead added" is displayed

  @positive @ac-28 @ac-29 @ac-30 @ac-31 @ac-32 @functional @tc-017
  Scenario: [TC-017] Import leads opens on the upload step and a chosen CSV shows the mapping preview and row count
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "Import" button
    Then the "Import leads" heading is displayed
    And the text "Click to upload CSV file" is displayed
    And the "Download template" button is displayed
    And the team {{csvImportTeam1}} is displayed
    And the team {{csvImportTeam2}} is displayed
    And the team {{csvImportTeam3}} is displayed
    When the user uploads {{leadsCsvFile}}
    And with test data "{{leadsCsvFile}}"
    Then the "Import 2 leads" button is displayed
    And the "Change file" button is displayed
    And the text "Preview (first 2 rows)" is displayed
    When the user clicks the "Cancel" button
    Then the "Import" button is displayed

  @positive @ac-33 @functional @tc-018
  Scenario: [TC-018] Valid CSV with new leads completes all import steps and lead cards appear in the dashboard
    Given the user has an authenticated session, navigates to {{leadsPageUrl}}, and has opened the CSV Import Wizard with a valid CSV containing leads not already in the system
    Then the wizard is at Step 2 with column mapping displayed
    When the user completes column mapping and submits
    Then Step 3 displays the uploaded lead data in table format
    When the user proceeds to Step 4 and clicks Confirm
    Then the leads are uploaded and the lead cards appear in the Leads List dashboard

  @negative @ac-34 @br-12 @error-handling @tc-019
  Scenario: [TC-019] Importing a CSV file that was already imported is refused with Import failed
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "Import" button
    Then the "Import leads" heading is displayed
    When the user uploads {{leadsCsvFile}} and clicks the "Import 2 leads" button
    And with test data "{{leadsCsvFile}}"
    Then the notification "Import failed" is displayed
    When the user clicks the "Cancel" button
    Then the "Import" button is displayed

  @positive @ac-38 @ac-39 @ac-40 @ac-41 @ac-42 @ac-43 @br-9 @functional @tc-020
  Scenario: [TC-020] Opening a lead shows the Lead Detail header actions, tabs, empty Notes and the More actions menu
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the lead {{qaLeadName}} is displayed
    When the user clicks the lead {{qaLeadName}}
    Then the "Back to Leads" button is displayed
    And the "Edit" button is displayed
    And the "More actions" button is displayed
    And the "WhatsApp" button is displayed
    And the "SMS" button is displayed
    And the "Email" button is displayed
    When the user views the Lead Detail tabs
    Then the "Overview" tab is displayed
    And the "Timeline" tab is displayed
    And the "Notes" tab is displayed
    And the "Tasks" tab is displayed
    When the user clicks the "Notes" tab
    Then the "Add new note" button is displayed
    And the heading "No notes yet" is displayed
    When the user clicks the "More actions" button
    Then the "Edit lead info" menu item is displayed
    And the "Share lead" menu item is displayed
    And the "Delete lead" menu item is displayed

  @edge @ac-44 @ac-45 @br-2 @br-9 @functional @tc-021
  Scenario: [TC-021] Reassigning a lead from Lead Detail shows the Lead assigned notification
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the lead {{qaLeadName}} is displayed
    When the user clicks the lead {{qaLeadName}}
    Then the "Reassign" button is displayed
    When the user clicks the "Reassign" button
    Then the "Assign Lead" heading is displayed
    And the text "Select a team member to assign this lead." is displayed
    When the user clicks the "Bikash" button and clicks the "Assign" button
    Then the notification "Lead assigned" is displayed

  @positive @ac-3 @functional @tc-022
  Scenario: [TC-022] Exporting the leads that match the current search shows the Export ready notification
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user enters {{qaLeadName}} in the "Search leads" field
    And with test data "{{qaLeadName}}"
    Then the pagination label reads "Showing 1–1 of 1 leads"
    When the user clicks the "Export the leads matching the current filters to CSV" button
    Then the notification "Export ready" is displayed
    And the text "Your leads CSV has been downloaded." is displayed

  @positive @ac-35 @ac-36 @br-4 @smoke @functional @tc-023
  Scenario: [TC-023] Import history shows the status filter and the job table columns
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "View past CSV import jobs" button
    Then the "Import history" heading is displayed
    And the "Back to leads" link is displayed
    When the user views the status filter
    Then the Status filter is displayed
    When the user views the job table
    Then the "File" column header is displayed
    And the "Status" column header is displayed
    And the "Rows" column header is displayed
    And the "Failed" column header is displayed
    And the "Assigned" column header is displayed
    And the "Duration" column header is displayed
    And the "When" column header is displayed
    And the "Actions" column header is displayed

  @negative @ac-36 @ac-37 @br-4 @functional @error-handling @tc-024
  Scenario: [TC-024] Import history shows the Failed column and offers Bulk assign for unassigned leads
    Given the user navigates to {{leadsPageUrl}}
    Then the "Leads" heading is displayed
    When the user clicks the "View past CSV import jobs" button
    Then the "Import history" heading is displayed
    When the user views the unassigned leads notice and the job table
    Then the "Bulk assign" button is displayed
    And the "Failed" column header is displayed
