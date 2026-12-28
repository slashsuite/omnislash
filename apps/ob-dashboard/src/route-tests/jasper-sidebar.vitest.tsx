// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectAccount, projectLinks, WorkspaceSwitch } from "../components/jasper/JasperSidebar.tsx";
import { useOptionalAccount } from "../lib/use-optional-account.ts";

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
  expect(links.filter(link => link.selected).map(link => link.label)).toEqual(["All projects"]);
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
  expect(screen.queryByRole("radio", { name: "Test" })).toBeNull();
  expect(screen.getByRole("link", { name: "Live" }).getAttribute("href")).toBe("/projects/steering");
  expect(projectLinks(props).map(link => link.href)).toEqual([
    "/projects", "/projects/my-work", "/projects/steering", "/projects/requests/new",
  ]);
});

const lookup = vi.hoisted(() => vi.fn());
vi.mock("../server/jasper/session.ts", () => ({ getJasperSession: lookup }));

it("uses Projects authentication once and never reuses stale account details", async () => {
  const pending = Promise.withResolvers<typeof person>();
  lookup.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(person).mockRejectedValueOnce(new Error("offline"));
  const { result, rerender } = renderHook(useOptionalAccount, { initialProps: "/queue" });
  expect(result.current).toBeNull();
  rerender("/projects/my-work");
  await act(async () => { pending.resolve(person); await pending.promise; });
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(result.current).toBeNull();
  await act(async () => { rerender("/"); });
  expect(result.current).toEqual(person);
  rerender("/projects");
  expect(result.current).toBeNull();
  await act(async () => { rerender("/"); });
  expect(lookup).toHaveBeenCalledTimes(3);
  expect(result.current).toBeNull();
});
