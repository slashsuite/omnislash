// The time cap inside a TaskSlash job that `ob lease run cpu:<x>` submits. It replaces GNU
// `timeout -k 10 <cap>`, which macOS does not have.
//
//   bun --no-env-file --config=cap-run-bunfig.toml cap-run.ts <cap seconds> -- <command...>
//
// It behaves as `timeout -k 10 <cap>` (without --foreground) does:
// - The command runs with inherited stdio in the runner's own process group. The TaskSlash client signals
//   that group, so the browsers a test runner starts must stay in it.
// - At the cap (counted from the runner's start, that is from admission) it sends SIGTERM to the command
//   and to its whole process group, then SIGCONT, so a stopped job acts on the SIGTERM. The runner
//   ignores every SIGTERM after that, as it cannot tell its own group signal from an outside one.
// - When the command has not ended a grace after the cap (10 s, or OB_LEASE_RUN_GRACE_MS), it sends
//   SIGKILL to the command and to the group, so the runner dies with it (exit 137).
// - SIGINT, SIGTERM and SIGHUP are forwarded to the command, and the runner waits for it. One that comes
//   before the command exists is held and sent as soon as it does.
// - Exit: 124 when the cap fired; else 128 + N when signal N ended the command; else the command's code.
//   127 when the command is not found, 126 when it cannot be run.
// Standalone on purpose: no imports from the rest of ob, so it starts fast and needs no API.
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
    // already exited
  }
}

// A process can always signal its own group, so an error here is a real fault and is not hidden.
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
