@runner-smoke
Feature: Container runner smoke check
  Verifies the Playwright browser runtime reaches the configured target URL and renders visible content.

  Scenario: Target page loads over HTTP(S) in headless Chromium
    Given the target base URL is open in Chromium
    Then the HTTP response status should be healthy
    And the page should have a non-empty title
    And the page body should contain visible text
