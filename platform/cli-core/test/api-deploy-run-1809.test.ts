// OB-1809 -- `ob deploy run` from an API client: POST /deploys/run, with ssh only as a named last resort.
//
// Hermetic: the client goes through a stub transport, the server's systemctl is a fake, and ssh is a fake. Nothing
// reaches systemd or the network. The script's half of the pin is driven for real in ob-deploy-pin-1534.test.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, statSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiRequest, ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import { type DeployCommandResult } from "../../../apps/cli/src/api/deploy-kick.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { DEPLOY_START_ARGV, listDeploys, recordDeploy } from "../../../apps/cli/src/commands/deploy.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { freshDbPath, runCli, useEnv } from "../../../apps/cli/test/helpers.ts";

const BASE = "https://ob.example.test";
const TOKEN = "a-test-bearer-token-that-is-long-enough";
const SHA = "abc1234def5678";
const SSH_HOST = "deploy@api-host.test";

function stub(answer: (req: ApiRequest) => { status: number; body: unknown } | Error) {
	const calls: ApiRequest[] = [];
	const transport: ApiTransport = async (req) => {
		calls.push(req);
		const out = answer(req);
		if (out instanceof Error) throw out;
		return { status: out.status, body: JSON.stringify(out.body) };
	};
	return { calls, api: { base: BASE, token: TOKEN, transport } };
}

const fault = (status: number, message: string) => ({ status, body: { error: { code: "x", message } } });
const neverSsh = () => {
	throw new Error("ssh must not run");
};

describe("the client: ob deploy run", () => {
	useEnv({ OMNISLASH_DEPLOY_SSH_HOST: SSH_HOST, OMNISLASH_DEPLOY_TARGET: undefined });

	test("is one write and no ssh; the bare form sends no pin", async () => {
		const s = stub(() => ({ status: 200, body: { kicked: true, target: "omnislash" } }));
		const r = await runCli(freshDbPath(), ["deploy", "run"], { api: s.api, deploySsh: neverSsh });
		expect(r.code).toBe(0);
		expect(r.out).toContain("omnislash deploy kicked");
		// The good-night lock is read first (this stub's answer carries no lock), then the one kick.
		expect(s.calls.map((c) => [c.method, c.url])).toEqual([
			["GET", `${BASE}${OB_API_PREFIX}/night`],
			["POST", `${BASE}${OB_API_PREFIX}/deploys/run`],
		]);
		expect(JSON.parse(s.calls[1]!.body!)).toEqual({});
	});

	test("--sha travels as the pin and --json says so", async () => {
		const s = stub(() => ({ status: 200, body: { kicked: true, target: "omnislash", sha: SHA } }));
		const r = await runCli(freshDbPath(), ["deploy", "run", "--sha", SHA, "--json"], { api: s.api, deploySsh: neverSsh });
		expect(r.code).toBe(0);
		expect(JSON.parse(r.out)).toEqual({ kicked: true, target: "omnislash", sha: SHA });
		expect(JSON.parse(s.calls.find((c) => c.url.endsWith("/deploys/run"))!.body!)).toEqual({ sha: SHA });
	});

	test("prints the target the server answered, not one of its own", async () => {
		for (const mode of [[], ["--json"]]) {
			const s = stub(() => ({ status: 200, body: { kicked: true, target: "staging-box" } }));
			const r = await runCli(freshDbPath(), ["deploy", "run", ...mode], { api: s.api, deploySsh: neverSsh });
			expect(r.code).toBe(0);
			if (mode.length) expect(JSON.parse(r.out)).toEqual({ kicked: true, target: "staging-box" });
			else expect(r.out).toContain("staging-box deploy kicked");
		}
	});

	test("a pin that is not a commit id is a usage error before any write or ssh", async () => {
		for (const bad of ["main", "ABC1234", "abc12", "abc1234; reboot"]) {
			for (const extra of [[], ["--ssh"]]) {
				const s = stub(() => new Error("no request"));
				const r = await runCli(freshDbPath(), ["deploy", "run", "--sha", bad, ...extra], { api: s.api, deploySsh: neverSsh });
				expect(r.code).toBe(2);
				// Only the good-night lock read went out, and its failure only warned.
				expect(s.calls.map((c) => c.method + " " + c.url)).toEqual([`GET ${BASE}${OB_API_PREFIX}/night`]);
			}
		}
	});

	test("a lost answer says the deploy may have started, and neither retries nor falls back", async () => {
		for (const answer of [() => new Error("connection reset"), () => fault(502, "bad gateway")]) {
			const s = stub(answer);
			const r = await runCli(freshDbPath(), ["deploy", "run"], { api: s.api, deploySsh: neverSsh });
			expect(r.code).toBe(1);
			expect(r.err).toContain("may have started");
			expect(r.err).toContain("ob deploy status");
			expect(r.err).toContain("ob deploy run --ssh");
			// One kick: the other call is the good-night lock read, which failed the same way and only warned.
			expect(s.calls.filter((c) => c.url.endsWith("/deploys/run"))).toHaveLength(1);
			expect(s.calls).toHaveLength(2);
		}
	});

	test("--ssh is the last resort: it carries the pin and works with the API down", async () => {
		const s = stub(() => new Error("API down"));
		const argv: string[][] = [];
		const r = await runCli(freshDbPath(), ["deploy", "run", "--ssh", "--sha", SHA], {
			api: s.api,
			deploySsh: (a) => {
				argv.push([...a]);
				return { code: 0 };
			},
		});
		expect(r.code).toBe(0);
		expect(r.out).toContain(`omnislash deploy kicked over ssh, pinned to ${SHA}`);
		expect(argv[0]).toContain(SSH_HOST);
		expect(argv[0]!.at(-1)).toContain(`printf '%s\\n' ${SHA} >`);
		expect(argv[0]!.at(-1)).toEndWith(DEPLOY_START_ARGV.join(" "));
		expect(s.calls.some((c) => c.url.endsWith("/deploys/run"))).toBe(false);
	});

	test("--ssh failing with the API down says the refusal could not be recorded", async () => {
		const s = stub(() => new Error("API down"));
		const r = await runCli(freshDbPath(), ["deploy", "run", "--ssh"], { api: s.api, deploySsh: () => ({ code: 255 }) });
		expect(r.code).toBe(1);
		expect(r.err).toContain(`ssh to ${SSH_HOST} failed`);
		expect(r.err).toContain("could not record it");
		// Not knowing what serves, it must not overwrite the live row with sha "unknown".
		expect(s.calls.some((c) => c.method === "POST")).toBe(false);
	});
});

