// Import this first in a standalone process (worker, scripts) so the app's keys are there before the Shopify
// client starts. `shopify app dev` provides them to the web app; a worker started in its own terminal doesn't get
// them, so read the project's .env file if there is one. Variables already set in the shell win.
try {
  process.loadEnvFile(".env");
} catch {
  /* no .env file: the variables come from the shell */
}
