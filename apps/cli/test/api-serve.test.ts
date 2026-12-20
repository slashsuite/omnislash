import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OB_API_PREFIX } from "../src/api/contract.ts";
import { createApiRouter } from "../src/api/serve.ts";
import { openStore } from "../src/db/store.ts";

let home: string;
const names = ["about", "privacy", "terms"];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "api-serve-"));
  for (const name of names) writeFileSync(join(home, name + ".html"), name + " ✓");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const request = (path: string, method = "GET") => new Request("https://localhost" + path, { method });
function check(res: Response, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("x-served-by")).toBe("omnislash-api");
}

test("only fixed public pages bypass the API", async () => {
  const route = createApiRouter(home, async () => { throw new Error("unexpected API call"); });
  for (const name of names) {
    unlinkSync(join(home, name + ".html"));
    const page = await route(request("/" + name + "//?x"));
    check(page, 200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await page.text()).toBe(name + " ✓");
    const head = await route(request("/" + name, "HEAD"));
    check(head, 200);
    expect(head.body).toBeNull();
    const refused = await route(request("/" + name + "/", "POST"));
    check(refused, 405);
    expect(refused.headers.get("allow")).toBe("GET, HEAD");
  }
  for (const path of ["/", "/about.html", "/terms/key", OB_API_PREFIX + "x", OB_API_PREFIX + "%2F"]) {
    check(await route(request(path)), 404);
  }
});

test("exact prefix and children preserve redirects, cookies and open streams", async () => {
  const stream = new ReadableStream();
  const headers = new Headers();
  headers.append("Set-Cookie", "a=1");
  headers.append("Set-Cookie", "b=2");
  const route = createApiRouter(home, async req => req.method === "POST"
    ? new Response(stream, { status: 202, headers })
    : Response.redirect("https://localhost/done", 303));
  const redirect = await route(request(OB_API_PREFIX));
  check(redirect, 303);
  expect(redirect.headers.get("location")).toBe("https://localhost/done");
  const result = await route(request(OB_API_PREFIX + "/child", "POST"));
  check(result, 202);
  expect(result.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  expect(result.body).toBe(stream);
  await result.body?.cancel();
});

function launch(overrides: Record<string, string> = {}) {
  return Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "../src/api/serve.ts")], {
    cwd: home, stdout: "pipe", stderr: "pipe",
    env: {
      HOME: home, OMNISLASH_STORE: "sqlite", OMNISLASH_DB: join(home, "test.db"),
      OMNISLASH_CONSENT_DIR: home, OMNISLASH_WEB_TLS_CERT: join(home, "cert"),
      OMNISLASH_WEB_TLS_KEY: join(home, "key"), ...overrides,
    },
  });
}

function certificate() {
  const result = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt",
    "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", "key", "-out", "cert"], { cwd: home });
  expect(result.exitCode).toBe(0);
}

test("cold HTTPS start serves consent before store access and authenticates local reads", async () => {
  certificate();
  const token = crypto.randomUUID();
  writeFileSync(join(home, ".ob_api_token"), token, { mode: 0o600 });
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port;
  await probe.stop(true);
  const child = launch({ OMNISLASH_API_PORT: String(port) });
  try {
    const ready = await child.stdout.getReader().read();
    if (ready.done) throw new Error(await child.stderr.text());
    const get = (path: string, headers?: Record<string, string>) =>
      fetch("https://127.0.0.1:" + port + path, { headers, tls: { ca: Bun.file(join(home, "cert")) } });
    const db = join(home, "test.db");
    expect(existsSync(db)).toBe(false);
    check(await get("/privacy"), 200);
    expect(existsSync(db)).toBe(false);
    await (await openStore({ kind: "sqlite", path: db })).close();
    const path = OB_API_PREFIX + "/projects";
    check(await get(path), 401);
    const response = await get(path, { authorization: "Bearer " + token });
    check(response, 200);
    expect(await response.json()).toHaveProperty("projects");
  } finally {
    child.kill();
    await child.exited;
  }
});

test("invalid settings stop startup without disclosing key material", async () => {
  certificate();
  async function refused(env?: Record<string, string>) {
    const child = launch(env);
    try {
      expect((await child.stdout.getReader().read()).done).toBe(true);
      expect(await child.exited).toBe(1);
      const error = await child.stderr.text();
      expect(error).toContain("startup failed");
      expect(error).not.toContain("PRIVATE KEY");
    } finally {
      child.kill();
    }
  }
  await refused({ OMNISLASH_WEB_TLS_KEY: "" });
  await refused({ OMNISLASH_WEB_TLS_CERT: "missing" });
  writeFileSync(join(home, "bad"), "PRIVATE KEY invalid");
  await refused({ OMNISLASH_WEB_TLS_KEY: "bad" });
  for (const port of ["0", "65536", "12x"]) await refused({ OMNISLASH_API_PORT: port });
  const terms = join(home, "terms.html");
  for (const data of [" ", new Uint8Array([255])]) {
    writeFileSync(terms, data);
    await refused();
  }
  unlinkSync(terms);
  await refused();
}, 15000);
