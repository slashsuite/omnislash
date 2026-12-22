// bun e2e/compare.ts --store <sqlite file> --release <initiative>/<release> --as <email> --out <folder> [--only list,scoping-checks] [--no-build]
// Store copies and private captures stay outside the repo. Comparison uses a free port.
// Set OB_DASHBOARD_E2E_PORT for a parallel Playwright worktree (default 5197).
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Browser } from "@playwright/test";
import { setConfig } from "../../cli/src/config.ts";
import { openDb } from "../../cli/src/db.ts";
import { sqliteStoreFor, type Store } from "../../cli/src/db/store.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { sections } from "../src/components/jasper/ScopingPage.tsx";
import { registers } from "../src/components/jasper/ScopingRegisters.tsx";
import { serveStore } from "./serve-store.ts";
import { cliEnv } from "./world.ts";

function routes(release: string): Record<string, string> {
  const root = "/projects/releases/" + release.split("/").map(encodeURIComponent).join("/");
  return {
    list: "/projects", "test-list": "/projects/test",
    "my-work": "/projects/my-work", "test-my-work": "/projects/test/my-work",
    steering: "/projects/steering", "test-steering": "/projects/test/steering",
    request: "/projects/requests/new",
    overview: root, intake: root + "/intake", gate: root + "/gate",
    activity: root + "/activity", "current-process": root + "/current-process",
    ...Object.fromEntries(sections.map(key => ["scoping-" + key, root + "/scoping?section=" + key])),
    ...Object.fromEntries(registers.filter(key => key !== "readiness")
      .map(key => ["scoping-" + key, root + "/scoping?register=" + key])),
  };
}

function outsideRepo(path: string) {
  let parent = resolve(path);
  while (!existsSync(parent)) parent = dirname(parent);
  for (let dir = realpathSync(parent); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) throw new Error("Store copies and --out must be outside the git worktree");
    if (dir === dirname(dir)) break;
  }
}

export function checkPaths(store: string, out: string) {
  if (!statSync(store, { throwIfNoEntry: false })?.isFile()) throw new Error("--store must be an existing file");
  outsideRepo(out);
  if (existsSync(out) && readdirSync(out).length) throw new Error("--out must be empty or absent");
}

export async function sessions(store: Store, email: string) {
  const people = await store.q.select().from(store.t.signinPerson);
  const person = people.find(row => row.email === email.toLowerCase());
  if (!person) throw new Error("--as must identify an existing sign-in person");
  const domain = person.hd;
  const pm = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  await setConfig(store, "jasper_signin_domain", domain);
  await createSigninSession(store, person, pm);
  await createSigninSession(store, {
    google_sub: crypto.randomUUID(), email: "viewer@example.test", name: "Viewer", hd: domain,
  }, viewer);
  return { domain, tokens: { pm, viewer } };
}

// Executed in the page. Look for horizontal spill, including text extending past its parent.
function measure(viewportWidth: number) {
  const root = document.documentElement;
  const text = document.body.innerText;
  const small: string[] = [];
  const cut: string[] = [];
  const outside: string[] = [];
  const controls: string[] = [];
  const visible = (el: Element) => !el.closest(".sr-only") && el.checkVisibility({ visibilityProperty: true });
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  nodes: for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    const value = node.textContent?.trim();
    if (!el || !value || !visible(el)) continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    let clipped = false;
    for (let box: HTMLElement | null = el; box; box = box.parentElement) {
      const style = getComputedStyle(box);
      const bounds = box.getBoundingClientRect();
      if (bounds.width <= 1 && style.overflowX === "hidden") continue nodes;
      if (["hidden", "clip"].includes(style.overflowX) && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1))
        clipped = true;
      if (["hidden", "clip"].includes(style.overflowY) && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1))
        clipped = true;
    }
    if (clipped) cut.push(value);
    if (parseFloat(getComputedStyle(el).fontSize) < 14) small.push(value);
    if (rect.left < -1 || rect.right > viewportWidth + 1) outside.push(value);
  }
  if (viewportWidth === 390) {
    for (const el of document.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[role=button],[role=tab]")) {
      const { width, height } = el.getBoundingClientRect();
      if (width && height && visible(el) && (width < 44 || height < 44))
        controls.push(el.getAttribute("aria-label") || el.innerText || el.tagName);
    }
  }
  const heading = document.querySelector("h1");
  // The list groups its heading and view toggle in a row above the counts.
  const header = heading?.closest("header") ??
    (heading?.parentElement?.nextElementSibling?.matches("[data-counts]") ? heading.parentElement : heading);
  return {
    text, width: root.scrollWidth, height: root.scrollHeight,
    contentTop: header?.nextElementSibling?.getBoundingClientRect().top ?? null,
    small, cut, outside, controls, raw: text.match(/undefined|NaN|\[object|person:\d+/g) ?? [],
  };
}

type Job = { name: string; path: string; session: string; width: number; height: number };

