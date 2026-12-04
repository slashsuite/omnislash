// A command plugin calls its own API routes and prints through ob's output queue, driven through runCli
// with a fake transport and a fake download, so the real plugin path and the exit code are covered.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiRequest } from "../src/api/client.ts";
import { OB_API_AUTH_HEADER } from "../src/api/contract.ts";
import { flushStdout } from "../src/output.ts";
import { migratedDbPath, runCli } from "./helpers.ts";
import { ECHO_SECRET } from "./fixtures/plugins/api-echo/plugin.ts";

/** runCli captures console.log; printRaw writes through process.stdout and ob's queue, so catch that too. */
async function runCapturingRaw(args: string[], deps: Parameters<typeof runCli>[2]) {
  const raw: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    raw.push(String(chunk));
    const cb = rest.find((a) => typeof a === "function") as (() => void) | undefined;
    cb?.();
    return true;
  }) as typeof process.stdout.write;
  try {
    const r = await runCli(migratedDbPath(), args, deps);
    await flushStdout();
    return { ...r, raw: raw.join("") };
  } finally {
    process.stdout.write = orig;
  }
}

const PLUGIN = join(import.meta.dir, "fixtures", "plugins", "api-echo", "plugin.ts");

const prevFile = process.env.OB_PLUGINS_FILE;
afterEach(() => {
  if (prevFile === undefined) delete process.env.OB_PLUGINS_FILE;
  else process.env.OB_PLUGINS_FILE = prevFile;
});

function usePlugin(): string {
  const dir = mkdtempSync(join(tmpdir(), "ob-plugin-api-"));
  const file = join(dir, "plugins.json");
  writeFileSync(file, JSON.stringify({ plugins: [PLUGIN] }));
  process.env.OB_PLUGINS_FILE = file;
  return dir;
}

describe("plugin-api: a plugin calls its own routes and prints like a core command", () => {
  test("apiRequest sends the method, route, body and auth header and returns the parsed JSON", async () => {
    usePlugin();
    const requests: ApiRequest[] = [];
    const api = {
      base: "https://ob.invalid",
      token: "test-token",
      transport: async (req: ApiRequest) => {
        requests.push(req);
        return { status: 200, body: JSON.stringify({ id: 42 }) };
      },
    };
    const r = await runCapturingRaw(["echo-request"], { api });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.raw).toContain("echo-request id 42\n");
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.url.startsWith("https://ob.invalid")).toBe(true);
    expect(req.url.endsWith("/echo/items?tag=x")).toBe(true);
    expect(JSON.parse(req.body!)).toEqual({ name: "one" });
    expect(req.headers[OB_API_AUTH_HEADER]).toBe("Bearer test-token");
  });

  test("apiDownload writes the bytes to dest and returns their count", async () => {
    const dir = usePlugin();
    const dest = join(dir, "out.bin");
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 10]);
    const downloads: ApiRequest[] = [];
    const api = {
      base: "https://ob.invalid",
      token: "test-token",
      transport: async () => {
        throw new Error("the text transport was called");
      },
      download: async (req: ApiRequest) => {
        downloads.push(req);
        return new Response(bytes);
      },
    };
    const r = await runCapturingRaw(["echo-download", "--dest", dest], { api });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.raw).toContain(`echo-download ${bytes.length} bytes`);
    expect(new Uint8Array(readFileSync(dest))).toEqual(bytes);
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.method).toBe("GET");
    expect(downloads[0]!.url.endsWith("/echo/file")).toBe(true);
    expect(downloads[0]!.headers[OB_API_AUTH_HEADER]).toBe("Bearer test-token");
  });

  test("apiRequest passes redact through: a declared value is scrubbed from the error the server echoes", async () => {
    usePlugin();
    const api = {
      base: "https://ob.invalid",
      token: "test-token",
      transport: async (req: ApiRequest) => ({
        status: 500,
        body: JSON.stringify({ error: "internal", message: `could not store ${JSON.parse(req.body!).value}` }),
      }),
    };
    const r = await runCli(migratedDbPath(), ["echo-secret"], { api });
    expect(r.code).toBe(1);
    expect(r.err).toContain("could not store <redacted>");
    expect(r.err).not.toContain(ECHO_SECRET);
  });

  test("a 400 wrapped in usageOn400 exits 2", async () => {
    usePlugin();
    const api = {
      base: "https://ob.invalid",
      token: "test-token",
      transport: async () => ({ status: 400, body: JSON.stringify({ error: "invalid_request", message: "bad echo" }) }),
    };
    const r = await runCli(migratedDbPath(), ["echo-usage"], { api });
    expect(r.code).toBe(2);
    expect(r.err).toContain("bad echo");
  });
});
