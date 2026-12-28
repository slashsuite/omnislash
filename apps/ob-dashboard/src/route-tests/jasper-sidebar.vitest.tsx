// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ProjectAccount, projectLinks, WorkspaceSwitch } from "../components/jasper/JasperSidebar.tsx";

afterEach(cleanup);
const person = { name: "Pat", email: "pat@example.test", staff: { roles: [], companyRoles: ["pm"] } };
const visitor = { ...person, staff: null };

it.each([
  ["/projects", "/projects"],
  ["/projects/test", "/projects/test"],
  ["/projects/releases/TEST-2/R1/intake", "/projects/test"],
])("marks Projects and keeps navigation in the workspace at %s", (path, base) => {
  const links = projectLinks({ path, test: base === "/projects/test", person });
  expect(links.map(link => link.href)).toEqual([base, base + "/my-work", base + "/steering", base + "/requests/new"]);
  expect(links.filter(link => link.selected).map(link => link.label)).toEqual(["Projects"]);
});

it("leaves token links unselected", () => {
  const links = projectLinks({ path: "/projects/l/token", test: false, person: visitor });
  expect(links.some(link => link.selected)).toBe(false);
});

it("shows the account role and posts sign out", () => {
  render(<ProjectAccount person={person} />);
  expect(screen.getByText("Role: Project Manager")).toBeTruthy();
  const form = screen.getByRole<HTMLButtonElement>("button", { name: "Sign out" }).form;
  expect(form?.getAttribute("method")).toBe("post");
  expect(form?.getAttribute("action")).toBe("/projects/auth/sign-out");
});

it("offers only Live destinations to a non-staff visitor on a denied Test page", () => {
  const props = { path: "/projects/test/steering", test: true, person: visitor };
  render(<WorkspaceSwitch {...props} />);
  expect(screen.queryByRole("link", { name: "Test" })).toBeNull();
  expect(screen.getByRole("link", { name: "Live" }).getAttribute("href")).toBe("/projects/steering");
  expect(projectLinks(props).map(link => link.href)).toEqual([
    "/projects", "/projects/my-work", "/projects/steering", "/projects/requests/new",
  ]);
});