describe("the client: ob deploy run --ssh with no host", () => {
	useEnv({ OMNISLASH_DEPLOY_SSH_HOST: undefined });

	test("is a usage error naming the env, and nothing is kicked or written", async () => {
		const s = stub(() => new Error("API down"));
		const r = await runCli(freshDbPath(), ["deploy", "run", "--ssh"], { api: s.api, deploySsh: neverSsh });
		expect(r.code).toBe(2);
		expect(r.err).toContain("OMNISLASH_DEPLOY_SSH_HOST");
		expect(s.calls.some((c) => c.method === "POST")).toBe(false);
	});
});

// The live API deploys this repo, so a pin is never checked against a local checkout: any commit id kicks.
describe("the client: ob deploy run --sha kicks any commit id", () => {
	useEnv({ OMNISLASH_DEPLOY_SSH_HOST: SSH_HOST });
	test("a pin that only this repo has is kicked, with no checkouts read and no git asked", async () => {
		for (const extra of [[], ["--ssh"]]) {
			const s = stub((req) => {
				if (req.url.endsWith("/deploys/run")) return { status: 200, body: { kicked: true, target: "omnislash", sha: SHA } };
				if (req.url.endsWith("/night")) return { status: 200, body: {} };
				return new Error(`unexpected ${req.method} ${req.url}`);
			});
			let sshKicks = 0;
			const r = await runCli(freshDbPath(), ["deploy", "run", "--sha", SHA, ...extra], {
				api: s.api,
				deploySsh: () => {
					sshKicks += 1;
					return { code: 0 };
				},
			});
			expect(r.code, extra.join(" ")).toBe(0);
			expect(s.calls.some((c) => c.url.includes("/config")), extra.join(" ")).toBe(false);
			expect(s.calls.filter((c) => c.url.endsWith("/deploys/run")).length + sshKicks, extra.join(" ")).toBe(1);
		}
	});
});

