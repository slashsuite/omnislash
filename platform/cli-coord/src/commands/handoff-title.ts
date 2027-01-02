import { isDeepStrictEqual } from "node:util";
import type { HandoffCiInput } from "./handoff-ci.ts";

const repo = "slashsuite/omnislash";
const web = "https://github.com/" + repo;
const endpoint = "repos/" + repo + "/";
const jobUrl = /^https:\/\/github\.com\/slashsuite\/omnislash\/actions\/runs\/([1-9]\d*)\/job\/([1-9]\d*)$/;

type Fields = Record<string, unknown>;

function requireProof(ok: unknown): asserts ok {
  if (!ok) throw new Error("Incomplete title replacement evidence");
}

function fields(value: unknown): Fields {
  requireProof(value && typeof value === "object" && !Array.isArray(value));
  return value as Fields;
}

function id(value: unknown): number {
  requireProof(typeof value === "number" && Number.isSafeInteger(value) && value > 0);
  return value;
}

function timestamp(value: unknown): number {
  requireProof(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value));
  const ms = Date.parse(value);
  requireProof(new Date(ms).toISOString() === value.replace("Z", ".000Z"));
  return ms;
}

// One page only. Even a plausible total_count cannot excuse a pagination link.
function read(input: HandoffCiInput, path: string): unknown {
  const result = input.sh(["gh", "api", "--hostname", "github.com", "--include", endpoint + path], input.worktree, 30_000);
  requireProof(result.ok && result.out);
  const [, headers, body] = /^([\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(result.out) ?? [];
  requireProof(headers && body && /^HTTP\/\d(?:\.\d)? 200\b/.test(headers) && !/^link:/im.test(headers));
  return JSON.parse(body);
}

function candidate(row: Fields, workflow: string, conclusion: string) {
  requireProof(row.__typename === "CheckRun" && row.workflowName === workflow && row.status === "COMPLETED" && row.conclusion === conclusion);
  const match = typeof row.detailsUrl === "string" && jobUrl.exec(row.detailsUrl);
  requireProof(match);
  return { row, run: id(Number(match[1])), job: id(Number(match[2])), completed: timestamp(row.completedAt) };
}

/** Only the cancelled title can be reconciled. Any failed read or mismatch keeps the original refusal. */
export function titleReplacement(input: HandoffCiInput, pr: Fields, reread: () => unknown): string | null {
  try {
    const number = id(pr.number);
    const sha = input.headSha;
    requireProof(sha && /^[a-f0-9]{40}$/.test(sha) && pr.url === web + "/pull/" + number && pr.baseRefName === "main");
    requireProof(Array.isArray(pr.statusCheckRollup) && pr.statusCheckRollup.length < 100);
    const rows = pr.statusCheckRollup.map(fields);
    const titles = rows.filter(r => r.name === "title");
    const gates = rows.filter(r => r.name === "gate");
    requireProof((titles.length === 2 || titles.length === 3) && gates.length === 1);
    const cancelled = candidate(fields(titles.find(r => r.conclusion === "CANCELLED")), "pr-title", "CANCELLED");
    const successes = titles.filter(row => row !== cancelled.row).map(row => candidate(row, "pr-title", "SUCCESS"));
    const [passed, later] = successes.sort((a, b) => a.completed - b.completed);
    requireProof(passed);
    const gate = candidate(gates[0]!, "ci", "SUCCESS");
    const titleRuns = new Set([cancelled.run, ...successes.map(c => c.run)]);
    requireProof(titleRuns.size === titles.length && !titleRuns.has(gate.run));

    // A noncanonical link could alias a job already counted, even with a different name.
    const jobs = new Set<number>();
    for (const row of rows) {
      if (row.__typename === "StatusContext") {
        if (later) requireProof(row.context !== "title" && row.context !== "gate");
        continue;
      }
      requireProof(row.__typename === "CheckRun");
      const link = typeof row.detailsUrl === "string" && jobUrl.exec(row.detailsUrl);
      requireProof(link);
      const job = id(Number(link[2]));
      requireProof(!jobs.has(job));
      jobs.add(job);
      if (titles.includes(row)) continue;
      const run = id(Number(link[1]));
      requireProof(row.workflowName !== "pr-title" && !titleRuns.has(run));
    }
    const pull = fields(read(input, "pulls/" + number));
    requireProof(pull.mergeable === true && pull.merged === false && pull.mergeable_state !== "dirty");
    requireProof(pull.state === "open" && pull.html_url === pr.url);
    const repository = fields(fields(pull.base).repo);
    const repoId = id(repository.id);
    function sameRepo(value: unknown) {
      const r = fields(value);
      requireProof(r.full_name === repo && r.id === repoId);
    }
    function association(p: Fields) {
      const head = fields(p.head);
      const base = fields(p.base);
      requireProof(p.number === number && head.sha === sha && head.ref === input.branch && base.ref === "main");
      for (const r of [fields(head.repo), fields(base.repo)]) {
        requireProof(r.id === repoId && (r.full_name === undefined || r.full_name === repo));
      }
    }
    sameRepo(repository);
    sameRepo(fields(pull.head).repo);
    association(pull);
    function associated(value: unknown) {
      requireProof(Array.isArray(value) && value.length === 1);
      association(fields(value[0]));
    }

    const path = "actions/workflows/pr-title.yml/runs?event=pull_request&head_sha=" + sha + "&per_page=100";
    const history = fields(read(input, path));
    const runs = history.workflow_runs;
    requireProof(history.total_count === titles.length && Array.isArray(runs) && runs.length === titles.length);
    const [older, newer, last] = runs.map(fields).sort((a, b) => id(a.run_number) - id(b.run_number));
    requireProof(older && newer && id(newer.run_number) === id(older.run_number) + 1);
    requireProof(older.workflow_id === 440512187 && newer.workflow_id === older.workflow_id);
    const replacementStart = timestamp(newer.created_at);
    requireProof(timestamp(older.created_at) < replacementStart && replacementStart < cancelled.completed && cancelled.completed < passed.completed);
    const suites = new Set<number>();
    function titleJob(run: number) {
      const page = fields(read(input, "actions/runs/" + run + "/jobs?filter=all&per_page=100"));
      requireProof(page.total_count === 1 && Array.isArray(page.jobs) && page.jobs.length === 1);
      return fields(page.jobs[0]);
    }
    function verify(c: ReturnType<typeof candidate>, run: Fields) {
      const { row } = c;
      const conclusion = String(row.conclusion).toLowerCase();
      function outcome(record: Fields) {
        requireProof(record.head_sha === sha && record.status === "completed" && record.conclusion === conclusion);
      }
      outcome(run);
      requireProof(run.id === c.run && run.event === "pull_request" && run.run_attempt === 1 && run.head_branch === input.branch);
      if (later && c !== gate) requireProof(run.html_url === web + "/actions/runs/" + c.run);
      requireProof(run.name === row.workflowName && run.path === ".github/workflows/" + row.workflowName + ".yml");
      sameRepo(run.repository);
      sameRepo(run.head_repository);
      associated(run.pull_requests);
      suites.add(id(run.check_suite_id));
      const job = c === gate ? fields(read(input, "actions/jobs/" + gate.job)) : titleJob(c.run);
      outcome(job);
      requireProof(job.id === c.job && job.run_id === c.run && job.run_attempt === 1 && job.name === row.name);
      requireProof(job.head_branch === input.branch && job.workflow_name === row.workflowName && job.html_url === row.detailsUrl);
      const checkPath = "check-runs/" + c.job;
      requireProof(job.check_run_url === "https://api.github.com/" + endpoint + checkPath);
      const check = fields(read(input, checkPath));
      outcome(check);
      requireProof(check.id === c.job && check.name === row.name && check.details_url === row.detailsUrl);
      requireProof(check.started_at === row.startedAt);
      if (later && c !== gate) requireProof(job.started_at === check.started_at);
      const created = timestamp(run.created_at);
      for (const record of [job, check]) {
        const start = timestamp(record.started_at);
        requireProof(created <= start && start <= c.completed && record.completed_at === row.completedAt);
      }
      requireProof(fields(check.check_suite).id === run.check_suite_id && fields(check.app).id === 15368);
      associated(check.pull_requests);
      return fields(check.output).annotations_count;
    }
    const count = verify(cancelled, older);
    verify(passed, newer);
    if (later) {
      requireProof(last && last.workflow_id === older.workflow_id && id(last.run_number) === id(newer.run_number) + 1);
      requireProof(timestamp(last.created_at) > passed.completed);
      verify(later, last);
    }
    const gateRun = fields(read(input, "actions/runs/" + gate.run));
    requireProof(id(gateRun.workflow_id) !== older.workflow_id);
    verify(gate, gateRun);
    requireProof(suites.size === titles.length + 1);
    const annotations = read(input, "check-runs/" + cancelled.job + "/annotations?per_page=100");
    requireProof(Array.isArray(annotations) && annotations.length === count && (count === 1 || count === 2));
    const messages = annotations.map(fields).map(a => {
      requireProof(a.path === ".github" && a.annotation_level === "failure");
      return a.message;
    });
    requireProof(messages.includes(`Canceling since a higher priority waiting request for pr-title-${number} exists`));
    requireProof(count === 1 || messages.includes("A task was canceled.") || messages.includes("The operation was canceled."));

    requireProof(isDeepStrictEqual(read(input, "pulls/" + number), pull));
    requireProof(isDeepStrictEqual(reread(), [pr]) && isDeepStrictEqual(read(input, path), history));
    return `cancelled ${cancelled.run}/${cancelled.job} superseded by ${passed.run}/${passed.job}` +
      (later ? `, later success ${later.run}/${later.job}` : "");
  } catch {
    return null;
  }
}
