import { Pill } from "@slashsuite/ui-react";
import { fmtClock } from "../lib/localTime.ts";
import { useRealtime } from "../lib/useRealtime.ts";

// "Online" distinguishes the connection from the Live workspace. Hide the last push time on phones
// so the badge fits alongside the Test marker and Menu.
export function LiveBadge() {
  const { snap, connected } = useRealtime();
  const at = snap?.at ? fmtClock(snap.at) : null;
  return (
    <Pill tone={connected ? "positive" : "neutral"} dot round>
      {connected ? <span>online{at && <span className="max-md:hidden">{` · ${at}`}</span>}</span> : "offline"}
    </Pill>
  );
}
