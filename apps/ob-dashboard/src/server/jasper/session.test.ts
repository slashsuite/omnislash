import { expect, spyOn, test } from "bun:test";
import * as start from "@tanstack/react-start";
import * as server from "@tanstack/react-start/server";
import * as signin from "../../../../cli/src/jasper-signin.ts";
import * as stores from "../../../provided-store.ts";
import * as people from "./person.ts";

test("optional identity distinguishes provider failure and exposes only the same public person as Projects", async () => {
  // Load a separate module instance with the server handlers in place of the compiled RPC wrappers.
  const wrapper = spyOn(start, "createServerFn").mockReturnValue({
    handler: (handler: unknown) => handler,
  } as ReturnType<typeof start.createServerFn>);
  const request = spyOn(server, "getRequest").mockReturnValue(new Request("https://example.test"));
  const domain = spyOn(stores, "jasperDomain").mockRejectedValue(new Error("offline"));
  const store = spyOn(stores, "providedStore").mockResolvedValue({} as Awaited<ReturnType<typeof stores.providedStore>>);
  const person = spyOn(people, "sessionPerson").mockResolvedValue(null);
  const smoke = spyOn(signin, "smokeSubject").mockResolvedValue(false);
  try {
    const path = "./session.ts?handlers";
    const { requestSession, getJasperSession, getOptionalAccount }: typeof import("./session.ts") = await import(path);
    const empty = async () => {
      expect(await requestSession()).toBeNull();
      expect(await getJasperSession()).toBeNull();
      expect(await getOptionalAccount()).toBeNull();
    };
    await empty();
    expect(domain).not.toHaveBeenCalled();
    const cookie = (method: string) => new Request("https://example.test", { method, headers: { cookie: "jasper_session=private" } });
    request.mockReturnValue(cookie("GET"));
    expect(await requestSession()).toBeNull();
    expect(await getJasperSession()).toBeNull();
    await expect(getOptionalAccount()).rejects.toThrow("offline");
    domain.mockResolvedValue("");
    await empty();
    expect(store).not.toHaveBeenCalled();
    domain.mockResolvedValue("example.test");
    await empty();
    const member = { personId: 1, name: "Sam", email: "sam@example.test", staff: null };
    person.mockResolvedValue(member);
    expect(await requestSession()).toEqual({ person: member, token: "private", domain: "example.test", smoke: false });
    for (const read of [getJasperSession, getOptionalAccount]) {
      smoke.mockResolvedValue(true);
      request.mockReturnValue(cookie("GET"));
      expect(await read()).toEqual(member);
      request.mockReturnValue(cookie("POST"));
      expect(await read()).toBeNull();
      smoke.mockResolvedValue(false);
      expect(await read()).toEqual(member);
    }
  } finally {
    for (const mock of [wrapper, request, domain, store, person, smoke]) mock.mockRestore();
  }
});
