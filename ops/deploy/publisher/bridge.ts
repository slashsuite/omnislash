const limits = Object.freeze({ maxBuffer: 1024, timeout: 10_000 });
const decisions = new Set([
  "verified", "deploy-failed", "smoke-failed", "recovery-verified", "recovery-failed", "stale-pin", "unresolved",
]);

// The trusted runner enforces both bounds during capture and attests EOF on both pipes.
export type IsolatedRunner = (bounds: typeof limits) => {
  exitCode: number | null;
  signal: string | number | null;
  eof: boolean;
  timedOut: boolean;
  overflow: boolean;
  stdout: Uint8Array;
  stderr: Uint8Array;
};

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function reconciliation(run: IsolatedRunner) {
  return () => {
    try {
      const start = performance.now();
      const { exitCode, signal, eof, timedOut, overflow, stdout, stderr } = run(limits);
      if (performance.now() - start >= limits.timeout || exitCode !== 0 || signal !== null ||
          eof !== true || timedOut !== false || overflow !== false ||
          !(stderr instanceof Uint8Array) || stderr.byteLength !== 0 ||
          !(stdout instanceof Uint8Array) || !stdout.byteLength || stdout.byteLength > limits.maxBuffer) return null;

      const bytes = Buffer.from(stdout);
      const { attempt, decision, runId, sha } = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
      if (!positive(attempt) || !positive(runId) || typeof decision !== "string" || !decisions.has(decision) ||
          typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha)) return null;

      // Rebuild in Python's sorted order. Even duplicate keys must change the bytes.
      const result = { attempt, decision, runId, sha };
      return bytes.equals(Buffer.from(JSON.stringify(result) + "\n")) ? result : null;
    } catch {
      return null;
    }
  };
}
