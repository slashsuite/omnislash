// OB-1809: POST /deploys/run, the API's way to start a live deploy, so `ob deploy run` needs no ssh.
//
// The API is the thing a deploy restarts, so nothing here may run the deploy as this process's child: a
// child lives in omnislash-api's cgroup and dies on the restart. It asks systemd to start
// omnislash-deploy.service instead, the unit that runs the deploy script in its own cgroup, and returns
// without waiting (--no-block). The deploy outlives the restart it causes, and its own record retries
// outlast the API coming back.
//
// A unit cannot take an argument from `systemctl start`, and the sudoers rule allows one exact command
// line, so the pin travels in a request file the script reads and deletes. The script still decides: a pin
// that is not origin/main's tip refuses there, exactly as it does for the ssh kick.
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync, renameSync } from "node:fs";
import type { Store } from "../db/store.ts";
import {
	DEFAULT_DEPLOY_REQUEST_FILE,
	DEPLOY_SHA_RE,
	DEPLOY_START_ARGV,
	DEPLOY_UNIT,
	deployTarget,
	listDeploys,
	recordDeploy,
	recordLiveRefused,
} from "../commands/deploy.ts";
import { ApiFault } from "./fault.ts";
import type { DeployRunRequest, DeployRunResponse } from "./contract.ts";

/** Set only by the live API unit. The dev instance serves this API too, and must not restart production. */
const DEPLOY_ENABLED_ENV = "OMNISLASH_API_DEPLOY_ENABLED";
/** Must match REQUEST_FILE in the server's deploy script, which honours the same override. */
const DEPLOY_REQUEST_FILE_ENV = "OMNISLASH_DEPLOY_REQUEST_FILE";
const COMMAND_TIMEOUT_MS = 8_000;

export interface DeployCommandResult {
	code: number;
	stdout: string;
	stderr: string;
	/** OB-1926: set when defaultRun's timer killed the process, so a partial stdout is never read as an answer. */
	timedOut?: boolean;
}

/** OB-1926: every state `systemctl is-active` can print. Anything else (empty, garbage, a timeout) is not an answer. */
const UNIT_STATES = new Set(["active", "inactive", "failed", "activating", "deactivating", "reloading", "maintenance", "refreshing"]);

export interface DeployKickDeps {
	/** Runs systemctl. Tests inject a fake so nothing reaches systemd. */
	run?: (argv: readonly string[]) => Promise<DeployCommandResult>;
	env?: Record<string, string | undefined>;
}

async function defaultRun(argv: readonly string[]): Promise<DeployCommandResult> {
	const p = Bun.spawn({ cmd: [...argv], stdout: "pipe", stderr: "pipe", stdin: "ignore" });
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		p.kill();
	}, COMMAND_TIMEOUT_MS);
	try {
		const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
		return { code, stdout, stderr, ...(timedOut ? { timedOut } : {}) };
	} finally {
		clearTimeout(timer);
	}
}

type Kick = DeployRunRequest & { requestId?: string };

function sync(path: string) {
	const fd = openSync(path, "r");
	try { fsyncSync(fd); } finally { closeSync(fd); }
}

function checkPending(path: string) {
	const info = lstatSync(path, { throwIfNoEntry: false });
	if (info && (!info.isFile() || info.nlink !== 1 || info.size > 41 ||
		!/^(?:[a-f0-9]{7,40})?\n?$/.test(readFileSync(path, "utf8")))) {
		throw new ApiFault("refused", 409, "pending deployment request requires investigation");
	}
}

function writeRequest(path: string, { sha, requestId }: Kick) {
	const parent = dirname(path);
	let content = sha === undefined ? "" : sha + "\n";
	if (requestId) {
		const dir = join(parent, "deploy-claims");
		if (realpathSync(parent) !== resolve(parent)) throw Error();
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const info = lstatSync(dir);
		if (!info.isDirectory() || info.uid !== process.getuid!() || (info.mode & 0o7777) !== 0o700) throw Error();
		const claim = join(dir, requestId);
		content = JSON.stringify({ version: 1, requestId, sha });
		writeFileSync(claim, content, { flag: "wx", mode: 0o600 });
		sync(claim);
		sync(dir);
		sync(parent);
	}
	const tmp = path + "." + randomUUID() + ".tmp";
	writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
	sync(tmp);
	renameSync(tmp, path);
	sync(parent);
}

