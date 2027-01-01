import { execFileSync } from "node:child_process";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSideScroll, openPage, pagesNav } from "./nav.ts";
import { BASE_URL, cliEnv, countersPath, emptyCounters, incidentBody, SEED_SCRIPT } from "./world.ts";

const seed = (...args: string[]) => execFileSync("bun", [SEED_SCRIPT, ...args], { env: cliEnv(), encoding: "utf8" });
const signIn = (context: BrowserContext, value = "intake-token") =>
  context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
const radio = (page: Page, test: boolean) => page.getByRole("banner").getByRole("radio", { name: test ? /^test$/i : "Live" });
const reset = (api: APIRequestContext) => api.post(countersPath);
const counts = async (api: APIRequestContext): Promise<ReturnType<typeof emptyCounters>> => (await api.get(countersPath)).json();
async function isolated(api: APIRequestContext, path: string, activeSockets = 0) {
  await expect.poll(async () => (await counts(api)).activeSockets, { message: path }).toBe(activeSockets);
  expect(await counts(api), path).toMatchObject({
    live: 0, writes: 0, sockets: 0, host: 0, incidents: 0, groups: 0, posts: 0, tables: [],
  });
}

test.beforeAll(() => {
  seed("jasper");
  seed("workspace-snapshot");
  seed("conditions", "live");
  seed("conditions", "test");
  seed("schedules", "full");
});

test("Test Schedules has no Live controls", async ({ page, context }, info) => {
  await signIn(context);
  expect((await page.request.post(countersPath + "?calibrate")).ok()).toBe(true);
  expect(await counts(page.request)).toMatchObject({
    writes: 1, shared: 0, live: 15, test: 0, host: 1,
    tables: ["scheduled_job", "initiative", "staff_role", "measure_signature", "package_snapshot", "event", "process_validation"],
  });
  await reset(page.request);
  await openPage(page, "/projects/test");
  await expect(radio(page, true)).toBeChecked();
  const nav = await pagesNav(page, info);
  await nav.getByRole("button", { name: /^Account Staff / }).click();
  const link = nav.getByRole("link", { name: "Schedules", exact: true });
  await link.hover();
  await link.click();
  await expect(page).toHaveURL("/projects/test/unavailable?page=schedules");
  await expect(page.getByRole("heading", { name: "Schedules is unavailable in Test" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Pause|Run now|Delete/ })).toHaveCount(0);
  await page.reload();
  await expect(radio(page, true)).toBeChecked();
  await page.goBack();
  await expect(page).toHaveURL("/projects/test");
  await page.goForward();
  await expect(radio(page, true)).toBeChecked();
  await isolated(page.request, "Schedules");
  await page.getByRole("link", { name: "Return to Live" }).click();
  await expect(radio(page, false)).toBeChecked();
  await expect(page.getByRole("button", { name: "Run now", exact: true }).first()).toBeVisible();
  await expect(page.getByText(/^online/)).toBeVisible();
  const live = await counts(page.request);
  expect(live.groups).toBeGreaterThan(0);
  expect(live.sockets).toBeGreaterThan(0);
  expect(live.tables).toContain("scheduled_job");
  await reset(page.request);
  await openPage(page, "/models");
  expect((await counts(page.request)).host).toBeGreaterThan(0);
});

const pages = ["home", "queue", "focus", "timeline", "alerts", "overview", "tokens", "models", "machine", "schedules", "ticket", "incident"];
const base = "/projects/releases/TEST-1/R1";
const paths = ["/projects/test/", "/projects/test/my-work", "/projects/test/requests/new", "/projects/test/steering",
  ...["", "/intake", "/activity", "/scoping", "/gate", "/current-process", "/popia"].map(part => base + part),
  "/projects/releases/%54EST-999/R1/activity/", "/projects/releases/TEST-999/R1/"];

