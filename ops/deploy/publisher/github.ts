import { dlopen } from "bun:ffi";
import { closeSync, constants, writeSync } from "node:fs";
import type { publish } from "./publisher.ts";

type Operator = Parameters<typeof publish>[0];
type Pins = Pick<Operator["pins"], "installationId" | "repositoryId" | "ownerId">;
const api = "https://api.github.com";
const repository = "slashsuite/omnislash";
const repo = "/repos/" + repository;
const workflowId = 422445647;
const limit = 2 * 1024 * 1024;
const timeout = 10_000;
const { pipe2 } = dlopen("libc.so.6", { pipe2: { args: ["ptr", "i32"], returns: "i32" } }).symbols;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("GitHub request rejected");
}

function positive(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0;
}

// Bun uses a memfd for buffer stdin. Pre-fill a private Linux pipe within PIPE_BUF.
function exchange(path: string, repositoryId: number, bearer?: string, body?: unknown) {
  const start = performance.now();
  const input = Buffer.from(JSON.stringify({ path, repositoryId, bearer, body }));
  const fds = new Int32Array(2);
  check(input.length <= 4096 && pipe2(fds, 0o2000000 | constants.O_NONBLOCK) === 0);
  try {
    try {
      check(writeSync(fds[1]!, input) === input.length);
    } finally {
      closeSync(fds[1]!);
    }
    const remaining = Math.floor(timeout - (performance.now() - start));
    check(remaining > 0);
    const result = Bun.spawnSync([
      "/usr/bin/python3", "-I", "-B", "/usr/local/lib/omnislash-deploy/publisher/github_http.py",
    ], {
      cwd: "/", env: {}, stdin: fds[0]!, stdout: "pipe", stderr: "pipe",
      timeout: remaining, killSignal: "SIGKILL", maxBuffer: limit + 1,
    });
    const { stdout, stderr } = result;
    check(performance.now() - start < timeout && result.success === true && result.exitCode === 0 &&
      result.signalCode === undefined && result.exitedDueToTimeout === false && result.exitedDueToMaxBuffer === false &&
      Buffer.isBuffer(stderr) && stderr.length === 0 && Buffer.isBuffer(stdout) &&
      stdout.length > 4 && stdout.length <= limit && stdout.readUInt32BE() === stdout.length - 4);
    const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stdout.subarray(4));
    const response = JSON.parse(json);
    check(JSON.stringify(response) === json && Object.keys(response).join() === "status,more,body" &&
      response.status === (body ? 201 : 200) && typeof response.more === "boolean");
    return { ...response, redirected: false, url: api + path };
  } finally {
    closeSync(fds[0]!);
  }
}

function exact(value: unknown, keys: string) {
  check(typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype);
  const names = keys.split(" ");
  check(Reflect.ownKeys(value).length === names.length);
  const fields: Record<string, unknown> = Object.create(null);
  for (const key of names) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    check(d?.enumerable && "value" in d);
    fields[key] = d.value;
  }
  return fields;
}

export function github({ installationId, repositoryId, ownerId }: Pins): Pick<Operator, "current" | "request"> {
  check([installationId, repositoryId, ownerId].every(positive));
  function tip() {
    const { body } = exchange(repo + "/git/ref/heads/main", repositoryId);
    check(body.ref === "refs/heads/main" && body.object.type === "commit" &&
      typeof body.object.sha === "string" && /^[a-f0-9]{40}$/.test(body.object.sha));
    return body.object.sha;
  }

  return {
    current() {
      try {
        const sha = tip();
        const path = repo + "/actions/workflows/" + workflowId +
          "/runs?branch=main&event=push&head_sha=" + sha + "&per_page=100";
        const { body, more } = exchange(path, repositoryId);
        const runs = body.workflow_runs;
        check(!more && Array.isArray(runs) && runs.length > 0 && runs.length <= 100 && runs.length === body.total_count);
        const ids = new Set<number>();
        const numbers = new Set<number>();
        let latest = runs[0];
        for (const run of runs) {
          check(positive(run.id) && positive(run.run_number) && positive(run.run_attempt) &&
            !ids.has(run.id) && !numbers.has(run.run_number) && run.head_sha === sha &&
            run.head_branch === "main" && run.event === "push" && run.workflow_id === workflowId &&
            run.path === ".github/workflows/ci.yml");
          for (const r of [run.repository, run.head_repository]) {
            check(r.full_name === repository && r.id === repositoryId && r.owner.id === ownerId);
          }
          ids.add(run.id);
          numbers.add(run.run_number);
          if (run.run_number > latest.run_number) latest = run;
        }
        check(tip() === sha);
        return { repository, repositoryId, ref: "refs/heads/main", event: "push", workflowId,
          sha, runId: latest.id, attempt: latest.run_attempt };
      } catch {
        throw new Error("GitHub evidence unavailable");
      }
    },
    request(input) {
      try {
        const keys = "url method bearer redirect";
        const { url, method, bearer, redirect, body } = exact(input, Object.hasOwn(input, "body") ? keys + " body" : keys);
        check(redirect === "error" && typeof bearer === "string" && /^[A-Za-z0-9._~-]+=*$/.test(bearer) &&
          typeof url === "string" && url.startsWith(api));
        const path = url.slice(api.length);
        if (method === "GET") {
          check(body === undefined && (path === "/installation/repositories?per_page=100" ||
            /^\/repos\/slashsuite\/omnislash\/commits\/[a-f0-9]{40}\/statuses\?per_page=100&page=([1-9]|10)$/.test(path)));
          return exchange(path, repositoryId, bearer);
        }
        check(method === "POST");
        if (path === "/app/installations/" + installationId + "/access_tokens") {
          const token = exact(body, "repository_ids permissions");
          const ids = token.repository_ids;
          const grant = exact(token.permissions, "metadata statuses");
          check(Array.isArray(ids) && ids.length === 1 && ids[0] === repositoryId &&
            grant.metadata === "read" && grant.statuses === "write");
          return exchange(path, repositoryId, bearer, { repository_ids: [repositoryId], permissions: grant });
        }
        check(/^\/repos\/slashsuite\/omnislash\/statuses\/[a-f0-9]{40}$/.test(path));
        const status = exact(body, "context state description");
        const match = typeof status.context === "string" && /^omnislash\/deploy\/([1-9]\d*)\/([1-9]\d*)$/.exec(status.context);
        check(match && positive(Number(match[1])) && positive(Number(match[2])) && typeof status.description === "string");
        const state = status.description === "verified" ? "success" :
          /^(deploy-failed|smoke-failed|recovery-verified|recovery-failed)$/.test(status.description) ? "failure" :
          /^(stale-pin|unresolved)$/.test(status.description) ? "error" : null;
        check(state && status.state === state);
        return exchange(path, repositoryId, bearer, status);
      } catch {
        throw new Error("GitHub request rejected");
      }
    },
  };
}
