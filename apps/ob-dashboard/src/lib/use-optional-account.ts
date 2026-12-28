import { useEffect, useState } from "react";
import { getJasperSession } from "../server/jasper/session.ts";

export function useOptionalAccount(pathname: string) {
  const projects = /^\/projects(?:\/|$)/.test(pathname);
  const [account, setAccount] = useState<{ pathname: string; person: Awaited<ReturnType<typeof getJasperSession>> }>();
  useEffect(() => {
    if (projects) return;
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      active = false;
      controller.abort();
      setAccount({ pathname, person: null });
    }, 8000);
    void getJasperSession({ signal: controller.signal }).catch(() => null).then(value => {
      clearTimeout(timeout);
      if (active) setAccount({ pathname, person: value });
    });
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
      setAccount(undefined);
    };
  }, [projects, pathname]);
  if (projects) return null;
  return account?.pathname === pathname ? account.person : undefined;
}
