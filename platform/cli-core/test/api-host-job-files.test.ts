// `ob jobs host fetch <id>` from an API client: the tree a succeeded host job wrote comes back to this machine.
//
// Hermetic: the client goes through a transport and a download seam into a REAL createObApi with a fake store. No kind
// in this repo writes files, so each job here is laid out on disk as the host leaves one. A real tar runs, on temp
// directories, because the stream and the unpack ARE tar.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiClient, type ApiDownload, type ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import { hostJobFilesDir, readHostJob, renderHostJob, startHostJob, type HostJobDeps } from "../../../apps/cli/src/api/host-jobs.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { Store } from "../../../apps/cli/src/db/store.ts";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";

const BASE = "https://ob.example.test";
const TOKEN = "test-token-do-not-log";
const ID = "hj-20261201120000-abc123";

let scratch: string;
beforeEach(() => {
	scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "ob-host-job-files-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function deps(): HostJobDeps {
	return { root: join(scratch, "jobs"), processStart: () => "boot:100", spawn: () => 4242, env: { PATH: "/usr/bin:/bin" } };
}

/** A job directory as the host leaves it: the record, its output, its exit (none while running) and its out/ tree. */
function job(opts: { files?: boolean; code?: number | null; tree?: Record<string, string> } = {}): string {
	const dir = join(scratch, "jobs", ID);
	mkdirSync(dir, { recursive: true });
	const record = { id: ID, kind: "backup", argv: ["backup"], started_at: "2026-12-01T12:00:00.000Z", pid: 4242, pid_start: "boot:100", files: opts.files ?? true };
	writeFileSync(join(dir, "job.json"), JSON.stringify(record));
	writeFileSync(join(dir, "stdout"), "pulled\n");
	writeFileSync(join(dir, "stderr"), "");
	const code = opts.code === undefined ? 0 : opts.code;
	if (code !== null) writeFileSync(join(dir, "exit"), `${code}\n`);
	for (const [rel, body] of Object.entries(opts.tree ?? { "mirror/a.yaml": "a: 1\n" })) {
		const path = join(dir, "out", rel);
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, body);
	}
	return dir;
}

