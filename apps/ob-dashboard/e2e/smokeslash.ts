import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { createAdapterRunner, executeVerify, type RegisteredCheck, type VerifyCheckResult } from "@slashsuite/smokeslash/verify";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const required: RegisteredCheck[] = ["desktop", "phone"].flatMap(device =>
  ["focus", "queue", "wrong-viewer"].map(name => ({ id: `${device}-${name}`, required: true })),
);

// Playwright loads this reporter in Node. Keep errors, page text and stdio out of the evidence.
export default class Observations implements Reporter {
  constructor(private options: { root: string }) {}

  onTestEnd(test: TestCase, result: TestResult) {
    const id = `${test.parent.project()?.name}-${test.title}`;
    if (required.some(check => check.id === id)) {
      const assertion = result.status === "failed" && result.steps.some(step => step.category === "expect" && step.error);
      const outcome = result.status === "passed" ? "passed" : assertion ? "failed" : "check_execution_error";
      writeFileSync(join(this.options.root, id), outcome, { flag: "wx" });
    }
  }
}

export async function verify(root: string) {
  const observed = required.filter(check => existsSync(join(root, check.id)));
  const runner = createAdapterRunner(observed.map(check => ({
    check,
    run(): VerifyCheckResult {
      const { id } = check;
      const status = readFileSync(join(root, id), "utf8");
      if (status === "passed") return { id, status, checkedCount: 1 };
      if (status !== "failed") return { id, status: "failed", reasonCode: "check_execution_error" };
      return {
        id, status: "failed", checkedCount: 1, violationCount: 1,
        reasonCode: id.endsWith("wrong-viewer") ? "isolation_violation" : "baseline_mismatch",
      };
    },
  })));
  return executeVerify({ registeredChecks: required, run: runner.run });
}

export function allowed(url: string, port: number) {
  const base = `http://127.0.0.1:${port}`;
  const target = new URL(url);
  return (target.protocol === "http:" || target.protocol === "ws:") && !target.username && !target.password &&
    (target.origin === base || target.origin === base.replace("http:", "ws:"));
}

async function portPair(sink: Server) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const first = createServer();
    try {
      await once(first.listen(0, "127.0.0.1"), "listening");
      const address = first.address();
      if (!address || typeof address === "string" || address.port === 65535) continue;
      await once(sink.listen(address.port + 1, "127.0.0.1"), "listening");
      return address.port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    } finally {
      first.close();
    }
  }
  throw new Error("ports_unavailable");
}

export async function isolated<T>(run: (env: Record<string, string>) => Promise<T>) {
  // Keep the neighboring port as a dead end for Chromium redirects and background traffic.
  const sink = createServer(socket => socket.destroy());
  const root = mkdtempSync(join(tmpdir(), "dashboard-smokeslash-"));
  try {
    return await run({
      PATH: process.env.PATH!,
      HOME: root, TMPDIR: root, OB_SMOKESLASH_ROOT: root,
      OB_DASHBOARD_E2E_PORT: String(await portPair(sink)),
      PLAYWRIGHT_BROWSERS_PATH: join(homedir(), ".cache", "ms-playwright"),
    });
  } finally {
    sink.close();
    rmSync(root, { recursive: true, force: true });
  }
}

async function main(args: string[]) {
  if (args.length && (args.length !== 1 || args[0] !== "--without-focus")) throw new Error("invalid_arguments");
  const result = await isolated(async env => {
    // serve-store resolves ../dist relative to itself. Build in a private tree so that
    // Vite cannot replace another suite’s assets or load a developer’s dotenv files.
    const app = join(env.TMPDIR!, "apps/ob-dashboard");
    mkdirSync(app, { recursive: true });
    for (const path of ["src", "public", "e2e", "package.json", "vite.config.ts", "tsconfig.json",
      "tsr.config.json", "provided-store.ts", "serve-handler.ts", "cli-sign-in.ts"]) {
      cpSync(path, join(app, path), { recursive: true });
    }
    for (const path of ["node_modules", "../cli", "../../platform", "../../tsconfig.base.json"]) {
      symlinkSync(resolve(path), join(app, path));
    }
    writeFileSync(join(app, "public/smokeslash.txt"), randomUUID(), { flag: "wx" });
    if (args.length) env.OB_SMOKESLASH_EMPTY = "1";
    const child = spawn("node", [fileURLToPath(import.meta.resolve("@playwright/test/cli")),
      "test", "--config", "e2e/smokeslash.config.ts"], { cwd: app, env, stdio: "ignore" });
    const stop = () => child.kill("SIGINT");
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      const [code] = await once(child, "close");
      const result = await verify(env.TMPDIR!);
      if (code !== 0 && result.exitCode === 0) throw new Error("playwright_failed");
      return result;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  });
  console.log(result.output);
  return result.exitCode;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2)).catch(() => {
    console.error("check_execution_error (exit 1)");
    return 1;
  });
}
