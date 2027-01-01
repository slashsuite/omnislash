import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { github } from "../../../ops/deploy/publisher/github.ts";
import { publish } from "../../../ops/deploy/publisher/publisher.ts";

const pins = { installationId: 13, repositoryId: 12, ownerId: 11 };
const api = "https://api.github.com";
const repo = "/repos/slashsuite/omnislash";
const sha = "a".repeat(40);
const status = repo + "/statuses/" + sha;
const listing = repo + "/commits/" + sha + "/statuses?per_page=100&page=";
const get = { method: "GET", url: api + listing + "1", bearer: "temporary", redirect: "error" } as const;
const owner = { login: "slashsuite", id: 11 };
const repository = { full_name: "slashsuite/omnislash", id: 12, owner };
const run = { repository, head_repository: repository, head_sha: sha, head_branch: "main", event: "push",
  workflow_id: 422445647, path: ".github/workflows/ci.yml", id: 42, run_attempt: 2, run_number: 10, conclusion: "failure" };
const older = { ...run, id: 54, run_number: 9, conclusion: "success" };
const tip = { ref: "refs/heads/main", object: { type: "commit", sha } };
const runs = { total_count: 2, workflow_runs: [older, run] };
const current = [tip, runs, tip];
const permissions = { metadata: "read", statuses: "write" };
const access = { total_count: 1, repositories: [repository] };
const selection = { permissions, repository_selection: "selected", repositories: [repository] };
const token = { ...selection, token: "temporary", expires_at: "2026-01-01T01:00:00Z" };
const payload = { state: "success", description: "verified", context: "omnislash/deploy/42/2" };
const row = { ...payload, id: 16, creator: { type: "Bot", id: 15 }, url: api + status };
const before = [...current, token, access, []];
const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const source = (name: string) => readFileSync(join(import.meta.dir, "../../../ops/deploy/publisher", name), "utf8");

// Replace only the socket connection in a disposable helper. Exercise http.client's
// real request serialization, header parsing and bounded body reads.
const fake = `
import io, os, stat
from pathlib import Path
root = Path(__file__).parent
assert os.getcwd() == "/" and sys.flags.isolated and sys.dont_write_bytecode
assert stat.S_ISFIFO(os.fstat(0).st_mode) and len(sys.argv) == 1
assert not set(os.environ).difference({"LC_CTYPE"})
class Socket:
    def sendall(self, data):
        with (root / "calls").open("ab") as f:
            f.write(data)
    def makefile(self, *args):
        index = len(list(root.glob("used*")))
        path = root / str(index)
        path.rename(root / ("used" + str(index)))
        return io.BytesIO((root / ("used" + str(index))).read_bytes())
    def close(self):
        pass
def connect(self):
    assert self.host == "api.github.com" and self.port == 443 and self.timeout == 10
    assert self._context.check_hostname and self._context.verify_mode == ssl.CERT_REQUIRED
    self.sock = Socket()
http.client.HTTPSConnection.connect = connect
`;

function wire(raw: string, headers = "", code = 200, length = Buffer.byteLength(raw)) {
  return Buffer.from("HTTP/1.1 " + code + " Result\r\n" + headers + "Content-Length: " + length + "\r\n\r\n" + raw);
}

async function setup(responses: unknown[], mutate = (s: string) => s, helper = source("github_http.py")) {
  const directory = mkdtempSync(join(tmpdir(), "github-"));
  roots.push(directory);
  const path = (name: string) => join(directory, name);
  writeFileSync(path("calls"), "");
  responses.forEach((value, i) => writeFileSync(path(String(i)), Buffer.isBuffer(value) ? value :
    wire(JSON.stringify(value), "", value === token || value === row ? 201 : 200)));
  const script = helper.replace('if __name__ == "__main__":', fake + '\nif __name__ == "__main__":');
  writeFileSync(path("http.py"), script);
  const adapter = source("github.ts").replace("/usr/local/lib/omnislash-deploy/publisher/github_http.py", path("http.py"));
  expect(adapter).toContain(path("http.py"));
  writeFileSync(path("adapter.ts"), mutate(adapter));
  const transport = ((await import(path("adapter.ts"))).github as typeof github)(pins);
  let signed = 0;
  const execute = () => publish({
    ...transport, pins: { ...pins, directory, appId: 14, botId: 15 },
    inventory: () => ({ ...selection, ...access, account: owner, app_id: 14, id: 13, suspended_at: null }),
    now: () => Date.UTC(2026, 0, 1), sign() { signed++; return "signed"; },
  }, () => ({ sha, runId: 42, attempt: 2, decision: "verified" }));
  return { ...transport, execute, signed: () => signed, calls: () => readFileSync(path("calls"), "utf8") };
}

