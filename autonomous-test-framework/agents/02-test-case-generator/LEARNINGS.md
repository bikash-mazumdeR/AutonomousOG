# Agent 02 (Test Case Generator) — Persistent Learnings & Design Guardrails

Rules learned from test cases that could not be automated or that proved nothing. They hold for any application: nothing here describes a particular application under test. Notes about one application belong in that project's own learnings, never in this file.

<!-- type:negative,edge -->
---

## 1. Negative & Boundary Test Case Step Completeness (Populate Sibling Mandatory Fields)
* **Issue:** A negative test case that targets field A (a value under or over a boundary, invalid characters, an injection payload) and names only field A leaves the other mandatory fields empty. The form then stops at its generic "field is required" validation and the check on field A never runs.
* **Rule:** Every negative or boundary test case that targets one field must also state that every OTHER mandatory field of the form receives a valid, conforming value.
* **Pattern:**
  * **Step 1:** Enter the boundary or invalid input into the target field.
  * **Step 2:** Enter valid input into all other required fields, by placeholder (for example {{validPassword}}).
  * **Step 3:** Submit the form and verify the validation outcome the requirement documents for the target field.
<!-- /type -->

---

## 2. Test What the Requirement Makes Observable, and Declare What the Test Needs
* **Issue:** A test case that expects an artefact the requirement never describes (a specific network request, a token in a request header, a server-side hashing scheme) cannot be verified from the documented behaviour and times out or is parked.
* **Rule:** Write a test case only for behaviour the requirement makes observable, through the user interface or through an interface it documents, and declare every need beyond the page with its `@cap-*` tag.
  * A request the page sends may be asserted when the criterion names it (its path, its count, its body) under `@cap-network-observe`, or when the criterion is a simulated-gateway shape (`UI-SIM`) under `@cap-network-simulate` with the "Given the gateway is simulated to …" opening. Never assert a request the requirement does not name.
  * A security or architecture statement with no documented observable outcome (`CODE`, `UNKNOWN`) is not a test case: declare it `# UNCOVERED AC-N: @code-only` so the coverage report shows it as not automatable, and a person can decide how it is verified.

<!-- type:negative,edge -->
---

## 3. The Requirement Decides the Expected Result
* **Issue:** A requirement may state a behaviour (for example that leading and trailing whitespace is trimmed) that the application does not show today. A test case written to what the application currently does passes while the requirement is unmet.
* **Rule:** The expected result is what the requirement states, exactly. Never adjust an expected result to what an application is believed to do.
  * When the requirement states the outcome, assert that outcome.
  * When the requirement is silent or ambiguous about the outcome (accepted or rejected, trimmed or literal), do not choose one: leave the criterion uncovered so the open question is asked.
<!-- /type -->

---

## 4. Visual & Computed Style Expectations
* **Issue:** "The error is displayed in red" does not say which property is red: the text, the border, or the background of the message container. A test case that picks one asserts something the requirement did not state.
* **Rule:** Assert a colour or style only for the element and property the requirement names. When it names neither, state the expected result in the requirement's own words and do not add a property of your own.
