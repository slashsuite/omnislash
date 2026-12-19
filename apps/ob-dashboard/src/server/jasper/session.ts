import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { findSigninSession } from "../../../../cli/src/jasper-signin.ts";
import { jasperDomain, providedStore } from "../../../provided-store.ts";
import { readCookie } from "./sealed.ts";

export const jasperEnabled = createServerFn().handler(async () => Boolean(await jasperDomain(true).catch(() => "")));

export const getJasperSession = createServerFn().handler(async () => {
  const token = readCookie(getRequest(), "jasper_session");
  if (!token) return null;
  const domain = await jasperDomain().catch(() => "");
  return domain ? findSigninSession(await providedStore(), token, domain) : null;
});
