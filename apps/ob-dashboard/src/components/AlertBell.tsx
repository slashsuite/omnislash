import { IconButton } from "@slashsuite/ui-react";
import { useRealtime } from "../../../../platform/dashboard-kit/src/lib/useRealtime.ts";





export function AlertBell({ team }: { team?: string | undefined } = {}) {
  const { snap } = useRealtime();
  const count = team ? (snap?.alertCountsByTeam?.[team] ?? 0) : (snap?.alertCount ?? 0);
  const label = count > 0 ? `${count} alert${count === 1 ? "" : "s"} need attention` : "No alerts";
  const href = team ? `/alerts?${new URLSearchParams({ team }).toString()}` : "/alerts";
  return <IconButton icon="bell" label={label} variant="ghost" count={count} href={href} />;
}