test("server rendering and hydration keep Test reads isolated", async ({ page, context }) => {
  await signIn(context);
  for (const path of [...pages.map(key => "/projects/test/unavailable?page=" + key), ...paths]) {
    await reset(page.request);
    const response = await page.request.get(path);
    const html = await response.text();
    expect(html, path).toContain("data-test-workspace");
    expect(html).not.toMatch(/FOREIGN-1|PRJ-14|db-copy|No alerts|Run now/);
    await isolated(page.request, path);
    const server = await counts(page.request);
    expect(server.shared).toBeGreaterThan(0);
    if (path.includes("unavailable")) expect(server.test).toBe(0);
    if (path === base + "/gate") expect(server.snapshots).toBeGreaterThan(0);
    if (path === "/projects/test/") expect(server.test).toBeGreaterThan(0);
    if (path === "/projects/test/my-work") {
      expect(server.references).toBeGreaterThan(0);
      expect(server.trackers).toBeGreaterThan(0);
    }
    await openPage(page, path);
    await expect(radio(page, true)).toBeChecked();
    await expect(page.getByRole("button", { name: /Pause|Run now|Delete/ })).toHaveCount(0);
    await isolated(page.request, path);
    if (path.includes("unavailable")) {
      expect((await counts(page.request)).functions).toBe(0);
      await expect(page.getByRole("heading", { name: /unavailable in Test/ })).toBeVisible();
    }
  }
  await reset(page.request);
  await page.request.get("/projects/my-work");
  const live = await counts(page.request);
  expect(live.tables).toEqual(expect.arrayContaining(["project", "event"]));
  expect(live.references).toBe(0);
  expect(live.trackers).toBe(0);
});

test("a denied Test visit never loads a child record", async ({ page, context }, info) => {
  await signIn(context, "visitor-token");
  await reset(page.request);
  const denied = await page.request.get("/projects/test");
  expect(denied.status()).toBe(404);
  expect(await denied.text()).toContain("Sign out");
  await isolated(page.request, "denied SSR");
  expect((await counts(page.request)).test).toBe(0);
  for (const path of [...paths, "/projects/test/unavailable?page=schedules"]) {
    await reset(page.request);
    await openPage(page, path);
    await expect(page.getByText("This page is not available to you.")).toBeVisible();
    await expect(radio(page, true)).toHaveCount(0);
    const nav = await pagesNav(page, info);
    await nav.getByRole("button", { name: /^Account Visitor / }).click();
    await expect(nav.getByRole("button", { name: "Sign out" })).toBeVisible();
    await isolated(page.request, path);
    expect((await counts(page.request)).test).toBe(0);
  }
  await signIn(context);
  await openPage(page, base);
  await expect(radio(page, true)).toBeChecked();
  seed("workspace-expire");
  await signIn(context, "expired-token");
  await reset(page.request);
  await page.reload();
  await expect(page).toHaveURL(/\/projects\/sign-in\?/);
  expect(new URL(page.url()).searchParams.get("returnTo")).toBe(base);
  await expect(page.getByRole("banner")).toHaveCount(0);
  await isolated(page.request, "expired");
  await context.clearCookies();
  await openPage(page, "/projects/test");
  await expect(page).toHaveURL(/\/projects\/sign-in\?/);
  await isolated(page.request, "signed out");
});

test("the incident link stays in Live", async ({ context, page }) => {
  await signIn(context, "colleague-token");
  const token = seed("workspace-incident").trim();
  await reset(page.request);
  await openPage(page, "/projects/l/" + token);
  await expect(page.getByText(incidentBody)).toBeVisible();
  expect((await counts(page.request)).incidents).toBeGreaterThan(0);
  await reset(page.request);
  await radio(page, true).click();
  await expect(page).toHaveURL("/projects/test/unavailable?page=incident");
  await expect(page.locator("html[data-hydrated]")).toBeAttached();
  await expect(radio(page, true)).toBeChecked();
  const clean = await page.evaluate(([secret, body]) => {
    const state = [document.referrer, location.href, document.documentElement.outerHTML, JSON.stringify(sessionStorage)].join("");
    return !state.includes(secret!) && !state.includes(body!);
  }, [token, incidentBody]);
  expect(clean).toBe(true);
  await isolated(page.request, "incident");
  await radio(page, false).click();
  await expect(page).toHaveURL("/projects");
});

