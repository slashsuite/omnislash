







import { getStore } from "../db/store.ts";
import { flushSentry, reportError, SENTRY_DAEMONS, startSentry, type SentryDaemon } from "./report.ts";

const daemon = process.argv[2] as SentryDaemon | undefined;
if (daemon !== "web" && daemon !== "bridge") {
  console.error(`usage: bun ${process.argv[1]} <${Object.keys(SENTRY_DAEMONS).join("|")}>`);
  process.exit(2);
}

const started = await startSentry(daemon, () => getStore({ migrate: false }));
if (!started) {
  console.error(`sentry is OFF for ${daemon}: ${SENTRY_DAEMONS[daemon].secret} is not readable here, so nothing was sent`);
  process.exit(1);
}
reportError(new Error(`ob 1657 sentry self-test (${daemon}): deliberate error, safe to ignore`), { selftest: "1" });
await flushSentry(5000);
console.log(`sent one deliberate error to ${started.project}: release ${started.release}, environment ${started.environment}`);
process.exit(0);
