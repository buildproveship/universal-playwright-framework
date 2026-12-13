// Test classification: integration
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Owned worker evidence and cleanup guards; no customer case approval.
export const names = [
  "the synthetic reviewed page is open",
  "I open owned local account registration",
  "the owned local account registration page is visible",
  "I return from owned local account registration to sign in",
  "the owned local sign in page is visible",
];
/** The child cucumber environment for the synthetic navigation scenario, writing cleanup to `cleanupPath`. */
export function executionEnvironment(cleanupPath: string) {
  return {
    ...process.env,
    WEB_EXECUTION_PAYLOAD: JSON.stringify({
      scenario: {
        id: "local-demo-navigation",
        values: { displayName: "Synthetic" },
      },
      environment: {
        initialTargetUrl: "http://127.0.0.1:3001/",
        approvedOrigin: "http://127.0.0.1:3001",
      },
      redirectTargetUrl: "http://127.0.0.1:3002/",
    }),
    WEB_EXECUTION_BROWSER_ENDPOINT: "ws://127.0.0.1:3003",
    WEB_EXECUTION_CLEANUP_PATH: cleanupPath,
  };
}
