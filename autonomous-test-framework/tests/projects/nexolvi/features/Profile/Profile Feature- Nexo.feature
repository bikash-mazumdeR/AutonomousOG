Feature: Profile Feature — US-01 View and Edit Profile Information
  As a authenticated user
  I want to view and update my account information including name, email, phone, and password
  So that keep my account details current and secure

  @negative @ac-2 @br-4 @functional @tc-profile-001
  Scenario: [TC-PROFILE-001] Sign In button is disabled when Email field is empty and Password is populated
    Given the user is on the login page at "https://admin.nexolvi.ai/login"
    Then the login page is displayed
    When the user clears the "Work email" field and enters {{validPassword}} in the "PASSWORD" field
    Then the "Sign in" button is disabled

  @negative @ac-2 @br-4 @functional @tc-profile-002
  Scenario: [TC-PROFILE-002] Sign In button is disabled when Password field is empty and Email is populated
    Given the user is on the login page at "https://admin.nexolvi.ai/login"
    Then the login page is displayed
    When the user enters {{validEmail}} in the "Work email" field and clears the "PASSWORD" field
    Then the "Sign in" button is disabled

  @edge @ac-2 @br-4 @functional @tc-profile-003
  Scenario: [TC-PROFILE-003] Sign In button is disabled when both Email and Password fields are empty
    Given the user is on the login page at "https://admin.nexolvi.ai/login"
    Then the login page is displayed
    When the user views the "Sign in" button with both "Work email" and "PASSWORD" fields empty
    Then the "Sign in" button is disabled

  @positive @ac-3 @smoke @functional @tc-profile-004
  Scenario: [TC-PROFILE-004] Valid credentials redirect the user to the Nexo Desk Dashboard
    Given the user is on the login page at "https://admin.nexolvi.ai/login"
    Then the login page is displayed
    When the user enters {{validEmail}} in the "Work email" field and {{validPassword}} in the "PASSWORD" field and clicks "Sign in"
    Then the user is redirected to the Nexo Desk Dashboard

  @negative @ac-24 @error-handling @tc-profile-005
  Scenario: [TC-PROFILE-005] Invalid email and incorrect password on login displays Login failed alert
    Given the user is on the login page at "https://admin.nexolvi.ai/login"
    Then the login page is displayed
    When the user enters "notanemail.nodomain" in the "Work email" field and {{invalidPassword}} in the "PASSWORD" field and clicks "Sign in"
    Then an alert with the message 'Login failed' is displayed

  @positive @ac-4 @ac-5 @ac-6 @ac-7 @functional @ui @tc-profile-006 @held
  Scenario: [TC-PROFILE-006] Profile button is visible on Dashboard and opens user menu with correct details
    Given the user is authenticated and on the Nexo Desk Dashboard
    Then the "B" button is visible at the top-left corner of the Dashboard
    When the user hovers over the "B" button
    Then a native browser tooltip with the text 'bikash.h' is displayed
    When the user clicks the "B" button
    Then a user menu is displayed containing the user initial, the user email associated with {{validEmail}}, the full name 'Bikash h', a 'Profile' option, and a 'Logout' option

  @positive @ac-8 @ac-9 @ac-10 @ac-11 @ac-12 @smoke @functional @ui @tc-profile-007
  Scenario: [TC-PROFILE-007] Clicking Profile opens My Profile modal with correct header, description, and pre-populated fields
    Given the user is authenticated and on the Nexo Desk Dashboard
    Then the Dashboard is displayed
    When the user clicks the "B" button and then clicks 'Profile' in the user menu
    Then the My Profile modal is displayed
    And the header title 'My Profile' is displayed
    And the description text 'View and edit your account information.' is displayed
    And a Close (X) button is displayed in the top-right corner of the modal
    And the Name, Email, and Phone fields are pre-populated with the user's current account information

  @edge @ac-13 @functional @tc-profile-008
  Scenario: [TC-PROFILE-008] Name, Email, and Phone fields in My Profile modal are individually editable
    Given the user has opened the My Profile modal
    Then the My Profile modal is displayed with the Name, Email, and Phone fields
    When the user edits the "Name" field with {{updatedName}}
    Then the "Name" field reflects the entered value {{updatedName}}
    When the user edits the "Email" field with {{updatedEmail}}
    Then the "Email" field reflects the entered value {{updatedEmail}}
    When the user edits the "Phone" field with {{updatedPhone}}
    Then the "Phone" field reflects the entered value {{updatedPhone}}

  @positive @ac-14 @functional @tc-profile-009
  Scenario: [TC-PROFILE-009] My Profile modal displays Change Password section with New Password and Confirm Password fields
    Given the user has opened the My Profile modal
    Then the My Profile modal is displayed
    When the user views the Change Password section
    Then a 'New Password' input field with placeholder {{newPasswordPlaceholder}} is displayed
    And a 'Confirm Password' input field with placeholder {{confirmPasswordPlaceholder}} is displayed

  @positive @ac-15 @br-2 @functional @tc-profile-010
  Scenario: [TC-PROFILE-010] Saving changes with blank password fields preserves the existing password
    Given the user has opened the My Profile modal
    Then the My Profile modal is displayed with the New Password and Confirm Password fields empty
    When the user leaves the New Password and Confirm Password fields blank and clicks Save Changes
    Then a toast message 'Profile updated successfully.' is displayed at the bottom-right corner
    And the existing password is preserved unchanged

  @negative @ac-16 @br-1 @error-handling @tc-profile-011 @held
  Scenario: [TC-PROFILE-011] Mismatched New Password and Confirm Password shows toast and rejects save
    Given the user has opened the My Profile modal with the Name, Email, and Phone fields populated with valid values
    Then the My Profile modal is displayed
    When the user enters {{newPassword}} in the New Password field and {{mismatchedPassword}} in the Confirm Password field and clicks Save Changes
    Then a toast message {{passwordMismatchToast}} is displayed at the bottom-right corner
    And the save is rejected

  @positive @ac-17 @functional @tc-profile-012
  Scenario: [TC-PROFILE-012] Clicking Cancel closes the My Profile modal and discards unsaved changes
    Given the user has opened the My Profile modal and has made unsaved changes to the Name field
    Then the My Profile modal is displayed with unsaved changes
    When the user clicks Cancel
    Then the My Profile modal is closed
    And the user remains on the Dashboard
    And the unsaved changes are discarded

  @positive @ac-18 @functional @tc-profile-013
  Scenario: [TC-PROFILE-013] Clicking the Close X button closes the My Profile modal
    Given the user has opened the My Profile modal
    Then the My Profile modal is displayed
    When the user clicks the Close (X) button in the top-right corner
    Then the My Profile modal is closed

  @positive @ac-19 @functional @tc-profile-014
  Scenario: [TC-PROFILE-014] Saving valid profile changes displays Profile updated successfully toast
    Given the user has opened the My Profile modal with valid Name, Email, and Phone values pre-populated
    Then the My Profile modal is displayed
    When the user clicks Save Changes with the Name, Email, and Phone fields containing valid values and both password fields left blank
    Then a toast message 'Profile updated successfully.' is displayed at the bottom-right corner

  @negative @ac-21 @br-3 @error-handling @tc-profile-015
  Scenario: [TC-PROFILE-015] Clearing the Name field and saving shows Name is required error
    Given the user has opened the My Profile modal with the Email and Phone fields containing valid values
    Then the My Profile modal is displayed
    When the user clears the Name field and clicks Save Changes
    Then the error message 'Name is required' is displayed below the Name field

  @negative @ac-22 @br-3 @error-handling @tc-profile-016
  Scenario: [TC-PROFILE-016] Clearing the Email field and saving shows Email is required error
    Given the user has opened the My Profile modal with the Name and Phone fields containing valid values
    Then the My Profile modal is displayed
    When the user clears the Email field and clicks Save Changes
    Then the error message 'Email is required' is displayed below the Email field

  @negative @ac-23 @br-3 @error-handling @tc-profile-017
  Scenario: [TC-PROFILE-017] Non-numeric characters in Phone field shows Enter a valid phone number error
    Given the user has opened the My Profile modal with the Name and Email fields containing valid values
    Then the My Profile modal is displayed
    When the user enters {{nonNumericPhone}} in the Phone field and clicks Save Changes
    And with test data "{{nonNumericPhone}}"
    Then the error message 'Enter a valid phone number' is displayed below the Phone field

  @positive @ac-1 @smoke @functional @tc-profile-018
  Scenario: [TC-PROFILE-018] Login page displays required fields and Sign In button
    Given the user navigates to "https://admin.nexolvi.ai/login"
    Then the login page is displayed
    When the user views the login page controls
    Then an Email field, a Password field, a 'Remember me for 30 days' checkbox, and a Sign In button are displayed

  @positive @ac-20 @functional @tc-profile-019
  Scenario: [TC-PROFILE-019] Reopening My Profile modal after save reflects updated profile information
    Given the user is on the Dashboard and the My Profile modal is open with pre-populated fields
    Then the My Profile modal is displayed with the current account information
    When the user clears the "Name" field and enters {{updatedName}}
    Then the "Name" field contains {{updatedName}}
    When the user clears the "Phone" field and enters {{updatedPhone}}
    Then the "Phone" field contains {{updatedPhone}}
    When the user clicks "Save Changes"
    Then a toast message 'Profile updated successfully.' is displayed at the bottom-right corner
    When the user reopens the My Profile modal
    Then the Name field is pre-populated with {{updatedName}}
    And the Phone field is pre-populated with {{updatedPhone}}
