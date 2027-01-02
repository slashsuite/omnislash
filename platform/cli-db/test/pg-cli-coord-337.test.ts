


























import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { runCli, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { getStore, POSTGRES_SERVABLE_COMMANDS, resetStore, STORE_ENV } from "../../../apps/cli/src/db/store.ts";
import { jobRunRows } from "../../../apps/cli/src/jobs.ts";
import { MASTER_KEY_BYTES, MASTER_KEY_FILE_ENV, setSecret } from "../../../apps/cli/src/secrets.ts";

const PG_BUDGET = spawnBudget(4);

afterEach(async () => {

  process.env[STORE_ENV] = "sqlite";
  await resetStore();
});

describe("ob 337 pass 3: the coordination commands served from Postgres", () => {
  test(
    "lease and agent round-trip entirely on Postgres, and never create the SQLite file",
    async () => {
      const lease = await leaseRealPgDb();
      const dir = mkdtempSync(join(tmpdir(), "ob337-cli-coord-"));


      const dbPath = join(dir, "must-never-exist.sqlite");
      process.env[STORE_ENV] = "postgres";

      const ob = async (...args: string[]) => {
        await getStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
        return runCli(dbPath, args);
      };
      try {

        const acquired = await ob("lease", "acquire", "ticket:337", "--holder", "architect-acme", "--ttl", "1800", "--json");
        expect(acquired.code).toBe(0);
        expect(JSON.parse(acquired.out)).toMatchObject({ resource: "ticket:337", ok: true, holder: "architect-acme" });



        const denied = await ob("lease", "acquire", "ticket:337", "--holder", "architect-other", "--json");
        expect(denied.code).toBe(1);
        expect(JSON.parse(denied.out)).toMatchObject({ ok: false, hold: { holder: "architect-acme" } });


        const status = await ob("lease", "--json");
        expect(status.code).toBe(0);
        const rows = JSON.parse(status.out) as Array<{ resource: string; holder: string; expired: boolean; ttl_s: number }>;
        expect(rows.map((r) => r.resource)).toEqual(["ticket:337"]);
        expect(rows[0]!.expired).toBe(false);
        expect(rows[0]!.ttl_s).toBe(1800);




        const registered = await ob("agent", "register", "--id", "build-337c", "--ticket", "337", "--status", "working", "--holder", "architect-acme", "--json");
        expect(registered.code).toBe(0);
        expect(JSON.parse(registered.out)).toMatchObject({ id: "build-337c", ticket: "337", status: "working", ttl_s: 900 });

        const afterRegister = JSON.parse((await ob("lease", "--json")).out) as Array<{ resource: string; holder: string }>;
        expect(afterRegister).toEqual([expect.objectContaining({ resource: "ticket:337", holder: "architect-acme" })]);


        const agents = await ob("agents", "--json");
        expect(agents.code).toBe(0);
        expect((JSON.parse(agents.out) as Array<{ id: string }>).map((a) => a.id)).toEqual(["build-337c"]);


        const active = await ob("agent", "active", "--within", "20", "--json");
        expect(active.code).toBe(0);
        expect(JSON.parse(active.out)).toEqual({ active: true, count: 1, within_min: 20 });
        expect(typeof (JSON.parse(active.out) as { count: unknown }).count).toBe("number");


        const beat = await ob("agent", "heartbeat", "build-337c");
        expect(beat.code).toBe(0);
        const done = await ob("agent", "done", "build-337c", "--json");
        expect(done.code).toBe(0);
        expect(JSON.parse(done.out)).toMatchObject({ id: "build-337c", done: true });
        expect((JSON.parse((await ob("agents", "--json")).out) as unknown[]).length).toBe(0);



        const wrongHolder = await ob("lease", "release", "ticket:337", "--holder", "someone-else");
        expect(wrongHolder.code).toBe(1);
        expect(wrongHolder.out).toContain("architect-acme");
        const released = await ob("lease", "release", "ticket:337", "--holder", "architect-acme", "--json");
        expect(released.code).toBe(0);
        expect(JSON.parse(released.out)).toMatchObject({ resource: "ticket:337", released: true });
        expect(JSON.parse((await ob("lease", "--json")).out)).toEqual([]);


        expect(existsSync(dbPath)).toBe(false);
      } finally {
        await lease.release();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    PG_BUDGET,
  );

  test(
    "`ob person` is served, so the 337 unported-store refuse is gone",
    async () => {



      expect(POSTGRES_SERVABLE_COMMANDS.has("person")).toBe(true);

      const lease = await leaseRealPgDb();
      const dir = mkdtempSync(join(tmpdir(), "ob337-cli-person-served-"));
      const dbPath = join(dir, "must-never-exist.sqlite");
      process.env[STORE_ENV] = "postgres";
      const ob = async (...args: string[]) => {
        await getStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
        return runCli(dbPath, args);
      };
      try {
        const res = await ob("person", "list");
        expect(res.code).toBe(0);
        expect(res.err).not.toContain("these ARE servable from Postgres today");
        expect(res.err).not.toContain("it is not ported to the store seam yet (ob 337)");
        expect(existsSync(dbPath)).toBe(false);
      } finally {
        await lease.release();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    PG_BUDGET,
  );


  test(
    "`ob cert` reads tls_domain/tls_dir from Postgres and never opens a file",
    async () => {
      const lease = await leaseRealPgDb();
      const dir = mkdtempSync(join(tmpdir(), "ob1615-cli-cert-"));
      const dbPath = join(dir, "must-never-exist.sqlite");
      const tlsDir = join(dir, "tls");
      process.env[STORE_ENV] = "postgres";
      const ob = async (...args: string[]) => {
        await getStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
        return runCli(dbPath, args);
      };
      try {
        const unconfigured = await ob("cert", "status");
        expect(unconfigured.code).toBe(0);
        expect(unconfigured.out).toContain("TLS is not configured");

        expect((await ob("config", "set", "tls_domain", "ob.example.test")).code).toBe(0);
        expect((await ob("config", "set", "tls_dir", tlsDir)).code).toBe(0);
        const status = await ob("cert", "status", "--json");

        expect(status.code).toBe(1);
        expect(JSON.parse(status.out)).toMatchObject({
          domain: "ob.example.test",
          certPath: join(tlsDir, "fullchain.pem"),
          issued: false,
        });


        const renew = await ob("cert", "renew");
        expect(renew.code).not.toBe(0);
        expect(renew.err).toContain("tls_email");

        expect(existsSync(dbPath)).toBe(false);
      } finally {
        await lease.release();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    PG_BUDGET,
  );




  test(
    "`ob cloudflare` reads its secrets and records the tunnel-check job row on Postgres, never opening a file",
    async () => {
      expect(POSTGRES_SERVABLE_COMMANDS.has("cloudflare")).toBe(true);
      const lease = await leaseRealPgDb();
      const dir = mkdtempSync(join(tmpdir(), "ob1646-cli-cloudflare-"));
      const dbPath = join(dir, "must-never-exist.sqlite");
      const keyPath = join(dir, "master.key");
      const key = randomBytes(MASTER_KEY_BYTES);
      writeFileSync(keyPath, `${key.toString("base64")}\n`);
      chmodSync(keyPath, 0o600);
      const prevKey = process.env[MASTER_KEY_FILE_ENV];
      process.env[MASTER_KEY_FILE_ENV] = keyPath;
      process.env[STORE_ENV] = "postgres";
      const pgOptions = { kind: "postgres", connection: lease.options as unknown as Record<string, unknown> } as const;

      let versions = ["2026.10.4"];
      const cloudflareFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        const path = url.replace("https://api.cloudflare.com/client/v4", "").split("?")[0]!;
        const ok = (result: unknown) =>
          new Response(JSON.stringify({ success: true, errors: [], result, result_info: { page: 1, total_pages: 1 } }), { status: 200 });
        if (path === "/zones") return ok([{ id: "z".repeat(32), name: "example.com", status: "active" }]);
        if (path === "/zones/" + "z".repeat(32) + "/dns_records") return ok([]);
        if (path === "/accounts/acct-1646/cfd_tunnel") return ok(versions.map((_, i) => ({ id: `t${i}`, name: `tunnel-${i}`, status: "healthy", conns: [] })));
        const m = path.match(/^\/accounts\/acct-1646\/cfd_tunnel\/(t\d+)\/connections$/);
        if (m) {
          const v = versions[Number(m[1]!.slice(1))]!;
          return ok([{ id: "c", version: v, conns: [{ client_version: v }] }]);
        }
        return new Response(JSON.stringify({ success: false, errors: [{ code: 7003, message: "no route" }], result: null }), { status: 404 });
      }) as unknown as typeof fetch;

      const ob = async (...args: string[]) => {
        await getStore(pgOptions);
        return runCli(dbPath, args, { cloudflareFetch });
      };
      const jobRow = async () => {
        const rows = await jobRunRows(await getStore(pgOptions));
        await resetStore();
        return rows.find((r) => r.job === "tunnel-check");
      };
      try {

        const seed = await getStore(pgOptions);
        await setSecret(seed, "cloudflare-api-token", "cf-token-1646", key);
        await setSecret(seed, "cloudflare-account-id", "acct-1646", key);
        await resetStore();


        const zones = await ob("cloudflare", "zones", "--json");
        expect(zones.code).toBe(0);
        expect(JSON.parse(zones.out)).toMatchObject([{ name: "example.com" }]);
        const dns = await ob("cloudflare", "dns", "list", "example.com", "--json");
        expect(dns.code).toBe(0);


        const clean = await ob("cloudflare", "tunnels");
        expect(clean.code).toBe(0);
        expect(clean.out).toContain("tunnel-0");
        const ok = await jobRow();
        expect(ok).toBeDefined();
        expect(ok!.last_success_at).not.toBeNull();
        expect(ok!.consecutive_failures).toBe(0);


        versions = ["2026.10.4", "2026.8.2"];
        const stale = await ob("cloudflare", "tunnels");
        expect(stale.code).toBe(1);
        expect(stale.out).toContain("STALE");
        const failed = await jobRow();
        expect(failed!.consecutive_failures).toBe(1);

        expect(existsSync(dbPath)).toBe(false);
      } finally {
        if (prevKey === undefined) delete process.env[MASTER_KEY_FILE_ENV];
        else process.env[MASTER_KEY_FILE_ENV] = prevKey;
        await lease.release();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    PG_BUDGET,
  );




  test(
    "`ob spinoff` enqueues and lists entirely on Postgres, and `watch` refuses by name",
    async () => {
      const lease = await leaseRealPgDb();
      const dir = mkdtempSync(join(tmpdir(), "ob337-cli-spinoff-"));
      const dbPath = join(dir, "must-never-exist.sqlite");
      const repo = join(dir, "acme");
      mkdirSync(join(repo, ".git"), { recursive: true });
      process.env[STORE_ENV] = "postgres";
      const ob = async (...args: string[]) => {
        await getStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
        return runCli(dbPath, args);
      };
      try {
        const queued = await ob("spinoff", "queue", "--no-check", "a test fixture", "337", "--repo", repo, "--branch", "build-337z", "--json");
        expect(queued.code).toBe(0);
        expect(JSON.parse(queued.out)).toMatchObject({ ticket: "337", status: "queued" });

        const listed = await ob("spinoff", "list", "--json");
        expect(listed.code).toBe(0);
        const rows = JSON.parse(listed.out) as Array<{ ticket_ref: string; status: string; repo: string }>;
        expect(rows.map((r) => [r.ticket_ref, r.status])).toEqual([["337", "queued"]]);
        expect(rows[0]!.repo).toBe(repo);


        const brief = await ob("spinoff", "brief", "337", "--repo", repo, "--json");
        expect(brief.code).toBe(0);
        expect(JSON.parse(brief.out)).toMatchObject({ ticket: "337" });


        const watch = await ob("spinoff", "watch", "--once");
        expect(watch.code).toBe(1);
        expect(watch.err).toContain("watches the SQLite database FILE");
        expect(watch.err).toContain(`${STORE_ENV}=sqlite`);


        expect(existsSync(dbPath)).toBe(false);
      } finally {
        await lease.release();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    PG_BUDGET,
  );
});
