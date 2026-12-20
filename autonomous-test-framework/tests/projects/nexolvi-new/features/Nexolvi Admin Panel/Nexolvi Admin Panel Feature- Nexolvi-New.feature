Feature: Nexolvi Admin Panel — Authentication & Session Management — US-01 Nexolvi Admin Panel Authentication
  As a admin panel user
  I want to sign in with work email and password, maintain a persistent session, and log out securely
  So that access the Nexolvi admin workspace while keeping the session secure

  @positive @ac-1 @smoke @functional @tc-nexolviadminpanel-001
  Scenario: [TC-NEXOLVIADMINPANEL-001] Opening /login with no active session renders the sign-in screen at the requested URL
    Given the user has no active session
    Then the browser storage contains no auth-related keys
    When the user navigates to /login
    Then the sign-in screen is displayed and the address bar shows /login

  @positive @ac-3 @br-1 @functional @tc-nexolviadminpanel-002
  Scenario: [TC-NEXOLVIADMINPANEL-002] Sign in button becomes enabled when both Work email and Password fields contain at least one character
    Given the user is on the sign-in screen at /login
    Then the "Sign in" button is disabled
    When the user enters {{validEmail}} into the "Work email" field
    Then the "Sign in" button remains disabled
    When the user enters {{validPassword}} into the "PASSWORD" field
    Then the "Sign in" button is enabled

  @positive @ac-5 @br-2 @functional @cap-network-observe @tc-nexolviadminpanel-072
  Scenario: [TC-NEXOLVIADMINPANEL-072] Clicking Sign in sends exactly one POST to /auth/login with credentials exactly as typed
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then exactly one POST to /auth/login is sent with the body containing login_id equal to {{validEmail}} and password equal to {{validPassword}}

  @positive @ac-7 @ac-8 @br-8 @functional @cap-network-observe @tc-nexolviadminpanel-073
  Scenario: [TC-NEXOLVIADMINPANEL-073] Successful sign-in navigates the user to the Dashboard at /
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the user is navigated to / and the Dashboard is displayed

  @positive @ac-11 @functional @cap-storage-read @cap-multi-context @tc-nexolviadminpanel-074
  Scenario: [TC-NEXOLVIADMINPANEL-074] Opening /login in a new tab with a remembered session shows the Dashboard
    Given the user has a valid remembered session stored in local storage
    Then local storage contains the access token and user record
    When the user opens a new tab and navigates to /login
    Then the Dashboard is displayed at /

  @positive @ac-13 @br-13 @functional @tc-nexolviadminpanel-004
  Scenario: [TC-NEXOLVIADMINPANEL-004] A signed-in user navigating to /login is redirected to the Dashboard
    Given the user is signed in and on the Dashboard at /
    Then the Dashboard is displayed
    When the user navigates to /login
    Then the user is redirected to / and the Dashboard is displayed

  @positive @ac-14 @functional @tc-nexolviadminpanel-075
  Scenario: [TC-NEXOLVIADMINPANEL-075] Clicking Logout in the avatar menu opens the logout confirmation dialog
    Given the user is signed in and on the Dashboard at /
    Then the Dashboard is displayed
    When the user clicks the avatar menu and selects Logout
    Then a confirmation dialog is displayed with the message 'Are you sure you want to log out? Any unsaved changes will be lost.' and two buttons: 'Cancel' and 'Log out'

  @positive @ac-15 @functional @tc-nexolviadminpanel-076
  Scenario: [TC-NEXOLVIADMINPANEL-076] Clicking Cancel in the logout dialog closes the dialog and keeps the user signed in
    Given the user is signed in and the logout confirmation dialog is open
    Then the dialog shows the message 'Are you sure you want to log out? Any unsaved changes will be lost.'
    When the user clicks 'Cancel'
    Then the dialog is closed and the user remains signed in on the Dashboard with no change to the session

  @positive @ac-16 @br-7 @functional @cap-storage-read @tc-nexolviadminpanel-077
  Scenario: [TC-NEXOLVIADMINPANEL-077] Clicking Log out clears local storage, navigates to /login, and shows the sign-in screen
    Given the user is signed in and the logout confirmation dialog is open
    Then the dialog shows the 'Log out' button
    When the user clicks 'Log out'
    Then local storage is empty, the address is /login, and the sign-in screen is displayed in its initial state

  @negative @ac-43 @error-handling @cap-storage-read @tc-nexolviadminpanel-040
  Scenario: [TC-NEXOLVIADMINPANEL-040] Gateway returns 401 for invalid credentials and the error banner displays Login failed
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{invalidPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the error banner displays 'Login failed', the "Sign in" button is re-enabled, the typed values are preserved in the fields, the URL remains /login, and nothing is stored in local or session storage

  @negative @ac-4 @br-1 @functional @tc-nexolviadminpanel-099
  Scenario: [TC-NEXOLVIADMINPANEL-099] Sign in button remains disabled and Enter sends no request when only one field has a value
    Given the user is on the sign-in screen at /login
    Then the "Sign in" button is disabled
    When the user enters {{validEmail}} into the "Work email" field and leaves the "PASSWORD" field empty and presses Enter
    Then the "Sign in" button remains disabled and no error message is shown

  @negative @ac-50 @error-handling @cap-network-observe @tc-nexolviadminpanel-100
  Scenario: [TC-NEXOLVIADMINPANEL-100] Pressing Enter while Sign in button is disabled sends no request and shows no message
    Given the user is on the sign-in screen at /login
    Then the "Sign in" button is disabled
    When the user presses Enter without entering any value in the "Work email" or "PASSWORD" fields
    Then no request is sent and no message is shown

  @negative @ac-49 @error-handling @tc-nexolviadminpanel-101
  Scenario: [TC-NEXOLVIADMINPANEL-101] Typing in Work email field while error banner is visible removes the banner
    Given the user is on the sign-in screen at /login with the error banner visible after a failed sign-in
    Then the error banner is displayed
    When the user types any character into the "Work email" field
    Then the error banner is no longer displayed

  @negative @ac-49 @error-handling @tc-nexolviadminpanel-102
  Scenario: [TC-NEXOLVIADMINPANEL-102] Toggling Remember me checkbox while error banner is visible does not remove the banner
    Given the user is on the sign-in screen at /login with the error banner visible after a failed sign-in
    Then the error banner is displayed
    When the user clicks the "Remember me for 30 days" checkbox
    Then the error banner remains displayed

  @negative @ac-44 @error-handling @cap-network-simulate @tc-nexolviadminpanel-030
  Scenario: [TC-NEXOLVIADMINPANEL-030] Gateway returns non-2xx response with a text message field and banner displays that text verbatim
    Given the gateway is simulated to answer 400 with a body containing a top-level text field set to {{gatewayErrorMessage}}
    Then the simulation is configured
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the error banner displays {{gatewayErrorMessage}} verbatim

  @negative @ac-45 @error-handling @cap-network-simulate @tc-nexolviadminpanel-031
  Scenario: [TC-NEXOLVIADMINPANEL-031] Gateway is unreachable and the banner displays the browser network error text
    Given the gateway is simulated to be unreachable
    Then the simulation is configured
    When the user navigates to /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the error banner displays the browser's own network error text and the form remains usable

  @negative @ac-46 @error-handling @cap-network-simulate @tc-nexolviadminpanel-032
  Scenario: [TC-NEXOLVIADMINPANEL-032] Gateway returns 2xx with empty body and banner displays Empty response from server
    Given the gateway is simulated to answer 200 with an empty body
    Then the simulation is configured
    When the user navigates to /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the error banner displays 'Empty response from server'

  @negative @ac-47 @error-handling @cap-network-simulate @tc-nexolviadminpanel-033
  Scenario: [TC-NEXOLVIADMINPANEL-033] Gateway returns 2xx with non-JSON body and banner displays Invalid JSON response from server
    Given the gateway is simulated to answer 200 with a non-JSON body
    Then the simulation is configured
    When the user navigates to /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the error banner displays 'Invalid JSON response from server'

  @negative @ac-48 @error-handling @cap-network-simulate @tc-nexolviadminpanel-034
  Scenario: [TC-NEXOLVIADMINPANEL-034] Gateway returns 2xx JSON without a token field and banner displays the no-token message
    Given the gateway is simulated to answer 200 with a JSON body that contains no token field
    Then the simulation is configured
    When the user navigates to /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the error banner displays {{noTokenMessage}}

  @negative @ac-18 @br-9 @functional @cap-network-observe @cap-network-simulate @tc-nexolviadminpanel-103
  Scenario: [TC-NEXOLVIADMINPANEL-103] Access-context call fails after valid token received and sign-in still succeeds navigating to /
    Given the gateway is simulated to answer the POST /auth/login with a valid 2xx token response and to fail the GET /users/me/access/compact call
    Then the simulation is configured
    When the user navigates to /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the user is navigated to / and the Dashboard is displayed, tenant is derived from the token, and is_super_admin is false

  @negative @ac-12 @functional @cap-network-simulate @cap-storage-read @cap-storage-seed @cap-clock @tc-nexolviadminpanel-080
  Scenario: [TC-NEXOLVIADMINPANEL-080] App load with remembered session whose auth_expires_at is in the past clears storage and shows sign-in screen
    Given the gateway is simulated to answer app load requests normally
    Then the simulation is configured
    When local storage key 'auth_expires_at' is seeded with a timestamp in the past and the user loads the application
    Then the access token, user record, and 'auth_expires_at' key are removed from local storage and the sign-in screen is displayed

  @negative @ac-20 @functional @cap-storage-read @tc-nexolviadminpanel-104
  Scenario: [TC-NEXOLVIADMINPANEL-104] After logout reloading / shows the sign-in screen confirming local storage is cleared
    Given the user has just completed logout and the sign-in screen is displayed at /login
    Then local storage is empty
    When the user navigates to /
    Then the sign-in screen is displayed, confirming local storage has been cleared

  @edge @ac-3 @br-1 @functional @tc-nexolviadminpanel-014
  Scenario: [TC-NEXOLVIADMINPANEL-014] Sign in button is enabled when both fields contain whitespace-only values
    Given the user is on the sign-in screen at /login
    Then the "Sign in" button is disabled
    When the user enters {{whitespaceOnlyValue}} into the "Work email" field and {{whitespaceOnlyValue}} into the "PASSWORD" field
    Then the "Sign in" button is enabled

  @edge @ac-5 @br-2 @functional @cap-network-observe @tc-nexolviadminpanel-081
  Scenario: [TC-NEXOLVIADMINPANEL-081] Credentials containing whitespace are sent exactly as typed with no trimming
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user enters {{whitespaceOnlyValue}} into the "Work email" field and {{whitespaceOnlyValue}} into the "PASSWORD" field and clicks "Sign in"
    Then exactly one POST to /auth/login is sent with login_id equal to {{whitespaceOnlyValue}} and password equal to {{whitespaceOnlyValue}} exactly as typed

  @edge @ac-16 @functional @tc-nexolviadminpanel-082
  Scenario: [TC-NEXOLVIADMINPANEL-082] After logout pressing Browser Back changes the address to / but still shows the sign-in screen
    Given the user has just completed logout and the sign-in screen is displayed at /login
    Then the sign-in screen is displayed
    When the user presses the browser Back button
    Then the address changes to / but the sign-in screen is still displayed

  @edge @ac-19 @functional @cap-network-simulate @cap-storage-seed @tc-nexolviadminpanel-083
  Scenario: [TC-NEXOLVIADMINPANEL-083] Setting auth_expires_at to a past timestamp and reloading shows the sign-in screen
    Given the gateway is simulated to answer app load requests normally
    Then the simulation is configured
    When local storage key 'auth_expires_at' is seeded with a past timestamp and the page is reloaded
    Then the sign-in screen is displayed

  @edge @ac-29 @ui @tc-nexolviadminpanel-016
  Scenario: [TC-NEXOLVIADMINPANEL-016] Show/hide password toggle reveals and re-masks the password without submitting the form
    Given the user is on the sign-in screen at /login
    Then the "PASSWORD" field is masked
    When the user enters {{validPassword}} into the "PASSWORD" field and clicks "Show password"
    Then the password is visible and the toggle icon is named 'Hide password'
    When the user clicks "Hide password"
    Then the "PASSWORD" field is masked again and the toggle icon is named 'Show password'

  @edge @ac-22 @ui @cap-viewport @cap-css-style @tc-nexolviadminpanel-105
  Scenario: [TC-NEXOLVIADMINPANEL-105] At viewport width >= 1150 px the card displays two columns with brand panel and form panel
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user views the page at a viewport of 1150x800
    Then the card displays two columns: a brand panel on the left approximately 48% wide and a form panel on the right with max-width 424 px

  @edge @ac-23 @ui @cap-viewport @tc-nexolviadminpanel-106
  Scenario: [TC-NEXOLVIADMINPANEL-106] At viewport width < 1150 px the card is edge-to-edge with brand panel stacked above form panel
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user views the page at a viewport of 1149x800
    Then the card is edge-to-edge with the brand panel stacked above the form panel and no horizontal overflow

  @positive @ac-2 @smoke @functional @tc-nexolviadminpanel-038
  Scenario: [TC-NEXOLVIADMINPANEL-038] Sign-in screen initial state shows focused email field and disabled Sign in button
    Given the user has no active session
    Then the browser storage contains no auth-related keys
    When the user navigates to /login
    Then the sign-in screen is displayed
    When the user views the sign-in form
    Then the Work email field is focused and empty, the Password field is empty and masked, the Remember me checkbox is checked, the Sign in button is disabled, and no error banner is shown

  @positive @ac-9 @br-3 @functional @cap-storage-read @cap-clock @tc-nexolviadminpanel-056
  Scenario: [TC-NEXOLVIADMINPANEL-056] Successful sign-in with Remember me checked stores session in local storage with 30-day expiry
    Given the user is on the sign-in screen at /login
    Then the Remember me checkbox is checked
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then local storage key 'auth_expires_at' holds a timestamp approximately 30 days from now, the access token and user record are present in local storage, and nothing auth-related is stored in session storage

  @positive @ac-6 @functional @tc-nexolviadminpanel-094
  Scenario: [TC-NEXOLVIADMINPANEL-094] While sign-in request is in flight the Sign in button is disabled and shows Signing in…
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the Sign in button is disabled and displays 'Signing in…', and the Work email field, Password field, and Remember me checkbox remain editable

  @positive @ac-25 @functional @ui @tc-nexolviadminpanel-097
  Scenario: [TC-NEXOLVIADMINPANEL-097] Form panel contains all required elements with correct labels and placeholder text
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user views the form panel
    Then the H2 'Welcome to Nexolvi' is displayed, the subtitle 'Sign in to access your Nexolvi workspace.' is displayed, the Work email field has label 'WORK EMAIL' and placeholder 'you@company.com', the Password field has label 'PASSWORD' and placeholder 'Enter your password', the Remember me checkbox is present, the Sign in button is present, download links are present, and the footer is present

  @edge @ac-10 @br-4 @functional @cap-storage-read @cap-multi-context @tc-nexolviadminpanel-095
  Scenario: [TC-NEXOLVIADMINPANEL-095] With Remember me unchecked session is stored in session storage and a new tab shows the sign-in screen
    Given the user is on the sign-in screen at /login
    Then the Remember me checkbox is checked
    When the user unchecks the "Remember me for 30 days" checkbox
    Then the Remember me checkbox is unchecked
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the access token and user record are stored in session storage with no expiry stamp and nothing auth-related is stored in local storage
    When the user opens a new tab and navigates to /login
    Then the sign-in screen is displayed in the new tab

  @edge @ac-37 @ui @cap-keyboard-nav @tc-nexolviadminpanel-107
  Scenario: [TC-NEXOLVIADMINPANEL-107] Tab order with empty form follows the documented sequence
    Given the user is on the sign-in screen at /login with both fields empty
    Then the "Work email" field is focused
    When the user presses Tab
    Then the "PASSWORD" field is focused
    When the user presses Tab
    Then the Remember me checkbox is focused
    When the user presses Tab
    Then the "For macOS" link is focused
    When the user presses Tab
    Then the "For Windows" link is focused
    When the user presses Tab
    Then the "Contact your administrator" link is focused

  @positive @ac-17 @functional @tc-nexolviadminpanel-085
  Scenario: [TC-NEXOLVIADMINPANEL-085] After logout navigating directly to a protected URL shows the sign-in screen
    Given the user has completed logout and is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user navigates directly to /login
    Then the sign-in screen is displayed

  @positive @ac-21 @ui @cap-viewport @cap-css-style @tc-nexolviadminpanel-044
  Scenario: [TC-NEXOLVIADMINPANEL-044] Sign-in screen occupies the full viewport with gradient background and constrained card
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user views the sign-in screen layout
    Then the sign-in screen occupies the full viewport with a pale diagonal gradient background and its own vertical scroll, and the card is white, rounded, and has a maximum width of 1180 px

  @positive @ac-24 @ui @cap-css-style @tc-nexolviadminpanel-018
  Scenario: [TC-NEXOLVIADMINPANEL-018] Brand panel contains the Nexolvi logo, H1 heading, and three static highlights
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user views the brand panel
    Then the img "Nexolvi" is present and is not a link, the H1 'One platform. Every business connection.' is displayed with the second sentence in light blue, and the three highlights 'Grow and retain revenue', 'Publish and serve every customer', and 'Measure and govern it all' are displayed

  @positive @ac-27 @ui @tc-nexolviadminpanel-093
  Scenario: [TC-NEXOLVIADMINPANEL-093] Work email field has autofill hint username and mobile keyboard hint email
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user inspects the "Work email" field
    Then the Work email field has autofill hint 'username' and mobile keyboard hint 'email'

  @positive @ac-28 @ui @tc-nexolviadminpanel-092
  Scenario: [TC-NEXOLVIADMINPANEL-092] Password field is masked by default and masked characters render larger once a value is present
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user enters {{validPassword}} into the "PASSWORD" field
    Then the Password field is masked, the masked characters render larger and wider, and the autofill hint is 'current-password'

  @positive @ac-30 @ui @tc-nexolviadminpanel-047
  Scenario: [TC-NEXOLVIADMINPANEL-047] Remember me checkbox is checked by default and toggles on click of box or label
    Given the user is on the sign-in screen at /login
    Then the Remember me checkbox is checked
    When the user clicks the "Remember me for 30 days" checkbox
    Then the Remember me checkbox is unchecked
    When the user clicks the label 'Remember me for 30 days'
    Then the Remember me checkbox is checked

  @positive @ac-31 @ui @cap-css-style @tc-nexolviadminpanel-091
  Scenario: [TC-NEXOLVIADMINPANEL-091] Sign in button is full-width and dark navy and shows not-allowed cursor when disabled
    Given the user is on the sign-in screen at /login with both fields empty
    Then the sign-in screen is displayed
    When the user views the "Sign in" button
    Then the Sign in button is full-width and dark navy, is faded, and has CSS property cursor with value not-allowed

  @positive @ac-32 @ac-55 @br-11 @ui @tc-nexolviadminpanel-022
  Scenario: [TC-NEXOLVIADMINPANEL-022] Forgot password button is not rendered on the sign-in screen
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user views the sign-in form
    Then no 'Forgot password?' button or link is rendered on the sign-in screen

  @positive @ac-33 @ui @tc-nexolviadminpanel-088
  Scenario: [TC-NEXOLVIADMINPANEL-088] Footer contains the correct text and contact line
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user views the footer
    Then the footer contains 'One login. Your entire Nexolvi workspace.' and 'Don't have access? Contact your administrator'

  @positive @ac-34 @ui @tc-nexolviadminpanel-089
  Scenario: [TC-NEXOLVIADMINPANEL-089] For macOS download link points to the correct CDN URL and opens in the same tab
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user inspects the "For macOS" link
    Then the 'For macOS' link points to http://cdn.nexolvi.ai/dmg/Nexolvi%20Admin%20Panel-1.0.0-universal.dmg and opens in the same tab

  @positive @ac-35 @ui @tc-nexolviadminpanel-090
  Scenario: [TC-NEXOLVIADMINPANEL-090] For Windows download link points to the correct CDN URL and opens in the same tab
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user inspects the "For Windows" link
    Then the 'For Windows' link points to http://cdn.nexolvi.ai/dmg/Nexolvi%20Admin%20Panel-1.0.0-universal.exe and opens in the same tab

  @positive @ac-36 @ui @cap-css-style @tc-nexolviadminpanel-025
  Scenario: [TC-NEXOLVIADMINPANEL-025] Contact your administrator link is a mailto with no prefilled subject or body and is underlined on hover
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user hovers over the "Contact your administrator" link
    Then the link href is mailto:info@nexolvi.ai, has no subject or body prefilled, and has CSS property text-decoration with value underline

  @positive @ac-38 @ui @tc-nexolviadminpanel-026
  Scenario: [TC-NEXOLVIADMINPANEL-026] Browser tab title is Nexolvi on a fresh load of the sign-in screen
    Given the user has no active session
    Then the browser storage contains no auth-related keys
    When the user navigates to /login
    Then the browser tab title is 'Nexolvi'

  @positive @ac-40 @accessibility @tc-nexolviadminpanel-027
  Scenario: [TC-NEXOLVIADMINPANEL-027] Nexolvi logo has alt text Nexolvi
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user inspects the img "Nexolvi"
    Then the Nexolvi logo has alt text 'Nexolvi'

  @positive @ac-41 @accessibility @tc-nexolviadminpanel-028
  Scenario: [TC-NEXOLVIADMINPANEL-028] Decorative logos in download links are hidden from assistive technology
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user inspects the download link area
    Then the decorative logos in the download links are hidden from assistive technology

  @positive @ac-42 @accessibility @tc-nexolviadminpanel-029
  Scenario: [TC-NEXOLVIADMINPANEL-029] Form field labels are programmatically bound to their respective inputs
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user inspects the Work email and Password fields
    Then the label 'WORK EMAIL' is programmatically bound to the Work email input and the label 'PASSWORD' is programmatically bound to the Password input

  @positive @ac-51 @security @cap-storage-read @tc-nexolviadminpanel-069
  Scenario: [TC-NEXOLVIADMINPANEL-069] Stored user record after successful sign-in contains all required fields
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the stored user record contains id, email, name, tenant_id, permissions, is_super_admin, access_token, and access_context

  @positive @ac-52 @br-6 @security @cap-storage-read @cap-storage-seed @tc-nexolviadminpanel-070
  Scenario: [TC-NEXOLVIADMINPANEL-070] Previous session is removed from both storage locations before the new session is written
    Given local storage key 'access_token' holds a previous session token and session storage key 'access_token' holds a previous session token
    Then both storage locations contain a previous session
    When the user navigates to /login and enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field and clicks "Sign in"
    Then the previous session keys are absent from both local storage and session storage and the new session is present in the appropriate storage location

  @positive @ac-53 @br-7 @security @cap-network-observe @cap-storage-read @tc-nexolviadminpanel-071
  Scenario: [TC-NEXOLVIADMINPANEL-071] Logout empties local storage completely and removes session from both storage locations without a gateway request
    Given the user is signed in and on the Dashboard at /
    Then the Dashboard is displayed
    When the user clicks "Logout" in the avatar menu and confirms by clicking the Log out button in the dialog
    Then local storage is completely empty, the session is removed from session storage, and no request was sent to the gateway

  @edge @ac-37 @ui @cap-keyboard-nav @tc-nexolviadminpanel-108
  Scenario: [TC-NEXOLVIADMINPANEL-108] Sign in button joins tab order after the Remember me checkbox when both fields are filled
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and {{validPassword}} into the "PASSWORD" field
    Then the Sign in button is enabled
    When the user moves focus to the "Remember me for 30 days" checkbox and presses Tab
    Then the Sign in button is focused

  @negative @ac-26 @ac-39 @ac-43 @ui @accessibility @error-handling @cap-css-style @tc-nexolviadminpanel-109
  Scenario: [TC-NEXOLVIADMINPANEL-109] Error banner appears with correct styling and role after a failed sign-in
    Given the user is on the sign-in screen at /login
    Then the sign-in screen is displayed
    When the user enters {{validEmail}} into the "Work email" field and an invalid password into the "PASSWORD" field and clicks "Sign in"
    Then the error banner is displayed above the form as a pink box with a red warning icon and dark red message text, has role='alert', has no close button, and the URL does not change
