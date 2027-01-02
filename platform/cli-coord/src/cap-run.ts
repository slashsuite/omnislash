

















import { constants } from "node:os";

const CAP_EXIT = 124;
const FORWARDED: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

function graceMs(): number {
  const raw = process.env.OB_LEASE_RUN_GRACE_MS?.trim();
  return raw && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : 10_000;
}

const [capArg, sep, ...command] = process.argv.slice(2);
if (!capArg || !/^[1-9][0-9]*$/.test(capArg) || sep !== "--" || command.length === 0) {
  console.error("usage: cap-run.ts <cap seconds> -- <command...>");
  process.exit(2);
}

let child: ReturnType<typeof Bun.spawn> | null = null;
let capFired = false;
const held: NodeJS.Signals[] = [];

function send(sig: NodeJS.Signals): void {
  try {
    child?.kill(sig);
  } catch {

  }
}


function sendGroup(sig: NodeJS.Signals): void {
  process.kill(0, sig);
}

for (const sig of FORWARDED) {
  process.on(sig, () => {
    if (capFired && sig === "SIGTERM") return;
    if (child) send(sig);
    else held.push(sig);
  });
}

try {
  child = Bun.spawn(command, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
} catch (err) {
  const code = (err as NodeJS.ErrnoException).code;
  console.error(`ob lease run: cannot run '${command[0]}': ${(err as Error).message}`);
  process.exit(code === "EACCES" || code === "EISDIR" || code === "ENOEXEC" ? 126 : 127);
}
for (const sig of held.splice(0)) send(sig);

let killTimer: ReturnType<typeof setTimeout> | null = null;
const capTimer = setTimeout(() => {
  capFired = true;
  send("SIGTERM");
  sendGroup("SIGTERM");
  sendGroup("SIGCONT");
  killTimer = setTimeout(() => {
    send("SIGKILL");
    sendGroup("SIGKILL");
  }, graceMs());
}, Number(capArg) * 1000);

const code = await child.exited;
clearTimeout(capTimer);
if (killTimer) clearTimeout(killTimer);
if (capFired) process.exit(CAP_EXIT);
const sig = child.signalCode;
process.exit(
  sig ? 128 + (typeof sig === "number" ? sig : ((constants.signals as Record<string, number>)[sig] ?? 1)) : (code ?? 1),
);
