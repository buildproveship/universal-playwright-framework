// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Checks exact Gherkin version matching independently of implementation hashes.
import { expect, it } from "vitest";
import { matchesRuntimeVersion } from "../../src/execution/reviewed-scenarios";

it("rejects Gherkin patch drift within the reviewed major", () => {
  const name = "@cucumber/gherkin";
  const manifest = { dependencies: { [name]: "43.1.0" } };
  expect(matchesRuntimeVersion(name, "43.1.0", manifest)).toBe(true);
  expect(matchesRuntimeVersion(name, "43.1.1", manifest)).toBe(false);
  expect(
    matchesRuntimeVersion(name, "43.1.1", { dependencies: { [name]: "^43" } }),
  ).toBe(false);
});
