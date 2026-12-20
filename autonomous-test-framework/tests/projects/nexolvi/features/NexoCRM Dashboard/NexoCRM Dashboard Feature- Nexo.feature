Feature: NexoCRM Dashboard

  Rule: US-01 Manager KPI Cards
    As a team manager (tenant admin, team admin, team lead)
    I want to view KPI cards for Calls, Connect rate, Site visits booked, and Tasks due, each compared with the previous period up to the same time of day
    So that monitor team performance at a glance

  @positive @ac-1 @ac-2 @ac-3 @smoke @functional @ui @lane-ui @tc-nexocrmdashboard-001
  Scenario: [TC-NEXOCRMDASHBOARD-001] Manager view displays all four KPI cards with current and previous period values
    Given the user opens "/login"
    Then the login page is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "Password" field and clicks "Sign in"
    Then the dashboard is displayed at "/nexocall/dashboard"
    When the manager views the KPI cards section
    Then four KPI cards are displayed: "Calls", "Connect rate", "Site visits booked", and "Tasks due"
    And each KPI card shows the current period value compared with the previous period value up to the same time of day

  @negative @ac-4 @error-handling @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-002
  Scenario: [TC-NEXOCRMDASHBOARD-002] KPI card section shows Retry control independently when data endpoint fails
    Given the gateway is simulated to answer 500 with an empty body for the KPI cards data endpoint
    Then the simulation is active
    When the manager opens "/nexocall/dashboard"
    Then the KPI cards section displays a Retry control
    And the rest of the dashboard page remains displayed without being taken down

  @edge @ac-2 @br-1 @br-3 @functional @manual @lane-ui @tc-nexocrmdashboard-003
  Scenario: [TC-NEXOCRMDASHBOARD-003] Changing the period clears old KPI values and loads new period-comparison data
    Given the user is authenticated and the manager view of "/nexocall/dashboard" is displayed with KPI cards showing current period values
    Then the KPI cards section is visible with values for the current period
    When the manager selects a different period using the period control
    Then the old KPI numbers are cleared from the KPI cards section
    And the KPI cards are updated to show the current period value compared with the previous period value up to the same time of day for the newly selected period

  Rule: US-02 Agent Performance Table
    As a team manager (tenant admin, team admin, team lead)
    I want to view an agent performance table showing agent, calls, connect rate, talk time, visits, and deals, with above-average connect rates highlighted, and click a row to open that agent's leads
    So that identify top and underperforming agents quickly

  @positive @ac-3 @functional @lane-ui @tc-nexocrmdashboard-004
  Scenario: [TC-NEXOCRMDASHBOARD-004] Clicking an agent row in the performance table opens that agent's leads
    Given the user is on the manager view of "/nexocall/dashboard"
    Then the agent performance table is displayed
    When the user clicks a row in the agent performance table
    Then that agent's leads are opened

  @positive @ac-2 @br-1 @functional @lane-ui @tc-nexocrmdashboard-005
  Scenario: [TC-NEXOCRMDASHBOARD-005] Agent with connect rate at or above team average is visually highlighted
    Given the user is on the manager view of "/nexocall/dashboard"
    Then the agent performance table is displayed
    When the user views the connect rate column for an agent whose connect rate is at or above the team average
    Then that agent's connect rate is visually highlighted in the table

  @negative @ac-5 @error-handling @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-006
  Scenario: [TC-NEXOCRMDASHBOARD-006] Agent performance section shows Retry control independently when its data endpoint fails
    Given the gateway is simulated to answer 500 with an empty body
    Then the simulation is active
    When the user is on the manager view of "/nexocall/dashboard" and the agent performance data endpoint fails
    Then the agent performance section displays a Retry control independently of other sections

  @edge @ac-2 @br-1 @functional @lane-ui @tc-nexocrmdashboard-007
  Scenario: [TC-NEXOCRMDASHBOARD-007] Agent with connect rate exactly equal to the team average is highlighted
    Given the user is on the manager view of "/nexocall/dashboard"
    Then the agent performance table is displayed
    When the user views the connect rate column for an agent whose connect rate is exactly equal to the team average
    Then that agent's connect rate is visually highlighted in the table

  @positive @ac-1 @ac-4 @smoke @functional @ui @lane-ui @tc-nexocrmdashboard-008
  Scenario: [TC-NEXOCRMDASHBOARD-008] Manager view displays agent performance table with all required columns
    Given the user opens "/login"
    Then the login page is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "Password" field and clicks "Sign in"
    Then the manager view of "/nexocall/dashboard" is displayed
    When the user views the agent performance table on the manager view
    Then the table displays columns for agent, calls, connect rate, talk time, visits, and deals

  Rule: US-03 Needs Attention Panel
    As a team manager (tenant admin, team admin, team lead)
    I want to see a 'Needs attention' panel listing agents offline, unassigned leads older than 24 h, leads not called in 48 h, invalid numbers, and possible duplicates, each linking to the page that fixes it
    So that quickly identify and resolve operational blockers

  @negative @ac-5 @error-handling @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-009
  Scenario: [TC-NEXOCRMDASHBOARD-009] Needs attention section shows a Retry control when its data endpoint fails
    Given the gateway is simulated to answer 500 with an empty body
    Then the simulation is active
    When the user opens "/nexocall/dashboard" as a manager
    Then the 'Needs attention' section displays a Retry control independently

  @edge @ac-3 @br-1 @functional @lane-ui @tc-nexocrmdashboard-010
  Scenario: [TC-NEXOCRMDASHBOARD-010] Unassigned leads count is hidden from a user without permission to see all agents
    Given the user opens "/login"
    Then the login page is displayed
    When the user enters {{callerEmail}} into the "Work email" field and {{callerPassword}} into the "Password" field and clicks "Sign in"
    Then the dashboard is displayed for a user who does not have permission to see all agents
    When the user views the 'Needs attention' panel
    Then the unassigned leads count is not shown

  @positive @ac-1 @ac-2 @ac-4 @br-3 @br-4 @smoke @functional @ui @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-011
  Scenario: [TC-NEXOCRMDASHBOARD-011] Manager view displays the Needs attention panel with all documented items
    Given the user opens "/login"
    Then the login page is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "Password" field and clicks "Sign in"
    Then the manager view of "/nexocall/dashboard" is displayed
    When the manager views the 'Needs attention' panel
    Then the panel contains agents offline, unassigned leads older than 24 h, leads not called in 48 h, and possible duplicates
    And each item in the 'Needs attention' panel links to the page that resolves it

  Rule: US-04 Manager Charts and Activity Feed
    As a team manager (tenant admin, team admin, team lead)
    I want to view a lead sources donut chart, pipeline bars (each row opening leads in that stage), callback coverage (3+ late callbacks shown red), and a recent activity feed of 5 rows
    So that understand lead distribution, pipeline health and recent team activity

  @positive @ac-1 @ac-2 @ac-3 @ac-4 @ac-5 @smoke @functional @ui @lane-ui @tc-nexocrmdashboard-012
  Scenario: [TC-NEXOCRMDASHBOARD-012] Manager view displays all four dashboard sections on the dashboard page
    Given the user navigates to "/login"
    Then the login page is displayed
    When the user enters {{validEmail}} in the "Work email" field and {{validPassword}} in the "Password" field and clicks "Sign in"
    Then the user is authenticated and redirected to the dashboard
    When the user navigates to "/nexocall/dashboard"
    Then the manager view is displayed
    When the user views the manager view
    Then the lead sources donut chart section is visible
    And the pipeline bars section is visible
    And the callback coverage section is visible
    And the recent activity feed section is visible

  @positive @ac-2 @functional @lane-ui @tc-nexocrmdashboard-013
  Scenario: [TC-NEXOCRMDASHBOARD-013] Clicking a pipeline bar row opens leads in that stage
    Given the user is on the manager view of "/nexocall/dashboard"
    Then the pipeline bars section is displayed
    When the user clicks a pipeline bar row
    Then the leads in that pipeline stage are opened

  @positive @ac-3 @br-1 @functional @cap-css-style @lane-ui @tc-nexocrmdashboard-014
  Scenario: [TC-NEXOCRMDASHBOARD-014] Callback coverage displays late callbacks at or above the threshold in red
    Given the user is on the manager view of "/nexocall/dashboard"
    Then the callback coverage section is displayed
    When the user views a callback coverage entry with {{lateCallbackThreshold}} or more late callbacks
    Then The computed CSS color of that row’s Late number is rgb(179, 74, 64) (#b34a40). Its background and border are unchanged.

  @positive @ac-4 @functional @lane-ui @tc-nexocrmdashboard-015
  Scenario: [TC-NEXOCRMDASHBOARD-015] Recent activity feed shows exactly 5 rows
    Given the user is on the manager view of "/nexocall/dashboard"
    Then the recent activity feed section is displayed
    When the user views the recent activity feed
    Then the recent activity feed displays 5 rows

  @negative @ac-6 @error-handling @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-016
  Scenario: [TC-NEXOCRMDASHBOARD-016] A 403 on the activity feed endpoint hides only the activity feed card
    Given the gateway is simulated to answer 403 with an empty body for the activity feed endpoint
    Then the simulation is configured
    When the user navigates to "/nexocall/dashboard" and the manager view loads
    Then the activity feed card is hidden
    And the lead sources donut chart section remains visible
    And the pipeline bars section remains visible
    And the callback coverage section remains visible

  @negative @ac-7 @error-handling @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-017
  Scenario: [TC-NEXOCRMDASHBOARD-017] A failed chart data endpoint shows a Retry control only for that section
    Given the gateway is simulated to fail for the lead sources donut chart data endpoint
    Then the simulation is configured
    When the user navigates to "/nexocall/dashboard" and the manager view loads
    Then the lead sources donut chart section displays a Retry control
    And the pipeline bars section remains visible without a Retry control
    And the callback coverage section remains visible without a Retry control
    And the recent activity feed section remains visible without a Retry control

  @edge @ac-3 @br-1 @functional @cap-css-style @lane-ui @tc-nexocrmdashboard-018
  Scenario: [TC-NEXOCRMDASHBOARD-018] Callback coverage entry with exactly 3 late callbacks is shown in red
    Given the user is on the manager view of "/nexocall/dashboard"
    Then the callback coverage section is displayed
    When the user views a callback coverage entry with exactly "3" late callbacks
    Then The computed CSS color of that row’s Late number is rgb(179, 74, 64) (#b34a40). Its background and border are unchanged.

  Rule: US-05 Export Agent Performance CSV
    As a team manager (tenant admin, team admin, team lead)
    I want to export agent performance data as a CSV file named agent-performance-<date>.csv containing agent, calls, connected, connect rate, talk time (min), site visits, and deals
    So that analyse team performance data offline

  @positive @ac-1 @ac-2 @ac-3 @ac-4 @br-1 @br-2 @smoke @functional @ui @manual @needs-external @cap-external @lane-manual @tc-nexocrmdashboard-019
  Scenario: [TC-NEXOCRMDASHBOARD-019] Manager triggers export and receives a correctly named CSV with all required columns
    Given the user navigates to "/login"
    Then the login page is displayed
    When the user enters {{validEmail}} in the "Work email" field and {{validPassword}} in the "Password" field and clicks "Sign in"
    Then the dashboard at "/nexocall/dashboard" is displayed in the manager view
    When the manager views the export control on the manager view
    Then the export control is visible on the manager view of "/nexocall/dashboard"
    When the manager activates the export action
    Then a CSV file is downloaded with a filename matching the pattern "agent-performance-<date>.csv"
    And the downloaded CSV contains the columns: agent, calls, connected, connect rate, talk time (min), site visits, deals

  @negative @ac-5 @error-handling @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-020
  Scenario: [TC-NEXOCRMDASHBOARD-020] Export failure displays a Retry or error indicator independently in the section
    Given the gateway is simulated to answer 500 with an empty body
    Then the simulation is active
    When the user navigates to "/nexocall/dashboard" as a manager and activates the export action
    Then the section displays a Retry or error indicator independently

  @edge @ac-2 @br-1 @functional @manual @needs-external @cap-external @lane-manual @tc-nexocrmdashboard-021
  Scenario: [TC-NEXOCRMDASHBOARD-021] Exported CSV filename contains today's date in the agent-performance pattern
    Given the user is authenticated as a manager and is on "/nexocall/dashboard"
    Then the manager view is displayed
    When the manager activates the export action
    Then the downloaded CSV filename matches "agent-performance-<date>.csv" where <date> reflects the current date

  Rule: US-06 Caller KPI Cards
    As a caller (non-manager user)
    I want to view KPI cards for Your calls, Your connect rate (vs team average), Your callbacks, and Your open leads
    So that track personal calling performance at a glance

  @positive @ac-2 @functional @lane-ui @tc-nexocrmdashboard-022
  Scenario: [TC-NEXOCRMDASHBOARD-022] Your connect rate KPI card shows caller rate compared with team average
    Given the user is authenticated as a caller and the caller view of /nexocall/dashboard is displayed
    Then the KPI cards section is visible
    When the caller views the "Your connect rate (vs team average)" KPI card
    Then the card shows the caller's connect rate and the team average connect rate

  @negative @ac-4 @error-handling @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-023
  Scenario: [TC-NEXOCRMDASHBOARD-023] KPI section shows Retry control independently when the KPI data endpoint fails
    Given the gateway is simulated to answer 500 with an empty body
    Then the simulation is active
    When the caller navigates to /nexocall/dashboard
    Then the KPI cards section displays a Retry control independently of other page sections

  @edge @ac-1 @br-2 @functional @lane-ui @tc-nexocrmdashboard-024
  Scenario: [TC-NEXOCRMDASHBOARD-024] Changing the period clears old KPI numbers before new data arrives
    Given the user is authenticated as a caller and the caller view of /nexocall/dashboard is displayed
    Then the four KPI cards are displayed with current period data
    When the caller changes the period selection
    Then the KPI card values are cleared before the new data is displayed

  @positive @ac-1 @ac-2 @ac-3 @smoke @functional @ui @lane-ui @tc-nexocrmdashboard-025
  Scenario: [TC-NEXOCRMDASHBOARD-025] Caller view displays all four KPI cards on the dashboard
    Given the user opens "/login"
    Then the login page is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "Password" field and clicks "Sign in"
    Then the caller view of /nexocall/dashboard is displayed
    When the caller views the KPI cards section
    Then four KPI cards are displayed: "Your calls", "Your connect rate (vs team average)", "Your callbacks", and "Your open leads"

  Rule: US-07 Caller Detail Cards
    As a caller (non-manager user)
    I want to view detail cards for Your callbacks, Your queue (not called in 48 h, callbacks overdue, do-not-call flags, invalid numbers), Your targets, Your pipeline, and Your activity
    So that manage personal workload and pipeline effectively

  @positive @ac-1 @ac-2 @ac-5 @ac-6 @ac-7 @smoke @functional @ui @lane-ui @tc-nexocrmdashboard-026
  Scenario: [TC-NEXOCRMDASHBOARD-026] Caller view displays all core detail cards on the dashboard
    Given the user opens "/login"
    Then the login page is displayed
    When the user enters {{validEmail}} in the "Work email" field and {{validPassword}} in the "Password" field and clicks "Sign in"
    Then the caller view of "/nexocall/dashboard" is displayed
    When the user views the caller dashboard
    Then a 'Your callbacks' card is displayed
    And a 'Your queue' card is displayed
    And a 'Your pipeline' card is displayed
    And a 'Your activity' card is displayed

  @positive @ac-4 @br-2 @functional @lane-ui @tc-nexocrmdashboard-027
  Scenario: [TC-NEXOCRMDASHBOARD-027] Your targets card is displayed when the current vertical has targets configured
    Given the user is on the caller view of "/nexocall/dashboard" with a vertical that has targets configured
    Then the caller view is displayed
    When the user views the caller detail cards
    Then a 'Your targets' card is displayed

  @positive @ac-9 @functional @lane-ui @tc-nexocrmdashboard-028
  Scenario: [TC-NEXOCRMDASHBOARD-028] Callbacks empty state displays the documented message
    Given the user is on the caller view of "/nexocall/dashboard" with no callbacks due today
    Then the caller view is displayed
    When the user views the 'Your callbacks' card
    Then the empty state message 'No callbacks due today' is displayed

  @negative @ac-4 @br-2 @functional @lane-ui @tc-nexocrmdashboard-029
  Scenario: [TC-NEXOCRMDASHBOARD-029] Your targets card is hidden when the current vertical has no targets configured
    Given the user is on the caller view of "/nexocall/dashboard" with a vertical that has no targets configured
    Then the caller view is displayed
    When the user views the caller detail cards
    Then no 'Your targets' card is displayed

  @negative @ac-8 @error-handling @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-030
  Scenario: [TC-NEXOCRMDASHBOARD-030] A failed caller detail card endpoint shows an independent Retry control
    Given the gateway is simulated to answer 500 with an empty body for a caller detail card data endpoint
    Then the simulation is active
    When the user is on the caller view of "/nexocall/dashboard" and the affected card attempts to load its data
    Then that card section displays a Retry control independently of the other cards

  @edge @ac-3 @br-1 @functional @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-031
  Scenario: [TC-NEXOCRMDASHBOARD-031] Do-not-call flags item is hidden until the server sends a value for it
    Given the gateway is simulated to answer 200 with a body that omits the do-not-call flags value
    Then the simulation is active
    When the user views the 'Your queue' card on the caller view of "/nexocall/dashboard"
    Then the 'Do-not-call flags' item is not displayed in the 'Your queue' card
    When the gateway subsequently sends a value for do-not-call flags
    Then the 'Do-not-call flags' item becomes visible in the 'Your queue' card

  @positive @ac-1 @ac-2 @ac-5 @ac-6 @ac-7 @smoke @functional @ui @lane-ui @tc-nexocrmdashboard-032
  Scenario: [TC-NEXOCRMDASHBOARD-032] Caller view displays Your callbacks, Your queue, Your pipeline and Your activity cards
    Given the user is on the caller view of "/nexocall/dashboard"
    Then the caller view is displayed
    When the user views the detail cards section
    Then a 'Your callbacks' card is displayed
    And a 'Your queue' card is displayed
    And a 'Your pipeline' card is displayed
    And a 'Your activity' card is displayed

  Rule: US-08 Call Outcomes Donut Chart
    As a caller (non-manager user)
    I want to view a call outcomes donut chart showing connected, no answer, busy, switched off, and invalid number segments
    So that understand personal call outcome distribution

  @negative @ac-3 @error-handling @manual @needs-network_simulate @cap-network-simulate @lane-manual @tc-nexocrmdashboard-033
  Scenario: [TC-NEXOCRMDASHBOARD-033] Call outcomes section shows Retry control independently when its data endpoint fails
    Given the gateway is simulated to answer 500 with an empty body for the call outcomes data endpoint
    Then the simulation is active
    When the user opens "/nexocall/dashboard" as a caller
    Then the call outcomes section displays a Retry control independently

  @edge @ac-1 @ac-2 @functional @ui @lane-ui @tc-nexocrmdashboard-034
  Scenario: [TC-NEXOCRMDASHBOARD-034] Call outcomes donut chart remains visible after the caller navigates away and returns
    Given the user is authenticated as a caller and is on "/nexocall/dashboard"
    Then the call outcomes donut chart is displayed with all five segments
    When the user navigates away from "/nexocall/dashboard" and then returns to "/nexocall/dashboard"
    Then the call outcomes donut chart is still visible on the caller view with segments: connected, no answer, busy, switched off, and invalid number

  @positive @ac-1 @ac-2 @smoke @functional @ui @lane-ui @tc-nexocrmdashboard-035
  Scenario: [TC-NEXOCRMDASHBOARD-035] Caller views call outcomes donut chart on the dashboard
    Given the user opens "/login"
    Then the login page is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "Password" field and clicks "Sign in"
    Then the caller view of "/nexocall/dashboard" is displayed
    When the user views the call outcomes donut chart
    Then the donut chart is displayed with its segments visible

  @negative @ac-1 @ac-2 @functional @ui @lane-ui @tc-nexocrmdashboard-036
  Scenario: [TC-NEXOCRMDASHBOARD-036] Caller views call outcomes donut chart with all five segments on the dashboard
    Given the user opens "/login"
    Then the login page is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "Password" field and clicks "Sign in"
    Then the caller view of "/nexocall/dashboard" is displayed
    When the user views the call outcomes donut chart
    Then the chart displays segments for connected, no answer, busy, switched off, and invalid number