test("switching releases drops identifiers and keeps separate tab choices", async ({ page, context }, info) => {
  await signIn(context);
  const other = await context.newPage();
  await openPage(other, "/projects");
  // The separate Live tab keeps its own badge and bell connected.
  await expect.poll(async () => (await counts(page.request)).activeSockets).toBe(2);
  await openPage(page, "/projects/releases/PRJ-14/R1/activity");
  await expect(radio(page, false)).toBeChecked();
  await reset(page.request);
  if (info.project.name === "phone") await radio(page, true).tap();
  else await radio(page, false).press("ArrowRight");
  await expect(page).toHaveURL("/projects/test");
  await expect(radio(page, true)).toBeChecked();
  await expect(page.locator("html[data-hydrated]")).toBeAttached();
  await isolated(page.request, "release switch", 2);
  await openPage(page, "/queue");
  await openPage(other, "/queue");
  for (const tab of [page, other]) {
    await expect(radio(tab, false)).toBeChecked();
    const nav = await pagesNav(tab, info);
    await expect(nav.getByRole("link", { name: "All projects" })).toHaveAttribute("href", tab === page ? "/projects/test" : "/projects");
  }
  await other.close();
  await openPage(page, base + "/activity");
  await radio(page, false).click();
  await expect(page).toHaveURL("/projects");
});

test("a delayed Live lookup cannot restore a stale header after Test navigation", async ({ page, context }) => {
  await signIn(context);
  await reset(page.request);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  await page.route("**/_serverFn/**", async route => {
    const response = await route.fetch();
    started.resolve();
    await resume.promise;
    try {
      await route.fulfill({ response });
      finished.resolve();
    } catch (error) {
      if (route.request().failure()?.errorText === "net::ERR_ABORTED") finished.resolve();
      else finished.reject(error);
    }
  }, { times: 1 });
  await openPage(page, "/");
  await started.promise;
  // Home, AlertBell and LiveBadge each open a socket. Account lookup can finish before the upgrades.
  await expect.poll(() => counts(page.request)).toMatchObject({ sockets: 3, activeSockets: 3 });
  await expect(radio(page, false)).toHaveCount(0);
  await reset(page.request);
  expect(await counts(page.request)).toMatchObject({ sockets: 0, activeSockets: 3 });
  try {
    await page.evaluate(() => window.__TSR_ROUTER__!.navigate({ to: "/projects/test" }));
    await expect(radio(page, true)).toBeChecked();
  } finally { resume.resolve(); }
  await finished.promise;
  await expect(radio(page, true)).toBeChecked();
  await expect(page.getByText(/^online|offline/)).toHaveCount(0);
  const releases = page.getByRole("table", { name: "Active releases" });
  await expect(releases).toBeVisible();
  await expect(releases.getByText("Loading…", { exact: true })).toHaveCount(0);
  await isolated(page.request, "delayed lookup");
});

test("invalid release keys fail closed before loading Live services", async ({ page, context }) => {
  await signIn(context);
  for (const key of ["TEST-", "TEST-1%2FPRJ-1", "OTHER-1", "%2554EST-1", "test-1"]) {
    await reset(page.request);
    const res = await page.request.get("/projects/releases/" + key + "/R1");
    expect(res.status()).toBe(404);
    await isolated(page.request, key);
    expect(await counts(page.request)).toMatchObject({ test: 0, functions: 0 });
  }
});

test("the workspace stays accessible with Pages closed", async ({ page, context }, info) => {
  await signIn(context);
  const shots = process.env.WORKSPACE_SHOTS;
  const phone = info.project.name === "phone";
  for (const [width, height] of phone ? [[390, 844] as const] : [[1024, 600], [1280, 720], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    await openPage(page, "/Schedules");
    const capture = async (state: string) => {
      await expectNoSideScroll(page, width);
      if (shots) {
        await page.evaluate(async () => { await document.fonts.ready; });
        await page.screenshot({ path: `${shots}/${width}x${height}-${state}.png`, scale: "css" });
      }
    };
    await expect(radio(page, false)).toBeChecked();
    await expect(page.getByText(/^online/)).toBeVisible();
    await expect(radio(page, true)).toBeInViewport({ ratio: 1 });
    await capture("live");
    if (phone) await radio(page, true).tap();
    else await radio(page, true).press("Enter");
    await expect(page.getByRole("heading", { name: "Schedules is unavailable in Test" })).toBeVisible();
    await expect(radio(page, true)).toBeChecked();
    await capture("unavailable");
    const nav = await pagesNav(page, info);
    await nav.getByRole("button", { name: /^Account Staff / }).click();
    await expect(nav.getByRole("link", { name: "Schedules" })).toHaveAttribute("aria-current", "page");
    await capture("account");
    await openPage(page, "/projects/test");
    await expect(radio(page, true)).toBeChecked();
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    await capture("projects");
  }
});
