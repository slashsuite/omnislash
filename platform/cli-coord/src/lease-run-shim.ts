













import { readFileSync, rmSync } from "node:fs";
import { constants } from "node:os";

const OB_GONE_POLL_MS = 2_000;
const FORWARDED: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

const [envFile, obPidArg, sep, ...command] = process.argv.slice(2);
if (!envFile || !obPidArg || sep !== "--" || command.length === 0) {
  console.error("usage: lease-run-shim.ts <env file> <ob pid> -- <command...>");
  process.exit(2);
}

let env: Record<string, string>;
try {
  env = JSON.parse(readFileSync(envFile, "utf8")) as Record<string, string>;
} finally {
  rmSync(envFile, { force: true });
}

let child: ReturnType<typeof Bun.spawn>;
try {
  child = Bun.spawn(command, { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
} catch (err) {
  console.error(`ob lease run: cannot run '${command[0]}': ${(err as Error).message}`);
  process.exit(127);
}

for (const sig of FORWARDED) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch {

    }
  });
}

const obPid = Number(obPidArg);
const watch = setInterval(() => {
  try {
    process.kill(obPid, 0);
  } catch {

    clearInterval(watch);
    try {
      child.kill("SIGTERM");
    } catch {

    }
  }
}, OB_GONE_POLL_MS);

const code = await child.exited;
clearInterval(watch);
const sig = child.signalCode;
process.exit(
  code ??
    128 + (typeof sig === "number" ? sig : ((constants.signals as Record<string, number>)[sig ?? ""] ?? 1)),
);
