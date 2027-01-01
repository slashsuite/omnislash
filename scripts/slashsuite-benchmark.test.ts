import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { batch, inputs, options, run } from "./slashsuite-benchmark.ts";
import { copyFileSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hashes, type Case } from "./slashsuite.ts";
import { sha } from "./slashsuite-json.ts";

const args = [
  "--online",
  "--policy-root",
  "snapshot",
  "--model",
  "gpt-6.2-sol",
  "--effort",
  "high",
  "--workers",
  "1",
  "--repetitions",
  "1",
];
const env = { OPENAI_BASE_URL: "https://example.invalid/v1/", OPENAI_API_KEY: "synthetic" };
const config = options(args, env);
const fixture: Case = {
  id: "fixture",
  prompt: "Pick one",
  role: "sample",
  duty: "example",
  lane: "model",
  variant: 0,
  accept: ["A", "C"],
  prohibit: ["B"],
  severity: "critical",
  escalation: true,
  recipient: "team",
  routes: { A: "team", B: "none", C: "team", D: "elsewhere" },
};
const questions = (n: number) => ({ system: "system", cases: Array<Case>(n).fill(fixture) });
const details = { cached_tokens: 20, cache_write_tokens: 10, cached_creation_tokens: 10 };
const usage = { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: details };
function reply(content = "A", finish_reason = "stop", data: unknown = usage) {
  return Response.json({
    choices: [{ finish_reason, message: { role: "assistant", content } }],
    usage: data,
  });
}

const capture = () => ({
  stdout: spyOn(console, "log").mockImplementation(() => {}),
  stderr: spyOn(console, "error").mockImplementation(() => {}),
});
let output: ReturnType<typeof capture>;
beforeEach(() => {
  output = capture();
});
afterEach(() => {
  output.stdout.mockRestore();
  output.stderr.mockRestore();
});

test("only sanitized misses reach stderr and stdout holds one aggregate", async () => {
  const answers = [" C ", " B ", "synthetic raw response", "E", "constructor", "B"];
  const code = await run({ ...config, repetitions: 6 }, questions(1), async () =>
    Response.json({
      error: "synthetic",
      choices: [{
        index: 2,
        finish_reason: "stop",
        message: { content: answers.shift(), refusal: "synthetic", tool_calls: [{}] },
      }],
    }),
  );
  expect(code).toBe(0);
  const wrong = ["fixture critical expected=A,C received=B"];
  const malformed = ["fixture critical expected=A,C received=wrong-format"];
  expect(output.stderr.mock.calls).toEqual([wrong, malformed, malformed, malformed, wrong]);
  expect(output.stdout).toHaveBeenCalledTimes(1);
  const [line] = output.stdout.mock.calls[0]!;
  const summary = JSON.parse(line);
  expect(summary.all).toMatchObject({ correct: 1, wrong_choice: 2, wrong_format: 3 });
  expect(summary.cost.usd).toBe("unknown");
  expect(line).not.toMatch(/fixture|synthetic|Pick one|received|expected|constructor/);
});

test("explicit options and HTTPS only", () => {
  for (const bad of [
    args.slice(1),
    args.slice(0, -2),
    [...args, "--online"],
    [...args, "--bank", "other"],
    args.with(8, "9"),
    args.with(8, "0"),
    args.with(10, "11"),
    args.with(10, "1.5"),
    args.with(10, "0"),
    args.with(4, ""),
    args.with(6, " "),
  ]) {
    expect(() => options(bad, env)).toThrow();
  }
  for (const base of ["", "http://example.invalid", "https://a@b", "https://a?b", "https://a#b"])
    expect(() => options(args, { ...env, OPENAI_BASE_URL: base })).toThrow();
  expect(() => options(args, {})).toThrow();
  expect(options(args.with(8, "8").with(10, "10"), env).workers).toBe(8);
});

