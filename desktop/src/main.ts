import { runAgent } from "./agent";
import { runDesktop } from "./desktop";

const agent = process.argv.includes("--studio-agent");
(agent ? runAgent() : runDesktop()).catch((err) => {
  console.error(err);
  // A supervisor restarts the agent; a person can reopen the app.
  process.exit(1);
});