test("verified public tip sandwich selects newest push despite conclusion, then posts and reads back", async () => {
  const h = await setup([...before, ...current, row, [row]]);
  expect(h.execute()).toBe("confirmed");
  const calls = h.calls();
  const ref = "GET " + repo + "/git/ref/heads/main";
  const reads = [ref, "GET " + repo + "/actions/workflows/422445647/runs?branch=main&event=push&head_sha=" + sha + "&per_page=100", ref];
  expect(Array.from(calls.matchAll(/(GET|POST) ([^ ]+) HTTP/g), m => m[1] + " " + m[2])).toEqual([
    ...reads, "POST /app/installations/13/access_tokens", "GET /installation/repositories?per_page=100",
    "GET " + listing + "1", ...reads, "POST " + status, "GET " + listing + "1",
  ]);
  expect(Array.from(calls.matchAll(/Authorization: Bearer \w+/g), m => m[0])).toEqual(["signed", ...Array(4).fill("temporary")].map(t => "Authorization: Bearer " + t));
  expect(calls.match(/User-Agent: omnislash-deploy/g)).toHaveLength(11);
  expect(calls.match(/Accept: application\/vnd.github\+json/g)).toHaveLength(11);
  expect(calls.match(/X-GitHub-Api-Version: 2022-11-28/g)).toHaveLength(11);
  expect(calls).toContain(JSON.stringify({ repository_ids: [12], permissions }));
  expect(calls).toContain(JSON.stringify({ context: payload.context, state: payload.state, description: payload.description }));
});

test("incomplete, stale, ambiguous or foreign evidence never reaches signing", async () => {
  const other = { ...repository, owner: { ...owner, id: 99 } };
  for (const responses of [
    [wire("PRIVATE", "", 429)], [{ ...tip, ref: "refs/heads/other" }], [{ ...tip, object: { type: "tag", sha } }],
    [tip, runs, { ...tip, object: { type: "commit", sha: "b".repeat(40) } }],
    [tip, { ...runs, total_count: 3 }, tip], [tip, { total_count: 0, workflow_runs: [] }],
    ...[{ run_attempt: 3 }, { id: older.id }, { run_number: older.run_number }, { workflow_id: 1 },
      { run_number: 1e18 }, { head_repository: other }, { repository: { ...repository, id: 14 } },
      { head_sha: sha.toUpperCase() }, { path: "elsewhere" }].map(change =>
      [tip, { ...runs, workflow_runs: [older, { ...run, ...change }] }, tip]),
  ]) {
    const h = await setup(responses);
    expect(h.execute()).toBe("withheld");
    expect(h.signed()).toBe(0);
    expect(h.calls()).not.toContain("Authorization");
  }
});

test("changed second attempt stops the write, wrong Bot cannot confirm, lost POST is never replayed", async () => {
  const changed = await setup([...before, tip, { ...runs, workflow_runs: [older, { ...run, run_attempt: 3 }] }, tip]);
  expect(changed.execute()).toBe("uncertain");
  expect(changed.calls()).not.toContain("POST " + status);
  const wrong = await setup([...before, ...current, row, [{ ...row, creator: { type: "Bot", id: 17 } }]]);
  expect(wrong.execute()).toBe("uncertain");
  const lost = await setup([...before, ...current, wire("{}", "", 201, 10), ...before]);
  expect(lost.execute()).toBe("uncertain");
  expect(lost.execute()).toBe("uncertain");
  expect(lost.calls().split("POST " + status)).toHaveLength(2);
  expect(lost.signed()).toBe(2);
});

test("reject substitutions before I/O", async () => {
  const h = await setup([]);
  const post = { method: "POST" as const, body: payload, url: api + status };
  for (const change of [
    { bearer: "PRIVATE\r\nX: value" }, { redirect: "follow" }, { url: get.url + "&page=2" },
    { url: api + listing + "11" }, { url: get.url.replace(api, api + ".example") },
    { url: api + status }, { body: {} }, { ...post, url: api + status.toUpperCase() },
    { ...post, body: { ...payload, target_url: "extra" } }, { ...post, url: get.url },
    ...[13, 14].map(id => ({ ...post, url: api + "/app/installations/" + id + "/access_tokens",
      body: { repository_ids: [12], permissions: id === 13 ? { ...permissions, actions: "read" } : permissions } })),
  ]) expect(() => h.request({ ...get, ...change } as Parameters<typeof h.request>[0])).toThrow("GitHub request rejected");
  expect(h.calls()).toBe("");
});

