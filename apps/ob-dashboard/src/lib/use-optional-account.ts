import { useEffect, useState } from "react";
import { getOptionalAccount } from "../server/jasper/session.ts";

type Result = Awaited<ReturnType<typeof getOptionalAccount>> | "error";

export function useOptionalAccount(pathname: string) {
  const projects = /^\/projects(?:\/|$)/.test(pathname);
  const [attempt, setAttempt] = useState(0);
  const [account, setAccount] = useState<{ pathname: string; result: Result }>();
  useEffect(() => {
    if (projects) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setAccount({ pathname, result: "error" });
    }, 8000);
    function finish(result: Result) {
      clearTimeout(timeout);
      if (!controller.signal.aborted) setAccount({ pathname, result });
    }
    void getOptionalAccount({ signal: controller.signal }).then(finish, () => finish("error"));
    return () => {
      clearTimeout(timeout);
      controller.abort();
      setAccount(undefined);
    };
  }, [projects, pathname, attempt]);

  const result = account?.pathname === pathname ? account.result : undefined;
  if (result === "error") return {
    session: undefined,
    retry: () => {
      setAccount(undefined);
      setAttempt(value => value + 1);
    },
  };
  return { session: result };
}
