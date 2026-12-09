import { describe, expect, test } from "bun:test";
import { HEADLESS_MODEL, headlessRunArgv } from "../../../apps/cli/src/headless-run.ts";
import { DEFAULTS } from "../../../apps/cli/src/settings.ts";

describe("headlessRunArgv — the shared claude -p runner", () => {
  test("argv is claude -p --model claude-haiku-5-5 --restricted with no tools", () => {
    const argv = headlessRunArgv({});
    expect(argv.slice(0, 4)).toEqual(["claude", "-p", "--model", "claude-haiku-5-5"]);
    expect(argv).toContain("--restricted");
    expect(argv).toContain("--strict-mcp-config");
    expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(argv[argv.indexOf("--permission-prompts") + 1]).toBe("none");
    expect(argv[argv.indexOf("--tools") + 1]).toBe("");
    expect(argv).not.toContain("--allowedTools");
  });

  test("setting default headless_model is claude-haiku-5-5", () => {
    expect(DEFAULTS.headless_model).toBe(HEADLESS_MODEL);
    expect(HEADLESS_MODEL).toBe("claude-haiku-5-5");
    expect(DEFAULTS).not.toHaveProperty("opencode_headless_model");
  });

  test("an empty model falls back to claude-haiku-5-5", () => {
    const argv = headlessRunArgv({ model: "  " });
    expect(argv[argv.indexOf("--model") + 1]).toBe("claude-haiku-5-5");
  });

  test("vision argv grants only Read", () => {
    const argv = headlessRunArgv({ tools: ["Read"] });
    expect(argv[argv.indexOf("--tools") + 1]).toBe("Read");
    expect(argv[argv.indexOf("--allowedTools") + 1]).toBe("Read");
  });
});