async function capture(browser: Browser, url: string, out: string, job: Job, token: string) {
  const { name, path, session, width, height } = job;
  const id = `${name}-${session}-${width}`;
  let status: number | null = null;
  let finalPath = path;
  const errors: string[] = [];
  const responses: string[] = [];
  try {
    await using cleanup = new AsyncDisposableStack();
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
    cleanup.defer(() => context.close());
    await context.addCookies([{ name: "jasper_session", value: token, url, httpOnly: true }]);
    const page = await context.newPage();
    page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", res => { if (res.status() >= 400) responses.push(res.status() + " " + res.url()); });
    const response = await page.goto(url + path, { waitUntil: "domcontentloaded" });
    status = response?.status() ?? null;
    finalPath = page.url().slice(url.length);
    const deadline = performance.now() + 8000;
    await page.locator("html[data-hydrated]").waitFor({ state: "attached", timeout: 8000 });
    try {
      await page.waitForLoadState("networkidle", { timeout: Math.max(1, deadline - performance.now()) });
    } catch (error) {
      if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
      errors.push("Network still active after 8 seconds");
    }
    const { text, ...metrics } = await page.evaluate(measure, width);
    const file = join(out, id);
    await page.screenshot({ path: file + ".png" });
    await page.screenshot({ path: file + "-full.png", fullPage: true });
    await Bun.write(file + ".txt", text);
    finalPath = page.url().slice(url.length);
    console.log(id, status, finalPath);
    return { id, status, finalPath, ...metrics, errors, responses };
  } catch (error) {
    console.error(id, "capture failed");
    return { id, status, finalPath, failure: String(error).replaceAll(token, "[redacted]"), errors, responses };
  }
}

async function main() {
  const { values: args } = parseArgs({ args: Bun.argv.slice(2), options: {
    store: { type: "string" }, release: { type: "string" }, as: { type: "string" },
    out: { type: "string" }, only: { type: "string" }, "no-build": { type: "boolean" },
  } });
  const { store: source, release, as, only } = args;
  const out = args.out && resolve(args.out);
  if (!source || !release || !as || !out || !/^[^/]+\/[^/]+$/.test(release))
    throw new Error("Required: --store <file> --release <initiative>/<release> --as <email> --out <folder>");
  checkPaths(source, out);
  outsideRepo(tmpdir());
  if (args["no-build"] && !existsSync("dist/server/server.js"))
    throw new Error("Missing dist/server/server.js. Run without --no-build.");
  const pages = routes(release);
  const names = new Set(only?.split(",") ?? Object.keys(pages));
  for (const name of names) if (!Object.hasOwn(pages, name)) throw new Error("Unknown page: " + name);

  await using cleanup = new AsyncDisposableStack();
  const dir = mkdtempSync(join(tmpdir(), "dashboard-compare-"));
  cleanup.defer(() => rmSync(dir, { recursive: true, force: true }));
  const interrupt = async () => {
    if (cleanup.disposed) return;
    try {
      await cleanup.disposeAsync();
    } finally {
      process.exit(1);
    }
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  const db = join(dir, "copy.sqlite");
  Object.assign(process.env, cliEnv(), {
    OMNISLASH_DB: db, OB_MODELS_FILE: join(dir, "models.jsonc"), OMNISLASH_API_URL_FILE: join(dir, "no-api-url"),
  });
  delete process.env.OMNISLASH_API;
  {
    using input = new Database(source, { readonly: true });
    input.run("VACUUM INTO ?", [db]);
  }
  const store = sqliteStoreFor(openDb(db, {}));
  cleanup.defer(() => store.close());
  const { domain, tokens } = await sessions(store, as);
  if (!args["no-build"]) execFileSync("bun", ["run", "build"], { stdio: "inherit" });
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const dirty = !!execFileSync("git", ["status", "--porcelain"]).length;
  checkPaths(source, out);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const { url, stop } = await serveStore(store, 0, domain);
  cleanup.defer(stop);
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ handleSIGINT: false, handleSIGTERM: false });
  cleanup.defer(() => browser.close());
  const jobs = Object.entries(tokens).flatMap(([session, token]) =>
    ([[1440, 900], [390, 844]] as const).flatMap(([width, height]) =>
      Object.entries(pages).filter(([name]) => names.has(name)).map(([name, path]) =>
        () => capture(browser, url, out, { name, path, session, width, height }, token))));
  const rows: Awaited<ReturnType<typeof capture>>[] = [];
  async function worker() {
    for (let run = jobs.shift(); run; run = jobs.shift()) rows.push(await run());
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  rows.sort((a, b) => a.id.localeCompare(b.id));
  await Bun.write(join(out, "report.json"), JSON.stringify({ commit, dirty, rows }, null, 2));
  if (rows.some(row => "failure" in row)) process.exitCode = 1;
}

if (import.meta.main) {
  const start = performance.now();
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    console.log("Total:", ((performance.now() - start) / 1000).toFixed(1), "seconds");
  }
}
