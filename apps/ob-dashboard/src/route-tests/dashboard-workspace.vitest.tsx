import { describe, expect, it } from "vitest";
import { switchDestination, testDestination, unavailablePage, workspaceScope } from "../lib/use-test-workspace.ts";

describe("workspace destinations", () => {
  it.each(["", "/my-work", "/requests/new", "/steering"])("pairs Projects %s across scopes", suffix => {
    const live = "/projects" + suffix;
    const test = "/projects/test" + suffix;
    expect(switchDestination(live + "/", "?team=slash", false)).toBe(test);
    expect(switchDestination(test + "/", "?page=queue", true)).toBe(live);
  });

  it.each(["", "/activity"])("drops release IDs on %s", suffix => {
    expect(switchDestination("/projects/releases/PRJ-1/R1" + suffix, "", false)).toBe("/projects/test");
    expect(switchDestination("/projects/releases/TEST-1/R1" + suffix, "", true)).toBe("/projects");
  });

  it("uses the canonical destination for mixed case routes", () => {
    expect(switchDestination("/Schedules", "", false)).toBe("/projects/test/unavailable?page=schedules");
    expect(switchDestination("/Projects/My-Work", "", false)).toBe("/projects/test/my-work");
    expect(switchDestination("/Projects/L/Example", "", false)).toBe("/projects/test/unavailable?page=incident");
    expect(switchDestination("/Tickets/Example", "", false)).toBe("/projects/test/unavailable?page=ticket");
  });

  it.each(["home", "queue", "focus", "timeline", "alerts", "overview", "tokens", "models", "machine", "schedules", "ticket", "incident"])(
    "only carries the page key for %s", key => {
      const path = key === "home" ? "/" : key === "ticket" ? "/tickets/example" : key === "incident" ? "/projects/l/example" : "/" + key;
      expect(testDestination(path)).toBe("/projects/test/unavailable?page=" + key);
      const live = key === "ticket" ? "/queue" : key === "incident" ? "/projects" : path;
      expect(switchDestination("/projects/test/unavailable/", "?page=" + key + "&other=ignored", true)).toBe(live);
    });

  it.each(["__proto__", "constructor", "//example.test", "/queue", "ticket/example", undefined])("rejects %s", key => {
    expect(unavailablePage(key)).toBeUndefined();
  });

  it("uses the decoded route key and fails closed on incomplete or ambiguous routes", () => {
    const scope = (initiative: string, release = "R1") => workspaceScope([
      { routeId: "/projects/releases/$initiative/$release", params: { initiative, release } },
      { routeId: "/projects/releases/$initiative/$release/activity", params: {} },
    ], "/projects/releases/%54EST-1/R1/activity/");
    expect(scope("TEST-1")).toBe("test");
    expect(scope("PRJ-1")).toBe("live");
    for (const key of ["", "TEST-", "test-1", "PRJ-1/TEST-1", "%54EST-1", "OTHER-1"]) expect(scope(key)).toBe("invalid");
    expect(scope("TEST-1", "R1/extra")).toBe("invalid");
    expect(workspaceScope([], "/projects/releases/TEST-1")).toBe("invalid");
    expect(workspaceScope([{ routeId: "/projects/l/$token", params: { token: "TEST-1" } }], "/projects/l/TEST-1")).toBe("live");
  });
});