// OB-1926: one kick at a time. Two concurrent kicks could both read `inactive` before either start registered, and
// both answer `kicked`. The API is one process, so a module-level promise chain serialises the check, the request
// write and the start: the second kick runs its is-active after the first start has returned.
let kickChain: Promise<unknown> = Promise.resolve();

export function kickLiveDeploy(store: Store, req: Kick, deps: DeployKickDeps = {}): Promise<DeployRunResponse> {
	const next = kickChain.then(() => kickLiveDeployLocked(store, req, deps));
	kickChain = next.catch(() => undefined);
	return next;
}

async function kickLiveDeployLocked(store: Store, req: Kick, deps: DeployKickDeps): Promise<DeployRunResponse> {
	const { sha, requestId } = req;
	if (requestId !== undefined && (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId) || sha?.length !== 40)) {
		throw new ApiFault("invalid_request", 400, "invalid deployment correlation");
	}
	if (sha !== undefined && !DEPLOY_SHA_RE.test(sha)) {
		throw new ApiFault("invalid_request", 400, "'sha' must be a commit id (7-40 lowercase hex)");
	}
	const env = deps.env ?? process.env;
	if (env[DEPLOY_ENABLED_ENV] !== "1") {
		throw new ApiFault("refused", 409, `this ob API does not run deploys: only omnislash-api.service on the API host does, with ${DEPLOY_ENABLED_ENV}=1. On the API host, run the provision step as root (it installs the flag, ${DEPLOY_UNIT} and its sudoers rule) and restart omnislash-api; until then the last resort is ob deploy run --ssh`);
	}
	const run = deps.run ?? defaultRun;
	const requestFile = env[DEPLOY_REQUEST_FILE_ENV] || DEFAULT_DEPLOY_REQUEST_FILE;
	const target = deployTarget(env);

	checkPending(requestFile);
	if (requestId && (target !== "omnislash" ||
		lstatSync(join(dirname(requestFile), "deploy-claims", requestId), { throwIfNoEntry: false }) ||
		lstatSync(join(dirname(requestFile), "deploy-results", requestId + ".json"), { throwIfNoEntry: false }))) {
		throw new ApiFault("refused", 409, "deployment identity unavailable");
	}
	let published = false;
	let reason: string;
	try {
		// `is-active` exits non-zero for every state but active, so its answer is stdout, not the code. A oneshot
		// is `activating` for its whole run; a second start would be swallowed, so say so rather than claim a kick.
		// OB-1926: and since it exits non-zero for `inactive` too, the code cannot tell a refusal from a hang. Only a run
		// that finished and printed a known state is an answer; a timeout, a spawn error or unknown output refuses.
		const checked = await run(["systemctl", "is-active", DEPLOY_UNIT]);
		const state = checked.stdout.trim();
		if (checked.timedOut) throw new Error(`systemctl is-active ${DEPLOY_UNIT} timed out after ${COMMAND_TIMEOUT_MS / 1000}s`);
		if (!UNIT_STATES.has(state)) throw new Error(`systemctl is-active ${DEPLOY_UNIT} gave no known state (${JSON.stringify(state)}${checked.stderr.trim() ? `, ${checked.stderr.trim()}` : ""})`);
		if ((requestId && state !== "inactive" && state !== "failed") || state === "activating" || state === "deactivating") {
			throw new ApiFault("refused", 409, "a live deploy is already running; run this again after it finishes (ob deploy status)");
		}
		writeRequest(requestFile, req);
		published = true;
		const started = await run(DEPLOY_START_ARGV);
		if (started.code === 0 && !(requestId && started.timedOut)) return { kicked: true, target, ...(sha === undefined ? {} : { sha }) };
		reason = started.stderr.trim() || `exit ${started.code}`;
	} catch (e) {
		if (e instanceof ApiFault && !(requestId && published)) throw e;
		reason = (e as Error).message;
	}
	// A queued job may already have recorded its decision. Never supersede it.
	if (requestId) throw new ApiFault("refused", 409, "deployment unresolved, investigate before further action");
	await recordLiveRefused({ list: () => listDeploys(store), record: (input) => recordDeploy(store, input), target });
	throw new ApiFault(
		"refused",
		409,
		`could not start ${DEPLOY_UNIT}: ${reason}. Recorded refused for ${target}. If the sudoers rule is missing, run the provision step on the API host; the last resort is ob deploy run --ssh`,
	);
}