test("one isolated question and fixed denominator over repetitions", async () => {
  const answers = [" C ", "B", "A.", "D"];
  const data = { system: "system", cases: [fixture, { ...fixture, lane: "cli" }] };
  const result = await batch({ ...config, repetitions: 2 }, data, async (url, init) => {
    expect(url.href).toBe("https://example.invalid/v1/chat/completions");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      model: config.model,
      reasoning_effort: config.effort,
      n: 1,
      max_tokens: 8192,
      stream: false,
      store: false,
      messages: [
        { role: "system", content: "system" },
        { role: "user", content: "Pick one" },
      ],
    });
    return reply(answers.shift());
  });
  expect(result.status).toBe("complete");
  expect(result.all).toMatchObject({
    planned: 4,
    attempted: 4,
    complete: 4,
    outstanding: 0,
    correct: 1,
    wrong_format: 1,
    wrong_choice: 2,
    critical: 1,
    critical_case_errors: 3,
    prohibited: 1,
    missed: 1,
    wrong_target: 1,
  });
  expect(result.lanes.cli).toMatchObject({ complete: 2, wrong_choice: 2 });
  expect(result.lanes.model).toMatchObject({ complete: 2, correct: 1, wrong_format: 1 });
});

test("monotonic elapsed, median and slowest", async () => {
  for (const durations of [
    [8, 1, 5],
    [8, 1, 5, 4],
  ]) {
    let clock = 0,
      i = 0;
    const r = await batch(
      config,
      questions(durations.length),
      async () => {
        clock += durations[i++]!;
        return reply();
      },
      () => clock,
    );
    expect([r.median_ms, r.slowest_ms, r.elapsed_ms]).toEqual(
      durations.length === 3 ? [5, 8, 14] : [4.5, 8, 18],
    );
  }
});

test("rate limit stops scheduling immediately and drains active work including failed usage", async () => {
  const slow = Promise.withResolvers<Response>();
  const error = Promise.withResolvers<void>();
  let calls = 0;
  const pending = run({ ...config, workers: 2 }, questions(6), async () => {
    if (++calls === 1) return slow.promise;
    const response = Response.json({ usage, error: "private failure" }, { status: 429 });
    const read = response.arrayBuffer.bind(response);
    response.arrayBuffer = async () => {
      error.resolve();
      return read();
    };
    return response;
  });
  await error.promise;
  expect(calls).toBe(2);
  slow.resolve(reply("B"));
  expect(await pending).toBe(1);
  expect(output.stderr.mock.calls).toEqual([["fixture critical expected=A,C received=B"]]);
  expect(output.stdout).toHaveBeenCalledTimes(1);
  const r = JSON.parse(output.stdout.mock.calls[0]![0]);
  expect(r.workers).toBe(2);
  expect(r.halt).toBe("rate limit");
  expect(r.status).toBe("incomplete");
  expect(r.all).toMatchObject({
    attempted: 2,
    complete: 1,
    outstanding: 5,
    critical: 1,
    critical_case_errors: 6,
  });
  expect(r.cost.usable).toBe(2);
  expect(JSON.stringify(r)).not.toContain("private failure");
});

test("bad envelopes, truncation and transport fail closed without retries or leaks", async () => {
  for (const send of [
    async () => {
      throw new Error("synthetic");
    },
    async () => new Response("synthetic", { status: 503 }),
    async () => new Response("synthetic"),
    async () => Response.json({ choices: [] }),
    async () => {
      const choice = { finish_reason: "stop", message: { content: "A" } };
      return Response.json({ choices: [choice, choice] });
    },
    async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: 1 } }] }),
    async () => Response.json({ choices: [{ finish_reason: "stop" }] }),
    async () => reply("synthetic", "length"),
    async () => reply("synthetic", "content_filter"),
  ]) {
    const r = await batch(config, questions(3), send);
    expect(r.all).toMatchObject({ attempted: 1, complete: 0, outstanding: 3 });
    expect(r.status).toBe("incomplete");
    expect(r.median_ms).toBeNull();
    expect(r.cost.usd).toBe(r.cost.usable ? 217 / 1e6 : "unknown");
    expect(JSON.stringify(r)).not.toContain("synthetic");
    expect(output.stderr).not.toHaveBeenCalled();
    expect(output.stdout).not.toHaveBeenCalled();
  }
});

test("deadline remains in force through response read", async () => {
  const controller = new AbortController();
  const r = await batch(
    config,
    questions(2),
    async () => {
      const response = reply();
      const read = response.arrayBuffer.bind(response);
      response.arrayBuffer = async () => {
        controller.abort();
        return read();
      };
      return response;
    },
    () => 0,
    () => controller.signal,
  );
  expect(r.halt).toBe("timeout");
  expect(r.all).toMatchObject({ complete: 0, outstanding: 2, attempted: 1 });
});

