import { useEffect, useState } from "react";
import { getJasperSession } from "../server/jasper/session.ts";

// Projects already resolves the account in beforeLoad. Elsewhere the frame can
// render immediately, even if the staff directory is slow or unavailable.
export function useOptionalAccount(pathname: string) {
  const projects = /^\/projects(?:\/|$)/.test(pathname);
  const [account, setAccount] = useState<{ pathname: string; person: Awaited<ReturnType<typeof getJasperSession>> }>();
  useEffect(() => {
    if (projects) return;
    let active = true;
    void getJasperSession().catch(() => null).then(value => {
      if (active) setAccount({ pathname, person: value });
    });
    return () => {
      active = false;
      setAccount(undefined);
    };
  }, [projects, pathname]);
  if (projects) return null;
  return account?.pathname === pathname ? account.person : undefined;
}