/** The client's two seams, pointed into a real createObApi. `seen` is what crossed the wire. */
function wire(hostJobs: HostJobDeps) {
	const obApi = createObApi({
		store: async () => ({}) as Store,
		token: () => ({ token: TOKEN, path: "/nowhere", reason: null, message: null }),
		hostJobs,
		secrets: { masterKey: { get: () => { throw new Error("no key in this test"); } } as never },
	});
	const seen: string[] = [];
	const transport: ApiTransport = async (req) => {
		seen.push(`${req.method} ${req.url.slice((BASE + OB_API_PREFIX).length)}`);
		const res = await obApi(new Request(req.url, { method: req.method, headers: req.headers, body: req.body }));
		return { status: res.status, body: await res.text() };
	};
	const download: ApiDownload = async (req) => {
		seen.push(`${req.method} ${req.url.slice((BASE + OB_API_PREFIX).length)}`);
		return obApi(new Request(req.url, { method: req.method, headers: req.headers }));
	};
	const get = (path: string) => obApi(new Request(`${BASE}${OB_API_PREFIX}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } }));
	return { seen, get, obApi, api: { base: BASE, token: TOKEN, transport, download } };
}

function ob(args: string[], w: ReturnType<typeof wire>, cwd = scratch) {
	return runCli(freshDbPath(), args, { api: w.api, cwd });
}

describe("ob jobs host fetch", () => {
	test("unpacks a succeeded job's tree into ./<id> by default", async () => {
		job({ tree: { "mirror/a.yaml": "a: 1\n", "mirror/deep/b.yaml": "b: 2\n" } });
		const w = wire(deps());
		const r = await ob(["jobs", "host", "fetch", ID], w);
		expect(r.code).toBe(0);
		expect(readFileSync(join(scratch, ID, "mirror/a.yaml"), "utf8")).toBe("a: 1\n");
		expect(readFileSync(join(scratch, ID, "mirror/deep/b.yaml"), "utf8")).toBe("b: 2\n");
		expect(r.out).toContain(`files returned to ${join(scratch, ID)}`);
		expect(w.seen).toEqual([`GET /host-jobs/${ID}`, `GET /host-jobs/${ID}/files`]);
	});

	test("--out unpacks over the named directory, relative to the caller, and --json names it", async () => {
		job();
		const into = join(scratch, "checkout");
		mkdirSync(join(into, "mirror"), { recursive: true });
		writeFileSync(join(into, "mirror/kept.yaml"), "kept\n");
		const w = wire(deps());
		const r = await ob(["jobs", "host", "fetch", ID, "--out", "checkout", "--json"], w);
		expect(r.code).toBe(0);
		expect(JSON.parse(r.out)).toEqual({ id: ID, path: into });
		expect(readFileSync(join(into, "mirror/a.yaml"), "utf8")).toBe("a: 1\n");
		expect(readFileSync(join(into, "mirror/kept.yaml"), "utf8")).toBe("kept\n");
		expect(existsSync(join(scratch, ID))).toBe(false);
	});

	test("--out . leaves the caller's own directory's mode as it was", async () => {
		const dir = job();
		chmodSync(join(dir, "out"), 0o700);
		const into = join(scratch, "here");
		mkdirSync(into, { mode: 0o755 });
		chmodSync(into, 0o755);
		const r = await ob(["jobs", "host", "fetch", ID, "--out", "."], wire(deps()), into);
		expect(r.code).toBe(0);
		expect(readFileSync(join(into, "mirror/a.yaml"), "utf8")).toBe("a: 1\n");
		expect(statSync(into).mode & 0o777).toBe(0o755);
	});

	test("refuses a ./<id> that already holds files and downloads nothing", async () => {
		job();
		mkdirSync(join(scratch, ID));
		writeFileSync(join(scratch, ID, "mine.txt"), "mine\n");
		const w = wire(deps());
		const r = await ob(["jobs", "host", "fetch", ID], w);
		expect(r.code).toBe(1);
		expect(r.err).toContain(`${join(scratch, ID)} already holds files: pass --out <dir>`);
		expect(w.seen).toEqual([`GET /host-jobs/${ID}`]);
		expect(readFileSync(join(scratch, ID, "mine.txt"), "utf8")).toBe("mine\n");
	});

	test.each([
		["failed", { code: 1 }, "failed, ob backup"],
		["lost", { code: null, files: true }, "lost, ob backup"],
		["one that wrote no files", { files: false }, "ok, ob backup"],
	] as const)("refuses %s by name and downloads nothing", async (_what, opts, said) => {
		job(opts);
		const w = wire({ ...deps(), processStart: () => null });
		const r = await ob(["jobs", "host", "fetch", ID], w);
		expect(r.code).toBe(1);
		expect(r.err).toContain(`host job ${ID} has no files to return (${said})`);
		expect(w.seen).toEqual([`GET /host-jobs/${ID}`]);
		expect(existsSync(join(scratch, ID))).toBe(false);
	});

	test("needs an id", async () => {
		const r = await ob(["jobs", "host", "fetch"], wire(deps()));
		expect(r.code).toBe(2);
		expect(r.err).toContain("jobs host fetch requires a job <id>");
	});
});

describe("a host whose tar fails partway", () => {
	const undo: Array<() => void> = [];
	afterEach(() => {
		while (undo.length > 0) undo.pop()!();
	});

	/** A host whose `tar` runs `script`, where `$TAR` is the real one. */
	function withTar(script: string): HostJobDeps {
		const bin = join(scratch, "bin");
		mkdirSync(bin);
		writeFileSync(join(bin, "tar"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
		return { ...deps(), env: { PATH: `${bin}:${process.env.PATH}`, TAR: Bun.which("tar")! } };
	}

	/** The same API behind a real socket, as a client downloads from it. */
	function served(w: ReturnType<typeof wire>, busyMs = 0): ReturnType<typeof wire> {
		const server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			async fetch(req) {
				const res = await w.obApi(req);
				Bun.sleepSync(busyMs);
				return res;
			},
		});
		undo.push(() => void server.stop(true));
		const download: ApiDownload = (req) => fetch(req.url.replace(BASE, server.url.origin), { headers: req.headers, signal: req.signal ?? null });
		return { ...w, api: { ...w.api, download } };
	}

	function serverLog(): string[] {
		const lines: string[] = [];
		const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
		undo.push(() => spy.mockRestore());
		return lines;
	}

	test.each([
		// The archive it sends is whole, so only tar's exit code says that a file is missing from it.
		["it sent an archive", '"$TAR" "$@"', 0],
		["it was done before the server sent its headers", '"$TAR" "$@"', 150],
		["it wrote nothing", ":", 0],
	] as const)("the fetch says the server did not finish the archive, names the job and unpacks nothing: %s", async (_when, writes, busyMs) => {
		const w = wire(withTar(writes + '; echo "tar: ./mirror/b.yaml: Read error" >&2; exit 2'));
		job();
		const logged = serverLog();
		const r = await ob(["jobs", "host", "fetch", ID], served(w, busyMs));
		expect(r.code).toBe(1);
		expect(r.err).toContain(`the server did not finish the archive of host job ${ID}`);
		expect(r.err).toContain("Nothing was unpacked");
		expect(existsSync(join(scratch, ID))).toBe(false);
		expect(logged).toEqual([`host job ${ID}: tar exited 2 before its files were archived: tar: ./mirror/b.yaml: Read error`]);
	});

	test("a client that stops the download ends tar and the child that compresses for it, and the log stays quiet", async () => {
		const pidFile = join(scratch, "tar.pids");
		// `yes` stands in for gzip: tar's child, blocked on a pipe the client reads no further.
		const w = wire(withTar(`yes & echo $$ $! > ${pidFile}; exec sleep 60`));
		job();
		const logged = serverLog();
		const abort = new AbortController();
		const res = await served(w).api.download({ method: "GET", url: `${BASE}${OB_API_PREFIX}/host-jobs/${ID}/files`, headers: { authorization: `Bearer ${TOKEN}` }, signal: abort.signal });
		await res.body!.getReader().read();
		while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8").endsWith("\n")) await Bun.sleep(5);
		const pids = readFileSync(pidFile, "utf8").trim().split(" ").map(Number);
		const alive = () =>
			pids.filter((pid) => {
				try {
					return process.kill(pid, 0);
				} catch {
					return false;
				}
			});
		expect(alive()).toEqual(pids);
		abort.abort();
		const until = Date.now() + 4000;
		while (alive().length > 0 && Date.now() < until) await Bun.sleep(10);
		const left = alive();
		for (const pid of left) process.kill(pid);
		expect(left).toEqual([]);
		expect(logged).toEqual([]);
	});

	test("a connection that fails and a full disk keep their own messages", async () => {
		job();
		const w = wire(deps());
		const refused: ApiDownload = async () => {
			throw new Error("certificate has expired");
		};
		const down = await ob(["jobs", "host", "fetch", ID], { ...w, api: { ...w.api, download: refused } });
		expect(down.code).toBe(1);
		expect(down.err).toContain(`could not fetch from the ob API at ${BASE}: certificate has expired`);
		const full: ApiDownload = async () =>
			new Response(
				new ReadableStream({
					pull(c) {
						c.error(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" }));
					},
				}),
			);
		const disk = await ob(["jobs", "host", "fetch", ID], { ...w, api: { ...w.api, download: full } });
		expect(disk.code).toBe(1);
		expect(disk.err).toContain("did not finish: ENOSPC");
		for (const r of [down, disk]) expect(r.err).not.toContain("the server did not finish");
	});

	test("another download that is cut off keeps the plain message", async () => {
		const cut: ApiDownload = async () =>
			new Response(
				new ReadableStream({
					pull(c) {
						c.error(new Error("socket closed"));
					},
				}),
			);
		const client = new ApiClient({ base: BASE, token: TOKEN, download: cut });
		await expect(client.dbSnapshotFetch("x.dump", join(scratch, "x.dump"))).rejects.toThrow(`the download from the ob API at ${BASE} did not finish: socket closed`);
	});
});

describe("GET /host-jobs/:id/files", () => {
	test("streams a gzip tar of the job's out/", async () => {
		job();
		const res = await wire(deps()).get(`/host-jobs/${ID}/files`);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/gzip");
		const bytes = new Uint8Array(await res.arrayBuffer());
		expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
	});

	test("409 while the job runs, 404 when it has none, left out/ empty or is unknown", async () => {
		job({ code: null });
		const w = wire(deps());
		expect((await w.get(`/host-jobs/${ID}/files`)).status).toBe(409);
		rmSync(join(scratch, "jobs"), { recursive: true });
		job({ code: 1 });
		expect((await w.get(`/host-jobs/${ID}/files`)).status).toBe(404);
		rmSync(join(scratch, "jobs"), { recursive: true });
		job({ files: false });
		expect((await w.get(`/host-jobs/${ID}/files`)).status).toBe(404);
		rmSync(join(scratch, "jobs"), { recursive: true });
		job({ tree: {} });
		mkdirSync(join(scratch, "jobs", ID, "out"));
		expect((await w.get(`/host-jobs/${ID}/files`)).status).toBe(404);
		expect((await w.get("/host-jobs/hj-20261201120000-ffffff/files")).status).toBe(404);
	});
});

describe("the job row", () => {
	test("says files only once the job has succeeded, and the render names the fetch", () => {
		job({ code: null });
		const running = readHostJob(ID, [], deps())!;
		expect(running.files).toBe(false);
		expect(hostJobFilesDir(running, deps())).toBeNull();
		writeFileSync(join(scratch, "jobs", ID, "exit"), "0\n");
		const row = readHostJob(ID, [], deps())!;
		expect(row.files).toBe(true);
		expect(hostJobFilesDir(row, deps())).toBe(join(scratch, "jobs", ID, "out"));
		expect(renderHostJob(row)).toContain(`files: ob jobs host fetch ${ID}`);
	});

	test("a kind that returns no files records none and makes no out/", () => {
		const row = startHostJob({ kind: "backup" }, deps());
		expect(row.files).toBe(false);
		expect(existsSync(join(scratch, "jobs", row.id, "out"))).toBe(false);
	});
});
