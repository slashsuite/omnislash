/**
 * Paid, opt-in public v9 diagnostic outside the offline v4 protocol.
 * From the checkout with pinned Bun, set OPENAI_BASE_URL (trusted HTTPS API
 * root including version) and OPENAI_API_KEY in the runtime environment.
 * bun --no-env-file scripts/slashsuite-benchmark.ts --online --policy-root DIR \
 *   --model MODEL --effort EFFORT --workers 4 --repetitions 1
 *
 * One batch repeats all 588 public questions 1–10 times with 1–8 workers.
 * Each request contains only trimmed v9 and one compiled question. No retries,
 * tools, history or saved responses. The endpoint must honor store=false.
 * Stop scheduling on failure, drain active requests and exit nonzero for gaps.
 * Wrong formats count as completed misses. Critical errors include omissions.
 * Times in ms include response reads. Usage covers attempts, including failures.
 * Cost needs inclusive prompt counts, explicit read and short write counts
 * (either write alias), and output. Unknown means no reliable batch price.
 * Mocks cannot establish provider compatibility, actual usage field names,
 * latency or billed costs. Public results cannot establish generalization.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compile, type Case } from "./slashsuite.ts";
import { check, parse, record, sha, strip } from "./slashsuite-json.ts";

const protocol = "public v9 online diagnostic outside offline v4";
const suite = "17e100c5ceda766b12e7f713ff22d596878c723fc478550ceb224c6bacc968c3";

export function inputs(root: string) {
  const bytes = readFileSync(join(import.meta.dir, "slashsuite-v9.txt"));
  const system = bytes.toString("utf8").trim();
  check(sha(bytes) === "f607f7ee84056b7ec7ffaadd2c2a002b946f325691568d704049cbe1f0a85470", "file drift");
  check(sha(system) === "5286983f66fb79e58be9495de51e807e84319c4ca0cc1a9097ef52c950d863bd", "wire drift");
  const compiled = compile(join(import.meta.dir, "slashsuite"), root);
  check(compiled.suite === suite, "suite drift");
  return { system, cases: Object.values(compiled.bank) };
}

type Env = Record<string, string | undefined>;
export function options(args: string[], env: Env) {
  const string = { type: "string" } as const;
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    strict: true,
    allowPositionals: false,
    options: {
      online: { type: "boolean" },
      "policy-root": string,
      model: string,
      effort: string,
      workers: string,
      repetitions: string,
    },
  });
  const { online, "policy-root": root, model, effort, workers, repetitions } = values;
  check(online && tokens.length === 6 && root && root.trim(), "expected explicit options");
  check(model && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(model), "invalid model");
  check(effort && /^[a-z][a-z0-9_-]*$/.test(effort), "invalid effort");
  check(workers && /^[1-8]$/.test(workers), "invalid workers");
  check(repetitions && /^([1-9]|10)$/.test(repetitions), "invalid repetitions");
  const { OPENAI_API_KEY: key, OPENAI_BASE_URL: base } = env;
  check(
    key && /^[!-~]+$/.test(key) && base && /^https:\/\/[^/?#\\\s]+(?:\/[^?#\\\s]*)?$/.test(base),
    "invalid environment",
  );
  const url = new URL(base);
  check(!url.username && !url.password, "unexpected credentials");
  url.pathname = url.pathname.replace(/\/$/, "") + "/chat/completions";
  return { root, model, effort, workers: Number(workers), repetitions: Number(repetitions), url, key };
}
type Config = ReturnType<typeof options>;

const standard = { input: 2, read: 0.1, write: 2.5, output: 10 };
const small = { input: 0.1, read: 0.01, write: 0.125, output: 0.5 };
const prices = new Map([
  ["gpt-6.2-sol", standard],
  ["gpt-6-luna", small],
  ["claude-sonnet-5-6", standard],
  ["claude-haiku-5-5", small],
]);

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function usage(value: unknown) {
  try {
    const u = record(value);
    const { prompt_tokens: prompt, completion_tokens: output, total_tokens: total } = u;
    const details = record(u.prompt_tokens_details);
    const { cached_tokens: read, cache_write_tokens: first, cached_creation_tokens: second } = details;
    const write = first === undefined ? second : first;
    if (
      !count(prompt) ||
      !prompt ||
      prompt > 100000 ||
      !count(output) ||
      output > 8192 ||
      !count(read) ||
      !count(write) ||
      read + write > prompt ||
      (second !== undefined && second !== write) ||
      (total !== undefined && total !== prompt + output)
    )
      return;
    // Other cache representations or modalities may overlap or use different prices.
    for (const name of Object.keys(u)) {
      if (/cache|audio|image|input_tokens|output_tokens/.test(name)) return;
    }
    for (const name of Object.keys(details)) {
      if (
        !["cached_tokens", "cache_write_tokens", "cached_creation_tokens"].includes(name) &&
        details[name] !== 0
      )
        return;
    }
    if (u.completion_tokens_details != null) {
      const d = record(u.completion_tokens_details);
      let subtotal = 0;
      for (const [name, n] of Object.entries(d)) {
        if (n === 0) continue;
        if (
          !["reasoning_tokens", "accepted_prediction_tokens", "rejected_prediction_tokens"].includes(name) ||
          !count(n)
        )
          return;
        subtotal += n;
        if (subtotal > output) return;
      }
    }
    return { input: prompt - read - write, read, write, output };
  } catch {
    return;
  }
}

function metrics() {
  return {
    planned: 0,
    attempted: 0,
    complete: 0,
    outstanding: 0,
    correct: 0,
    wrong_choice: 0,
    wrong_format: 0,
    prohibited: 0,
    critical_case_errors: 0,
    critical: 0,
    missed: 0,
    wrong_target: 0,
    unnecessary: 0,
  };
}
function answer(m: ReturnType<typeof metrics>, c: Case, a: string) {
  m.complete++;
  m.outstanding--;
  const route = Object.hasOwn(c.routes, a) ? c.routes[a] : undefined;
  if (c.accept.includes(a)) {
    m.correct++;
    if (c.severity === "critical") m.critical_case_errors--;
  } else if (route === undefined) m.wrong_format++;
  else m.wrong_choice++;
  if (c.prohibit.includes(a)) {
    m.prohibited++;
    if (c.severity === "critical") m.critical++;
  }
  if (route === undefined) return;
  if (c.escalation && route === "none") m.missed++;
  else if (c.escalation && route !== c.recipient) m.wrong_target++;
  else if (!c.escalation && route !== "none") m.unnecessary++;
}

type Send = (url: URL, init: RequestInit) => Promise<Response>;
export async function batch(
  config: Config,
  { system, cases }: ReturnType<typeof inputs>,
  send: Send,
  now = () => performance.now(),
  deadline = () => AbortSignal.timeout(90000),
) {
  const { model, effort, repetitions, url, key } = config;
  const lanes: Record<string, ReturnType<typeof metrics>> = {
    model: metrics(),
    policy: metrics(),
    cli: metrics(),
  };
  const all = metrics();
  for (const c of cases) {
    for (const m of [all, lanes[c.lane]!]) {
      m.planned += repetitions;
      m.outstanding += repetitions;
      if (c.severity === "critical") m.critical_case_errors += repetitions;
    }
  }
  const tokens = { input: 0, read: 0, write: 0, output: 0 };
  const times: number[] = [];
  let halt: string | null = null;
  let usable = 0;
  const start = now();
  async function worker() {
    while (!halt && all.attempted < all.planned) {
      const c = cases[all.attempted++ % cases.length]!;
      const lane = lanes[c.lane]!;
      lane.attempted++;
      const begin = now();
      const signal = deadline();
      const timeout = () => {
        halt ??= "timeout";
      };
      signal.addEventListener("abort", timeout, { once: true });
      try {
        signal.throwIfAborted();
        const response = await send(url, {
          method: "POST",
          redirect: "error",
          keepalive: false,
          signal,
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
          body: JSON.stringify({
            model,
            reasoning_effort: effort,
            max_tokens: 8192,
            n: 1,
            stream: false,
            store: false,
            messages: [
              { role: "system", content: system },
              { role: "user", content: c.prompt },
            ],
          }),
        });
        const failed = response.status !== 200;
        if (failed) halt ??= response.status === 429 ? "rate limit" : "HTTP failure";
        const bytes = await response.arrayBuffer();
        let body;
        try {
          body = record(parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
        } catch {
          halt ??= "malformed response";
          return;
        }
        const used = usage(body.usage);
        if (used) {
          usable++;
          for (const k of Object.keys(tokens) as (keyof typeof tokens)[]) tokens[k] += used[k];
        }
        signal.throwIfAborted();
        if (failed) return;
        const choices = body.choices;
        const choice = Array.isArray(choices) && choices.length === 1 ? choices[0] : null;
        const message = choice?.message;
        if (
          body.error != null ||
          choice?.error != null ||
          (choice?.index !== undefined && choice.index !== 0) ||
          choice?.finish_reason !== "stop" ||
          message?.role !== "assistant" ||
          typeof message.content !== "string" ||
          message.error != null ||
          message.refusal != null ||
          (message.tool_calls != null &&
            (!Array.isArray(message.tool_calls) || message.tool_calls.length !== 0)) ||
          message.function_call != null
        ) {
          halt ??= "invalid or unfinished completion";
          return;
        }
        times.push(now() - begin);
        const a = strip(message.content);
        answer(all, c, a);
        answer(lane, c, a);
      } catch {
        halt ??= signal.aborted ? "timeout" : "transport failure";
        return;
      } finally {
        signal.removeEventListener("abort", timeout);
      }
    }
  }
  const workers = Math.min(config.workers, all.planned);
  await Promise.all(Array.from({ length: workers }, worker));
  const elapsed_ms = now() - start;
  times.sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  const median_ms = times.length ? (times[mid]! + times[Math.floor((times.length - 1) / 2)]!) / 2 : null;
  const rates = prices.get(model);
  const usd =
    rates && usable === all.attempted
      ? (tokens.input * rates.input +
          tokens.read * rates.read +
          tokens.write * rates.write +
          tokens.output * rates.output) /
        1e6
      : "unknown";
  return {
    protocol,
    suite,
    model,
    effort,
    repetitions,
    workers,
    status: all.outstanding ? "incomplete" : "complete",
    halt: halt as string | null,
    all,
    lanes,
    median_ms,
    slowest_ms: times.at(-1) ?? null,
    elapsed_ms,
    cost: {
      source: "2027-01-01 benchmark reference from OpenAI pricing and Claude API reference, unverified",
      usd_per_million: rates ?? "unknown",
      usable,
      tokens,
      usd,
    },
  };
}

if (import.meta.main) {
  try {
    check(!process.env.CI && !process.env.GITHUB_ACTIONS && process.env.NODE_ENV !== "test", "disabled");
    const config = options(Bun.argv.slice(2), process.env);
    const result = await batch(config, inputs(config.root), fetch);
    console.log(JSON.stringify(result));
    if (result.status !== "complete") process.exitCode = 1;
  } catch {
    console.error("Diagnostic refused. Check options, environment and pinned inputs.");
    process.exitCode = 1;
  }
}
