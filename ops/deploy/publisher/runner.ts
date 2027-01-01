import type { IsolatedRunner } from "./bridge.ts";

export function decisionRunner(sha: string): IsolatedRunner {
  if (typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha)) throw new TypeError("Invalid revision");
  return ({ timeout, maxBuffer }) => {
    const child = Bun.spawnSync([
      "/usr/bin/python3", "-I", "-B", "/usr/local/lib/omnislash-deploy/publisher/client.py",
    ], {
      cwd: "/", env: {}, stdin: Buffer.from(sha + "\n"), stdout: "pipe", stderr: "pipe",
      timeout: timeout - 500, maxBuffer, killSignal: "SIGKILL",
    });
    const timedOut = child.exitedDueToTimeout !== false;
    const overflow = child.exitedDueToMaxBuffer !== false;
    return {
      exitCode: child.exitCode, signal: child.signalCode ?? null, timedOut, overflow,
      eof: child.success && !timedOut && !overflow, stdout: child.stdout, stderr: child.stderr,
    };
  };
}
