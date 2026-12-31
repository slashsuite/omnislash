import { closeSync, constants, fstatSync, fsyncSync, openSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const api = "https://api.github.com";
const repository = "slashsuite/omnislash";
const repo = `${api}/repos/${repository}`;
const permissions = { metadata: "read", statuses: "write" } as const;
const states = new Map([
  ["verified", "success"], ["deploy-failed", "failure"], ["smoke-failed", "failure"],
  ["recovery-verified", "failure"], ["recovery-failed", "failure"],
  ["stale-pin", "error"], ["unresolved", "error"],
]);

type Pins = Readonly<{
  appId: number; installationId: number; ownerId: number; repositoryId: number; botId: number;
  directory: string;
}>;
type Request = {
  method: "GET" | "POST"; url: string; bearer: string; redirect: "error"; body?: unknown;
};
type Operator = Readonly<{
  pins: Pins;
  current(): unknown;
  inventory(): unknown;
  sign(appId: number, issuedAt: number, expiresAt: number): string;
  now(): number;
  request(request: Request): {
    status: number; url: string; redirected: boolean; body: unknown; more: boolean;
  };
}>;

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Rejected publication");
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function fields(value: unknown, keys?: string) {
  check(typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype);
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    check(typeof key === "string" && descriptor?.enumerable && "value" in descriptor);
    result[key] = descriptor.value;
  }
  if (keys) {
    const expected = keys.split(" ");
    check(Object.keys(result).length === expected.length && expected.every(key => Object.hasOwn(result, key)));
  }
  return result;
}

function grant(value: unknown) {
  const p = fields(value, "metadata statuses");
  check(p.metadata === permissions.metadata && p.statuses === permissions.statuses);
}

function selected(value: unknown, pins: Pins) {
  check(Array.isArray(value) && value.length === 1);
  const r = fields(value[0]);
  const owner = fields(r.owner);
  check(r.id === pins.repositoryId && r.full_name === repository &&
    owner.id === pins.ownerId && owner.login === "slashsuite");
}

// The directory is pre-provisioned on private, durable Linux storage. Pin its
// inode across exclusive creation and sync. Even an empty intent is permanent.
function reserve(directory: string, key: string, decision: string) {
  check(isAbsolute(directory));
  const dir = openSync(directory, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(dir);
    check(info.uid === process.geteuid?.() && (info.mode & 0o777) === 0o700);
    const fd = openSync(`/proc/self/fd/${dir}/${key}`, "wx", 0o600);
    try {
      writeFileSync(fd, decision);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}

export function publish(operator: Operator, reconcile: () => unknown): "confirmed" | "withheld" | "uncertain" {
  let uncertain = false;
  try {
    const { pins: config, current, inventory, sign, now, request } = operator;
    const pins = { ...config };
    const { appId, installationId, ownerId, repositoryId, botId, directory } = pins;
    check([appId, installationId, ownerId, repositoryId, botId].every(positive));
    const { sha, runId, attempt, decision } = fields(reconcile(), "attempt decision runId sha");
    check(typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha) && positive(runId) && positive(attempt));
    check(typeof decision === "string" && states.has(decision));
    function verifyCurrent() {
      const push = fields(current());
      check(push.repository === repository && push.repositoryId === repositoryId &&
        push.ref === "refs/heads/main" && push.event === "push" && push.workflowId === 422445647 &&
        push.sha === sha && push.runId === runId && push.attempt === attempt);
    }
    verifyCurrent();
    const installation = fields(inventory());
    const account = fields(installation.account);
    check(installation.app_id === appId && installation.id === installationId &&
      account.id === ownerId && account.login === "slashsuite" && installation.suspended_at === null &&
      installation.repository_selection === "selected" && installation.total_count === 1);
    grant(installation.permissions);
    selected(installation.repositories, pins);

    function send(url: string, bearer: string, body?: unknown) {
      check(typeof bearer === "string" && /^\S+$/.test(bearer));
      const response = request({ url, bearer, method: body ? "POST" : "GET", redirect: "error", body });
      check(response.url === url && response.redirected === false && response.status === (body ? 201 : 200));
      return response;
    }
    const start = now();
    check(positive(start));
    const seconds = Math.floor(start / 1000);
    const jwt = sign(appId, seconds - 60, seconds + 480);
    const token = fields(send(`${api}/app/installations/${installationId}/access_tokens`, jwt,
      { repository_ids: [repositoryId], permissions: { ...permissions } }).body);
    check(token.repository_selection === "selected" && typeof token.token === "string");
    grant(token.permissions);
    selected(token.repositories, pins);
    const bearer = token.token;
    check(typeof token.expires_at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(token.expires_at));
    const expires = Date.parse(token.expires_at);
    check(new Date(expires).toISOString() === token.expires_at.replace("Z", ".000Z"));
    const received = now();
    check(positive(received) && received >= start && expires <= received + 3_600_000);
    function fresh() {
      const time = now();
      check(time >= received && time < expires);
    }
    fresh();
    const access = send(`${api}/installation/repositories?per_page=100`, bearer);
    const scope = fields(access.body);
    check(access.more === false && scope.total_count === 1);
    selected(scope.repositories, pins);

    const url = `${repo}/statuses/${sha}`;
    const context = `omnislash/deploy/${runId}/${attempt}`;
    const payload = { context, state: states.get(decision), description: decision };
    function validate(row: Record<string, unknown>) {
      const creator = fields(row.creator);
      check(positive(row.id) && row.url === url && row.context === context &&
        creator.type === "Bot" && creator.id === botId && row.state === payload.state &&
        row.description === decision && row.target_url == null);
      return row.id;
    }
    function lookup() {
      const seen = new Set<number>();
      for (let page = 1; page <= 10; page++) {
        fresh();
        const response = send(`${repo}/commits/${sha}/statuses?per_page=100&page=${page}`, bearer);
        const rows = response.body;
        check(Array.isArray(rows) && rows.length <= 100);
        const statuses = [];
        for (const value of rows) {
          const row = fields(value);
          check(positive(row.id) && !seen.has(row.id) && typeof row.context === "string" && row.context);
          seen.add(row.id);
          statuses.push(row);
        }
        if (rows.length < 100) check(response.more === false);
        const match = statuses.find(row => row.context === context);
        if (match) return validate(match);
        if (rows.length < 100) return null;
      }
      throw new Error("Incomplete lookup");
    }

    if (lookup() !== null) return "confirmed";
    uncertain = true;
    reserve(directory, `${sha}-${runId}-${attempt}`, decision);
    verifyCurrent();
    fresh();
    const id = validate(fields(send(url, bearer, payload).body));
    return lookup() === id ? "confirmed" : "uncertain";
  } catch {
    // Transport, signer and storage exceptions may contain private material.
    return uncertain ? "uncertain" : "withheld";
  }
}
