import { smokeSubject } from "../../../../cli/src/jasper-signin.ts";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { jasperDomain, providedStore } from "../../../provided-store.ts";
import { sessionPerson } from "./person.ts";
import { readCookie } from "./sealed.ts";

export const jasperEnabled = createServerFn().handler(async () => Boolean(await jasperDomain(true).catch(() => "")));

const lookupSession = createServerOnlyFn(async (strict: boolean) => {
  const token = readCookie(getRequest(), "jasper_session");
  if (!token) return null;
  const domain = strict ? await jasperDomain() : await jasperDomain().catch(() => "");
  if (!domain) return null;
  const store = await providedStore();
  const person = await sessionPerson(store, staffDirectoryFor(store), token, domain);
  if (!person) return null;
  return { person, token, domain, smoke: await smokeSubject(store, person.personId) };
});

export const requestSession = createServerOnlyFn(() => lookupSession(false));

const publicPerson = createServerOnlyFn(async (strict: boolean) => {
  const session = await lookupSession(strict);
  if (!session || (session.smoke && getRequest().method !== "GET")) return null;
  return session.person;
});

export const getJasperSession = createServerFn().handler(() => publicPerson(false));

// An unavailable identity provider must not look like a confirmed sign-out.
export const getOptionalAccount = createServerFn().handler(() => publicPerson(true));
