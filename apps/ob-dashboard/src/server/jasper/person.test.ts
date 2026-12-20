import { expect, test } from "bun:test";
import { createSigninSession } from "../../../../cli/src/jasper-signin.ts";
import { sqliteStoreFor } from "../../../../cli/src/db/store.ts";
import {
  appointGrant, bootstrapCeo, endCompanyRole, revokeGrant, setCompanyRole, type StaffDirectory,
} from "../../../../cli/src/staff.ts";
import { freshDb } from "../../../../cli/test/helpers.ts";
import { sessionPerson } from "./person.ts";

const sam = { google_sub: "sam", email: "sam@example.com", name: "Sam", hd: "example.com" };
const ceo = "ceo@example.com", io = "io@example.com";

async function setup() {
  const db = sqliteStoreFor(freshDb());
  let answer: Awaited<ReturnType<StaffDirectory["employment"]>> = "active";
  const directory: StaffDirectory = { employment: async (email) => (email === sam.email ? answer : "active") };
  await createSigninSession(db, sam, "token");
  const read = () => sessionPerson(db, directory, "token", "example.com");
  return { db, directory, read, set: (a: typeof answer) => { answer = a; } };
}

test("an employed person without staff rows has a session actor with no roles", async () => {
  const { read } = await setup();
  const person = await read();
  expect(person).toMatchObject({ email: sam.email, name: "Sam" });
  expect(person!.staff).toMatchObject({ session: true, companyRoles: [], roles: [] });
});

test("company roles and a deputy IO grant are read again on every call", async () => {
  const { db, directory: d, read } = await setup();
  await bootstrapCeo(db, d, ceo);
  await setCompanyRole(db, d, ceo, "io", sam.email);
  await setCompanyRole(db, d, ceo, "pm", sam.email);
  expect((await read())!.staff!.companyRoles.sort()).toEqual(["io", "pm"]);
  await endCompanyRole(db, d, ceo, "io", sam.email);
  expect((await read())!.staff!.companyRoles).toEqual(["pm"]);
  await setCompanyRole(db, d, ceo, "io", io);
  const grant = await appointGrant(db, d, io, {
    kind: "deputy_io", grantee: sam.email, endsAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  expect((await read())!.staff!.roles).toContain("deputy_io");
  await revokeGrant(db, d, io, grant.id, "back");
  expect((await read())!.staff!.roles).not.toContain("deputy_io");
});

test("a person the directory does not call active has no staff authority", async () => {
  const { read, set } = await setup();
  set("suspended");
  const person = await read();
  expect(person).toMatchObject({ email: sam.email });
  expect(person!.staff).toBeNull();
});

test("no person for a wrong domain, an unknown token or an expired session", async () => {
  const { db, directory } = await setup();
  expect(await sessionPerson(db, directory, "token", "other.com")).toBeNull();
  expect(await sessionPerson(db, directory, "nope", "example.com")).toBeNull();
  await createSigninSession(db, sam, "old", Date.now() - 13 * 3600 * 1000);
  expect(await sessionPerson(db, directory, "old", "example.com")).toBeNull();
});
