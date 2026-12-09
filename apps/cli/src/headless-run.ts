import { homedir } from "node:os";
import { AppError } from "./errors.ts";

/** The model the server headless jobs run on (WhatsApp suggest, converse, describe). */
export const HEADLESS_MODEL = "claude-haiku-5-5";

export type HeadlessRunOpts = {
  prompt: string;
  model?: string;
  tools?: string[];
  cwd?: string;
  timeout?: number;
};

function resolveModel(model?: string): string {
  const t = (model ?? "").trim();
  return t || HEADLESS_MODEL;
}

/**
 * The `claude -p` argv for a headless job. The prompt never goes in argv (it is read from stdin).
 * `tools` is the only tool set the run may use, and each one is also pre-approved, because
 * `dontAsk` refuses anything not allowed. An empty list runs with no tools at all.
 */
export function headlessRunArgv(opts: { model?: string | undefined; tools?: string[] | undefined }): string[] {
  const tools = opts.tools ?? [];
  const argv = [
    "claude",
    "-p",
    "--model",
    resolveModel(opts.model),
    "--restricted",
    "--strict-mcp-config",
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--no-session-persistence",
    "--output-format",
    "text",
    "--tools",
    tools.join(","),
  ];
  if (tools.length > 0) argv.push("--allowedTools", tools.join(","));
  return argv;
}

export async function runHeadless(opts: HeadlessRunOpts): Promise<string> {
  // The prompt goes on stdin, never in argv: Linux caps one argv string at 128 KiB (MAX_ARG_STRLEN),
  // so a long day summary in argv failed to spawn with E2BIG.
  const proc = Bun.spawn(headlessRunArgv({ model: opts.model, tools: opts.tools }), {
    cwd: opts.cwd ?? homedir(),
    stdin: new Blob([opts.prompt]),
    stdout: "pipe",
    stderr: "pipe",
    ...(opts.timeout !== undefined && { timeout: opts.timeout }),
  });
  const out = (await new Response(proc.stdout).text()).trim();
  await proc.exited;
  if (proc.exitCode !== 0) {
    const err = (await new Response(proc.stderr).text()).trim();
    throw new AppError(
      `headless run exited ${proc.exitCode}${err ? `: ${err.slice(0, 200)}` : ""}`,
    );
  }
  return out;
}
