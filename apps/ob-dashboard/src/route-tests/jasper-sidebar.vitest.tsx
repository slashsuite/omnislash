// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Tabs } from "@slashsuite/ui-react";
import { ProjectAccount, projectLinks, WorkspaceSwitch, type Props } from "../components/jasper/JasperSidebar.tsx";

function JasperSidebar(props: Props) {
  return <>
    <Tabs label="Projects" items={projectLinks(props)} />
    <WorkspaceSwitch {...props} />
    <ProjectAccount person={props.person} />
  </>;
}

afterEach(cleanup);
const person = { name: "Pat", email: "pat@example.test", staff: { roles: [], companyRoles: ["pm"] } };
const link = (name: string) => screen.getByRole("link", { name });

it.each([
  ["/projects", "/projects"],
  ["/projects/test", "/projects/test"],
  ["/projects/releases/TEST-2/R1/intake", "/projects/test"],
])("marks Projects and keeps navigation in the workspace at %s", (path, base) => {
  render(<JasperSidebar path={path} test={base === "/projects/test"} person={person} />);
  expect(link("My work").getAttribute("href")).toBe(base + "/my-work");
  expect(link("Projects").getAttribute("href")).toBe(base);
  expect(link("Steering").getAttribute("href")).toBe(base + "/steering");
  expect(link("New request").getAttribute("href")).toBe(base + "/requests/new");
  expect(screen.getByRole("link", { current: "page" })).toBe(link("Projects"));
  expect(link("Live").getAttribute("href")).toBe("/projects");
  expect(screen.getByText("Role: Project Manager")).toBeTruthy();
});

it("leaves token links unselected and lets a non-staff visitor sign out without offering Test", () => {
  render(<JasperSidebar path="/projects/l/token" test={false} person={{ ...person, staff: null }} />);
  expect(screen.queryByRole("link", { current: "page" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Test" })).toBeNull();
  const form = screen.getByRole<HTMLButtonElement>("button", { name: "Sign out" }).form;
  expect(form?.getAttribute("method")).toBe("post");
  expect(form?.getAttribute("action")).toBe("/projects/auth/sign-out");
});

it("offers Live destinations to a non-staff visitor on a denied Test page", () => {
  render(<JasperSidebar path="/projects/test/steering" test person={{ ...person, staff: null }} />);
  expect(screen.queryByRole("link", { name: "Test" })).toBeNull();
  expect(link("My work").getAttribute("href")).toBe("/projects/my-work");
  expect(link("Projects").getAttribute("href")).toBe("/projects");
  expect(link("Steering").getAttribute("href")).toBe("/projects/steering");
  expect(link("New request").getAttribute("href")).toBe("/projects/requests/new");
  expect(link("Live").getAttribute("href")).toBe("/projects/steering");
});