describe("the server: POST /deploys/run", () => {
	let dir: string;
	let requestFile: string;
	let ran: string[][];
	beforeEach(() => {
		dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "ob-1809-"));
		requestFile = join(dir, "deploy-request");
		ran = [];
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	function api(opts: { state?: string; queued?: () => Promise<void>; start?: DeployCommandResult; enabled?: boolean; store?: Store; target?: string } = {}) {
		return createObApi({
			store: async () => opts.store ?? ({} as Store),
			token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
			deployKick: {
				env: {
					OMNISLASH_API_DEPLOY_ENABLED: opts.enabled === false ? undefined : "1",
					OMNISLASH_DEPLOY_REQUEST_FILE: requestFile,
					OMNISLASH_DEPLOY_TARGET: opts.target,
				},
				run: async (argv) => {
					ran.push([...argv]);
					if (argv[1] === "is-active") return { code: 3, stdout: `${opts.state ?? "inactive"}\n`, stderr: "" };
					await opts.queued?.();
					return opts.start ?? { code: 0, stdout: "", stderr: "" };
				},
			},
		});
	}
	const post = (body: unknown, token: string | null = TOKEN) =>
		new Request(`http://api-host.local${OB_API_PREFIX}/deploys/run`, {
			method: "POST",
			headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
			body: JSON.stringify(body),
		});

	test("no bearer token, or the wrong one, starts nothing", async () => {
		for (const token of [null, "wrong-token"]) {
			const res = await api()(post({}, token));
			expect(res.status).toBe(401);
		}
		expect(ran).toEqual([]);
		expect(existsSync(requestFile)).toBe(false);
	});

	test("a kick starts the unit through systemd and never runs the script itself", async () => {
		const res = await api()(post({ sha: SHA }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ kicked: true, target: "omnislash", sha: SHA });
		expect(ran).toEqual([["systemctl", "is-active", "omnislash-deploy.service"], [...DEPLOY_START_ARGV]]);
		expect(readFileSync(requestFile, "utf8")).toBe(`${SHA}\n`);
	});

	test("the kicked target is OMNISLASH_DEPLOY_TARGET when the host sets it", async () => {
		const res = await api({ target: "omnislash-staging" })(post({}));
		expect(await res.json()).toEqual({ kicked: true, target: "omnislash-staging" });
	});

	test("an unpinned kick replaces a pin an older kick left behind", async () => {
		writeFileSync(requestFile, `${SHA}\n`);
		expect((await api()(post({}))).status).toBe(200);
		expect(readFileSync(requestFile, "utf8")).toBe("");
	});

	test("a pin is validated as DEPLOY_SHA_RE does, before anything runs or is written", async () => {
		for (const sha of [null, "main", "ABC1234", "abc12", "abc1234\nreboot", "../../etc/passwd", `${"a".repeat(41)}`]) {
			expect((await api()(post({ sha }))).status).toBe(400);
		}
		expect(ran).toEqual([]);
		expect(existsSync(requestFile)).toBe(false);
	});

	test("an instance that is not the live unit refuses: a dev server cannot restart production", async () => {
		const res = await api({ enabled: false })(post({}));
		expect(res.status).toBe(409);
		const { message } = ((await res.json()) as { error: { message: string } }).error;
		expect(message).toContain("omnislash-api.service");
		expect(message).toContain("provision step");
		expect(message).not.toContain("omnislash-web");
		expect(ran).toEqual([]);
	});

	test("a deploy already running refuses, and leaves its request alone", async () => {
		for (const state of ["activating", "deactivating"]) {
			const res = await api({ state })(post({ sha: SHA }));
			expect(res.status).toBe(409);
			expect(((await res.json()) as { error: { message: string } }).error.message).toContain("already running");
		}
		expect(ran.every((a) => a[1] === "is-active")).toBe(true);
		expect(existsSync(requestFile)).toBe(false);
		// A failed last run is not a running one.
		expect((await api({ state: "failed" })(post({}))).status).toBe(200);
	});

	test("a start that fails records refused for omnislash at the SHA still serving, leaves live alone, keeps the pin and names the fix", async () => {
		const lease = await leaseRealPgDb();
		const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
		try {
			await recordDeploy(store, { target: "omnislash", host: "api-host", unit: "omnislash-api.service", sha: "serving", result: "ok" });
			await recordDeploy(store, { target: "live", host: "other-host", unit: "other.service", sha: "theirs", result: "ok" });
			const res = await api({ store, start: { code: 1, stdout: "", stderr: "sudo: a password is required" } })(post({ sha: SHA }));
			expect(res.status).toBe(409);
			const { message } = ((await res.json()) as { error: { message: string } }).error;
			expect(message).toContain("sudo: a password is required");
			expect(message).toContain("provision step");
			expect(message).toContain("Recorded refused for omnislash");
			expect(readFileSync(requestFile, "utf8")).toBe(`${SHA}\n`); // a timed-out start may still be queued: it must not lose its pin
			const rows = await listDeploys(store);
			expect(rows.find((d) => d.target === "omnislash")).toMatchObject({ sha: "serving", result: "refused" });
			expect(rows.find((d) => d.target === "live")).toMatchObject({ sha: "theirs", result: "ok" });
		} finally {
			await store.close();
			await lease.release();
		}
	});
	const full = "a".repeat(40);
	const header = "X-Omnislash-Deploy-Request";
	function correlated(id: string, body: unknown = { sha: full }, token = TOKEN) {
		const req = post(body, token);
		req.headers.set(header, id);
		return req;
	}

	test("only one authorized UUID with a full unambiguous pin may dispatch", async () => {
		const id = crypto.randomUUID();
		for (const body of [String.fromCharCode(11) + JSON.stringify({ sha: full }), `{"sha":"${full}","sha":"${full}"}`]) {
			const req = correlated(id);
			expect((await api()(new Request(req.url, { method: "POST", headers: req.headers, body }))).status).toBe(400);
		}
		const duplicate = correlated(id);
		duplicate.headers.append(header, id);
		for (const req of [duplicate, correlated(""), correlated("invalid"), correlated(id.toUpperCase()),
			correlated(id, {}), correlated(id, { sha: SHA }), correlated(id, { sha: full, requestId: id })]) {
			expect((await api()(req)).status).toBe(400);
		}
		expect((await api()(correlated(id, { sha: full }, "wrong"))).status).toBe(401);
		expect(ran).toEqual([]);
		expect((await api({ state: "activating" })(correlated(id))).status).toBe(409);
		expect(readdirSync(dir)).toEqual([]);
	});

	test("serialized starts protect pending requests and permanently claim the UUID", async () => {
		const id = crypto.randomUUID();
		const handle = api();
		const responses = await Promise.all([handle(correlated(id)), handle(correlated(crypto.randomUUID()))]);
		expect(responses.map(r => r.status)).toEqual([200, 409]);
		expect((await handle(post({}))).status).toBe(409);
		const claim = join(dir, "deploy-claims", id);
		for (const file of [claim, requestFile]) {
			expect(statSync(file).mode & 0o777).toBe(0o600);
			expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ version: 1, requestId: id, sha: full });
		}
		expect(statSync(join(dir, "deploy-claims")).mode & 0o777).toBe(0o700);
		rmSync(requestFile);
		expect((await api()(correlated(id, { sha: "b".repeat(40) }))).status).toBe(409);
		expect(existsSync(requestFile)).toBe(false);
		writeFileSync(requestFile, "{");
		expect((await handle(post({}))).status).toBe(409);
		expect(readFileSync(requestFile, "utf8")).toBe("{");
		expect(ran.filter(args => args[1] !== "is-active")).toHaveLength(1);
	});

	test("a lost start result cannot supersede a queued candidate decision", async () => {
		const lease = await leaseRealPgDb();
		const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
		try {
			for (const mode of ["timeout", "error", "exception"]) {
				const id = crypto.randomUUID();
				const handle = api({ store, start: { code: mode === "timeout" ? 0 : 1, timedOut: mode === "timeout", stdout: "", stderr: "private" },
					queued: async () => {
						rmSync(requestFile);
						await recordDeploy(store, { target: "omnislash", host: "fixture", unit: "omnislash-api.service", sha: full, result: "ok" });
						if (mode === "exception") throw Error("private");
					} });
				const res = await handle(correlated(id));
				expect(res.status).toBe(409);
				expect(await res.text()).toContain("deployment unresolved");
				expect((await listDeploys(store))[0]).toMatchObject({ sha: full, result: "ok" });
				expect(existsSync(join(dir, "deploy-claims", id))).toBe(true);
			}
		} finally {
			await store.close();
			await lease.release();
		}
	});

	test("failure between durable claim and request publication consumes the identity", async () => {
		const id = crypto.randomUUID();
		// Only the temporary name with the random suffix exceeds the filesystem component limit.
		requestFile = join(dir, "x".repeat(250));
		expect((await api()(correlated(id))).status).toBe(409);
		expect(existsSync(requestFile)).toBe(false);
		expect(JSON.parse(readFileSync(join(dir, "deploy-claims", id), "utf8"))).toMatchObject({ requestId: id, sha: full });
		requestFile = join(dir, "deploy-request");
		expect((await api()(correlated(id))).status).toBe(409);
		expect(ran).toEqual([["systemctl", "is-active", "omnislash-deploy.service"]]);
	});

	test("interruption after publication preserves both files", async () => {
		const id = crypto.randomUUID();
		const res = await api({ queued: async () => { throw Error(); } })(correlated(id));
		expect(res.status).toBe(409);
		expect(readFileSync(requestFile, "utf8")).toBe(readFileSync(join(dir, "deploy-claims", id), "utf8"));
	});
});
