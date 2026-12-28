// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ReleaseHeader } from "../components/jasper/ReleaseHeader.tsx";

afterEach(cleanup);

const pages = { "": "Overview", intake: "Intake", "current-process": "Current process", scoping: "Scoping", gate: "Scoped gate", activity: "Activity" };

for (const workspace of ["live", "test"] as const) {
  const live = workspace === "live";
  const initiative = live ? "PRJ-1" : "TEST-1";
  const header = {
    kind: "ok", workspace, initiative, title: "Stock review", business: "Warehouse", release: "R1",
    stage: 1, stageName: "Intake", state: live ? "active" : "paused",
    hasStakeholders: false,
    requester: live ? "Staff" : null, version: live ? 2 : null, sponsor: live ? null : "lead@example.test",
  } as const;

  it(`shows missing sponsors and stakeholders independently in ${workspace}`, () => {
    const { rerender } = render(<ReleaseHeader header={header} current="" />);
    for (const hasStakeholders of [false, true]) {
      rerender(<ReleaseHeader header={{ ...header, hasStakeholders }} current="" />);
      expect(!!screen.queryByText("No sponsor yet")).toBe(!header.sponsor);
      expect(!!screen.queryByText("No stakeholders yet")).toBe(!hasStakeholders);
    }
  });

  it(`follows the current release page in ${workspace}`, () => {
    const { rerender } = render(<ReleaseHeader header={header} current="intake" />);
    for (const [current, label] of Object.entries(pages)) {
      rerender(<ReleaseHeader header={header} current={current} />);
      const nav = within(screen.getByRole("navigation", { name: "Release pages" }));
      expect(nav.getByRole("link", { current: "page" }).textContent).toBe(label);
      for (const [slug, name] of Object.entries(pages)) {
        expect(nav.getByRole("link", { name }).getAttribute("href")).toBe(`/projects/releases/${initiative}/R1${slug ? "/" + slug : ""}`);
      }
      const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
      expect(crumbs.getByText(label)).toBeTruthy();
      expect(crumbs.getByRole("link", { name: "Projects" }).getAttribute("href"))
        .toBe(live ? "/projects" : "/projects/test");
    }
    rerender(<ReleaseHeader header={header} current="popia" />);
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByText("POPIA")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "POPIA" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(header.title);
    expect(screen.getByText(live ? "No sponsor yet" : "Sponsor lead@example.test")).toBeTruthy();
    expect(!!screen.queryByText(/Requested by/)).toBe(live);
    expect(!!screen.queryByText(/Version/)).toBe(live);
    expect(!!screen.queryByText("Paused")).toBe(!live);
    rerender(<ReleaseHeader header={{ ...header, state: "closed" }} current="gate" />);
    expect(screen.queryByText("Paused")).toBeNull();
    expect(screen.getByText("Closed")).toBeTruthy();
  });
}