test("pagination is evidence only, never a destination", async () => {
  const next = "<" + api + listing + '2>; rel="next"';
  const link = (value: string) => wire("[]", "Link: " + value + "\r\n");
  const h = await setup([link(next), link("<" + api + listing + '1>; rel="prev"')]);
  expect(h.request(get)).toEqual({ status: 200, url: get.url, redirected: false, more: true, body: [] });
  expect(h.calls()).not.toContain(listing + "2");
  expect(h.request({ ...get, url: api + listing + "2" }).more).toBe(false);
  for (const bad of [next + ", " + next, next.replace("page=2", "page=3"), next.replace(api, "https://example.org"),
    next + "\r\nLink: " + next, "garbage", next.replace("next", "last")]) {
    const broken = await setup([link(bad)]);
    expect(() => broken.request(get)).toThrow("GitHub request rejected");
  }
});

test("reject redirects, invalid JSON, incomplete and oversized data without diagnostics", async () => {
  for (const response of [wire("PRIVATE", "Location: https://example.org\r\n", 302),
    wire('{"key":1,"key":2}'), wire("[NaN]"), wire("[1e999]"), wire("[]", "", 200, 7),
    wire("[]", "Content-Length: 2\r\n"), wire("[]", "", 200, 2 ** 21 + 1),
    wire(JSON.stringify("x".repeat(2 ** 21 - 20)))]) {
    const h = await setup([response]);
    expect(() => h.request(get)).toThrow(/^GitHub request rejected$/);
    expect(h.calls().split("GET ")).toHaveLength(2);
  }
});

test("chunked JSON needs complete delimiters, final blank line and bounded chunks", async () => {
  const chunked = (body: string) => Buffer.from("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" + body);
  const valid = "1\r\n[\r\n1\r\n]\r\n0\r\n\r\n";
  const h = await setup([chunked(valid)]);
  expect(h.request(get).body).toEqual([]);
  for (const body of [valid.slice(0, -2), valid.replace("[\r\n", "[xx"), "200001\r\n"]) {
    const broken = await setup([chunked(body)]);
    expect(() => broken.request(get)).toThrow("GitHub request rejected");
  }
});

const faults = {
  truncated: 'sys.stdout.buffer.write((len(payload)+1).to_bytes(4, "big")+payload); return',
  trailing: 'sys.stdout.buffer.write(frame+b"x"); return',
  overflow: 'sys.stdout.buffer.write(frame+b"x"*(2**21)); return',
  noisy: 'sys.stderr.write("PRIVATE")',
  abnormal: 'sys.stdout.buffer.write(frame); sys.exit(3)',
  signal: 'sys.stdout.buffer.write(frame); sys.stdout.buffer.flush(); os.kill(os.getpid(), 9)',
  timeout: 'sys.stdout.buffer.write(frame); sys.stdout.buffer.flush(); import time; time.sleep(5); return',
  stdout: "delete result.stdout",
  stderr: "delete result.stderr",
  success: "delete result.success",
  deadline: "delete result.exitedDueToTimeout",
  bound: "delete result.exitedDueToMaxBuffer",
  exceeded: "result.exitedDueToMaxBuffer = true",
  expired: "result.exitedDueToTimeout = true",
};

for (const [name, fault] of Object.entries(faults)) {
  test("invalid capture prevents signing and cannot replay a status write: " + name, async () => {
    function inject(write: boolean) {
      const helper = source("github_http.py");
      const condition = write ? 'decode(raw)["path"] == "' + status + '"' : "True";
      const broken = fault.includes("result.") ? helper : helper.replace("    require(len(payload)",
        '    frame = len(payload).to_bytes(4, "big")+payload\n    if ' + condition + ':\n        ' + fault +
        "\n    require(len(payload)");
      return setup(write ? [...before, ...current, row, ...before] : current, s => {
        if (name === "timeout") return s.replace("10_000", "500");
        if (!fault.includes("result.")) return s;
        const guard = write ? 'if (path === "' + status + '") ' : "";
        return s.replace("const { stdout, stderr }", guard + fault + "; const { stdout, stderr }");
      }, broken);
    }
    const initial = await inject(false);
    expect(initial.execute()).toBe("withheld");
    expect(initial.calls().split("GET ")).toHaveLength(2);
    expect(initial.signed()).toBe(0);
    expect(initial.calls()).not.toContain("POST");
    const post = await inject(true);
    expect(post.execute()).toBe("uncertain");
    expect(post.calls().match(/ HTTP\/1.1/g)).toHaveLength(10);
    expect(post.execute()).toBe("uncertain");
    expect(post.calls().match(/ HTTP\/1.1/g)).toHaveLength(16);
    expect(post.calls().split("POST " + status)).toHaveLength(2);
  });
}
