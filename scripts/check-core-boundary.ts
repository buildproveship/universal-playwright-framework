import { auditCoreBoundary } from "../src/boundaries/core-boundary";
import { REPOSITORY_ROOT } from "../src/execution/reviewed-scenarios";

function main(): void {
  const report = auditCoreBoundary(REPOSITORY_ROOT);
  if (!report.ok) {
    for (const violation of report.violations) {
      process.stderr.write(
        `Core boundary violation in ${violation.file} (${violation.specifier}): ${violation.reason}\n`,
      );
    }
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `Core boundary check passed (${String(report.checkedFiles)} core files checked).\n`,
  );
}

main();
