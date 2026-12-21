// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { JasperSidebar } from "../components/jasper/JasperSidebar.tsx";

afterEach(cleanup);
const person = { name: "Pat", email: "pat@example.test", staff: { roles: [], companyRoles: ["pm"] } };
const link = (name: string) => screen.getByRole("link", { name });

it.each([
  ["/jasper/projects", "/jasper"],
  ["/jasper/test/projects", "/jasper/test"],
  ["/jasper/releases/TEST-2/R1/intake", "/jasper/test"],
])("marks Projects and keeps navigation in the workspace at %s", (path, base) => {
  render(<JasperSidebar path={path} test={base === "/jasper/test"} person={person} />);
  expect(link("Home").getAttribute("href")).toBe(base);
  expect(link("Projects").getAttribute("href")).toBe(base + "/projects");
  expect(link("Steering").getAttribute("href")).toBe(base + "/steering");
  expect(link("New request").getAttribute("href")).toBe(base + "/requests/new");
  expect(screen.getByRole("link", { current: "page" })).toBe(link("Projects"));
  expect(link("Live").getAttribute("href")).toBe(path.includes("/releases/") ? "/jasper" : "/jasper/projects");
  expect(screen.getByText("Role: Project Manager")).toBeTruthy();
});

it("leaves token links unselected and lets a non-staff visitor sign out without offering Test", () => {
  render(<JasperSidebar path="/jasper/l/token" test={false} person={{ ...person, staff: null }} />);
  expect(screen.queryByRole("link", { current: "page" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Test" })).toBeNull();
  const form = screen.getByRole<HTMLButtonElement>("button", { name: "Sign out" }).form;
  expect(form?.getAttribute("method")).toBe("post");
  expect(form?.getAttribute("action")).toBe("/jasper/auth/sign-out");
});

it("offers Live destinations to a non-staff visitor on a denied Test page", () => {
  render(<JasperSidebar path="/jasper/test/projects" test person={{ ...person, staff: null }} />);
  expect(screen.queryByRole("link", { name: "Test" })).toBeNull();
  expect(link("Home").getAttribute("href")).toBe("/jasper");
  expect(link("Projects").getAttribute("href")).toBe("/jasper/projects");
  expect(link("Steering").getAttribute("href")).toBe("/jasper/steering");
  expect(link("New request").getAttribute("href")).toBe("/jasper/requests/new");
  expect(link("Live").getAttribute("href")).toBe("/jasper/projects");
});
