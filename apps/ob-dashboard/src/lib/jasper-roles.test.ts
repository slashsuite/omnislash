import { expect, test } from "bun:test";
import { roleLine } from "./jasper-roles.ts";

const staff = (companyRoles: string[], roles: string[] = []) => ({ companyRoles, roles });

test("a person without authority has no staff roles", () => {
  expect(roleLine(null)).toBe("No staff roles.");
  expect(roleLine(staff([]))).toBe("No staff roles.");
});

test("roles show their labels in a fixed order", () => {
  expect(roleLine(staff(["pm"]))).toBe("Role: Project Manager");
  expect(roleLine(staff(["steering_chair", "ceo"]))).toBe("Roles: CEO, Steering chair");
  expect(roleLine(staff([], ["deputy_io"]))).toBe("Role: Deputy Information Officer");
  expect(roleLine(staff(["io"], ["io", "deputy_io"]))).toBe("Roles: Information Officer, Deputy Information Officer");
});

test("project roles add nothing", () => {
  expect(roleLine(staff([], ["sponsor"]))).toBe("No staff roles.");
  expect(roleLine(staff(["architect"], ["architect", "sponsor"]))).toBe("Role: Architect");
});
