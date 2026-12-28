import { lastAction } from "@antithesishq/bombadil/browser/defaults/actions";
import { always, eventually } from "@antithesishq/bombadil";
import { actions, extract, registerCustomAction } from "@antithesishq/bombadil/browser";
export {
  noHttpErrorCodes, noUncaughtExceptions, noUnhandledPromiseRejections, noConsoleErrors,
} from "@antithesishq/bombadil/browser/defaults/properties";

const signedIn = extract(({ document }) => !document.location.pathname.startsWith("/projects/sign-in"));
export const stayedSignedIn = always(() => signedIn.current);
// TanStack deletes $_TSR when hydration and streaming finish. The root effect leaves a
// persistent marker on the document, so a missing router alone cannot pass.
const hydrated = extract(({ document, window }) =>
  window.$_TSR
    ? window.$_TSR.hydrated === true
    : document.documentElement.dataset.hydrated === "true");
export const jasperHydrates = always(eventually(() => hydrated.current).within(3, "seconds"));
// Bombadil serializes each browser callback separately. Keep DOM checks local.
const homeDone = extract(({ document }) => {
  const account = document.querySelector<HTMLElement>("[data-account-name]");
  return document.location.pathname === "/projects/my-work" && account?.innerText === "Jasper smoke test" &&
    account.checkVisibility({ visibilityProperty: true, opacityProperty: true });
});
const steeringDone = extract(({ document }) =>
  document.location.pathname === "/projects/steering" && document.querySelector("h1")?.textContent === "Steering");

const home = registerCustomAction("journey:home", async (_, window) => window.location.assign("/projects/my-work"));
const steering = registerCustomAction("journey:steering", async (_, window) => window.location.assign("/projects/steering"));

let visitedHome = false;
let visitedSteering = false;
export const journey = actions(() => {
  if (testPage.current.active) return testActions();
  const action = lastAction.current;
  const name = action && typeof action === "object" && "Custom" in action ? action.Custom.name : null;
  visitedHome ||= name === "journey:home" && homeDone.current;
  visitedSteering ||= name === "journey:steering" && steeringDone.current;
  if (!hydrated.current) return ["Wait"];
  if (!visitedHome) return [home()];
  if (!visitedSteering) return [steering()];
  return [home(), steering()];
});

// The initial fragment carries only synthetic fields after staff preflight.
// Session storage survives full page loads but grants no server authority.
const testPage = extract(({ document, window }) => {
  const path = document.location.pathname;
  const raw = window.sessionStorage.getItem("fixture") || decodeURIComponent(document.location.hash.slice(1));
  const title = raw ? JSON.parse(raw).title as string : "";
  const key = window.sessionStorage.getItem("key") || path.match(/^\/projects\/releases\/(TEST-\d+)\/R1\/intake$/)?.[1] || "";
  const base = "/projects/releases/" + key + "/R1/";
  const navigation = window.performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const text = document.body.innerText;
  const h = document.querySelector("h1")?.textContent;
  const marker = document.querySelector<HTMLElement>("header [data-test-workspace]");
  const account = document.querySelector<HTMLElement>("[data-account-name]");
  let done = "";
  if (title && marker?.innerText === "TEST" && marker.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
    if (path === "/projects/test/my-work" && account?.innerText === "Jasper smoke test" &&
      account.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && window.sessionStorage.getItem("fixture")) done = "testHome";
    if (path === "/projects/test/requests/new" && h === "New request" && document.querySelector("main form:not(aside *) button[type=submit]")?.textContent === "Save") done = "form";
    if (key && path === base + "intake" && h === title && text.includes("Stage 1 of 7: Intake") && text.includes("Release R1"))
      done = navigation?.type === "reload" ? "intake" : "save";
    if (path === "/projects/test" && h === "Projects") {
      const link = document.querySelector(`a[href="${base.slice(0, -1)}"]`);
      if ((link?.lastElementChild ?? link)?.textContent === title) done = "projects";
    }
    if (path === base + "scoping" && h === title && text.includes("Stage 1 of 7: Intake") &&
      document.querySelector('nav[aria-label="Release pages"] [aria-current="page"]')?.textContent === "Scoping") done = "scoping";
    if (path === base + "gate" && h === title && text.includes("It is at stage 1: Intake.")) done = "gate";
    if (path === "/projects/test/steering" && h === "Steering" && !text.includes(title)) {
      const rows = document.querySelectorAll('main tbody th[scope="row"]').length;
      const empty = Array.from(document.querySelectorAll("main h2")).some(el => el.textContent === "No releases are at Steering.");
      if (rows ? !empty && text.includes(`showing ${rows} of `) : empty) done = "testSteering";
    }
  }
  return { active: !!raw, title, key, done, redirected: !!navigation?.redirectCount };
});

const testHome = registerCustomAction("journey:testHome", async (d, w) => {
  w.sessionStorage.setItem("fixture", decodeURIComponent(d.location.hash.slice(1)));
});
const form = registerCustomAction("journey:form", async d => d.location.assign("/projects/test/requests/new"));
const save = registerCustomAction("journey:save", async (d, w) => {
  const marker = d.querySelector<HTMLElement>("header [data-test-workspace]");
  const account = d.querySelector<HTMLElement>("[data-account-name]");
  if (account?.innerText !== "Jasper smoke test" || !account.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
    d.location.pathname !== "/projects/test/requests/new" || marker?.innerText !== "TEST" ||
    !marker.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || w.sessionStorage.getItem("submitted")) return;
  const fields = JSON.parse(w.sessionStorage.getItem("fixture")!);
  const form = d.querySelector("main form:not(aside *)")!;
  for (const control of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea"))
    control.value = fields[control.name];
  w.sessionStorage.setItem("submitted", "1");
  form.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
});
const intake = registerCustomAction("journey:intake", async (d, w, key: string) => {
  w.sessionStorage.setItem("key", key);
  d.location.reload();
});
const projects = registerCustomAction("journey:projects", async d => d.location.assign("/projects/test"));
const scoping = registerCustomAction("journey:scoping", async (d, _, key: string) => d.location.assign("/projects/releases/" + key + "/R1/scoping"));
const gate = registerCustomAction("journey:gate", async (d, _, key: string) => d.location.assign("/projects/releases/" + key + "/R1/gate"));
const testSteering = registerCustomAction("journey:testSteering", async d => d.location.assign("/projects/test/steering"));

let pending = "";
function testActions(): ReturnType<typeof home>[] | ["Wait"] {
  const { done, key } = testPage.current;
  if (testPage.current.redirected || !hydrated.current || done !== pending) return ["Wait"];
  const next = { "": testHome, testHome: form, form: save, save: () => intake(key), intake: projects,
    projects: () => scoping(key), scoping: () => gate(key), gate: testSteering }[done];
  if (!next) return ["Wait"];
  pending = { "": "testHome", testHome: "form", form: "save", save: "intake", intake: "projects",
    projects: "scoping", scoping: "gate", gate: "testSteering" }[done]!;
  return [next()];
}