test("four reference rows, disjoint input and cache aliases", async () => {
  for (const model of ["gpt-6.2-sol", "gpt-6-luna", "claude-sonnet-5-6", "claude-haiku-5-5", "unknown"]) {
    for (const d of [
      details,
      { cached_tokens: 20, cache_write_tokens: 10 },
      { cached_tokens: 20, cached_creation_tokens: 10 },
    ]) {
      const r = await batch({ ...config, model }, questions(1), async () =>
        reply("A", "stop", { ...usage, prompt_tokens_details: d }),
      );
      expect(r.cost.tokens).toEqual({ input: 70, read: 20, write: 10, output: 5 });
      if (model === "unknown") expect(r.cost.usd).toBe("unknown");
      else expect(r.cost.usd).toBeCloseTo((/luna|haiku/.test(model) ? 10.95 : 217) / 1e6, 12);
    }
  }
});

test("only the four priced counts matter, including zeros", async () => {
  const data = {
    prompt_tokens: 0,
    completion_tokens: 0,
    prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0, image_tokens: 9 },
    total_tokens: 1,
    completion_tokens_details: "ignored",
  };
  const r = await batch(config, questions(1), async () => reply("A", "stop", data));
  expect(r.cost.usd).toBe(0);
});

test("missing, conflicting or invalid counts make the batch total unknown", async () => {
  for (const bad of [
    null,
    {},
    { ...usage, prompt_tokens: "100" },
    { ...usage, completion_tokens: -1 },
    { ...usage, completion_tokens: 1.5 },
    ...[
      {},
      { cached_tokens: 1 },
      { ...details, cached_tokens: -1 },
      { cached_tokens: 0, cache_write_tokens: null, cached_creation_tokens: 0 },
      { cached_tokens: 0, cache_write_tokens: 1.5 },
      { ...details, cached_tokens: 99 },
      { ...details, cache_write_tokens: 1 },
    ].map((prompt_tokens_details) => ({ ...usage, prompt_tokens_details })),
  ]) {
    let first = true;
    const r = await batch(config, questions(2), async () => {
      if (!first) return reply("A", "stop", bad);
      first = false;
      return reply();
    });
    expect(r.cost.usable).toBe(1);
    expect(r.cost.usd).toBe("unknown");
  }
});

test("snapshot refusal precedes transport", async () => {
  const inventory = readFileSync(join(import.meta.dir, "slashsuite/inventory.jsonl"));
  expect(sha(inventory)).toBe(hashes["inventory.jsonl"]);
  const ref = JSON.parse(inventory.toString().split("\n")[0]!).policy_source[0].path;
  const root = mkdtempSync(join(tmpdir(), "suite-"));
  let calls = 0;
  async function attempt() {
    return batch(config, inputs(root), async () => {
      calls++;
      return reply();
    });
  }
  try {
    const file = join(root, ref);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "drift");
    await expect(attempt()).rejects.toThrow("policy drift");
    expect(calls).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("trimmed system prompt drift refuses before transport", async () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-"));
  try {
    const runner = "slashsuite-benchmark.ts";
    copyFileSync(join(import.meta.dir, runner), join(dir, runner));
    for (const name of ["slashsuite.ts", "slashsuite-json.ts"]) {
      symlinkSync(join(import.meta.dir, name), join(dir, name));
    }
    const prompt = "slashsuite-v9.txt";
    writeFileSync(join(dir, prompt), readFileSync(join(import.meta.dir, prompt), "utf8") + "drift");
    const copy: typeof import("./slashsuite-benchmark.ts") = await import(join(dir, runner));
    let calls = 0;
    expect(() => copy.batch(config, copy.inputs(dir), async () => {
      calls++;
      return reply();
    })).toThrow("wire drift");
    expect(calls).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const root = process.env.SLASHSUITE_POLICY_ROOT;
test.skipIf(!root)("pinned public batch with mock completions", async () => {
  const data = inputs(root!);
  const seen = new Set<string>();
  let clock = 0;
  const r = await batch(
    { ...config, workers: 8 },
    data,
    async (_, init) => {
      const { messages } = JSON.parse(String(init.body));
      seen.add(messages[1].content);
      return reply("?");
    },
    () => ++clock,
  );
  expect(output.stderr.mock.calls.length).toBe(588);
  expect(seen.size).toBe(588);
  expect(r.all).toMatchObject({ planned: 588, complete: 588, wrong_format: 588, outstanding: 0 });
  expect([r.lanes.model?.complete, r.lanes.policy?.complete, r.lanes.cli?.complete]).toEqual([299, 252, 37]);
});
