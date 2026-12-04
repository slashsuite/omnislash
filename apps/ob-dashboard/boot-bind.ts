// The dashboard's listen address at boot. A team server keeps the dashboard on loopback, even when a unit starts
// serve.ts directly with a LAN HOST: HOST is treated like the env source, replaced with a notice, never refused.
// The team_server read is guarded: a store that throws or does not answer in time is warned about and the asked
// host is kept, so a slow or broken store never stops the dashboard from listening.
import { teamServerBind } from "../cli/src/web-bind.ts";

/** How long boot waits on the team_server read before it keeps the asked host. */
const BOOT_TEAM_SERVER_READ_MS = 5_000;

export interface BootBindOptions {
  /** The HOST the unit asked for, loopback when it named none. */
  asked: string;
  /** Reads the team_server setting. */
  readTeamServer: () => Promise<string>;
  timeoutMs?: number;
  /** Where the notice and the warning go; console.error in production. */
  warn?: (message: string) => void;
}

export async function bootBind(opts: BootBindOptions): Promise<string> {
  const warn = opts.warn ?? ((m: string) => console.error(m));
  const ms = opts.timeoutMs ?? BOOT_TEAM_SERVER_READ_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let value: string;
  try {
    value = await Promise.race([
      opts.readTeamServer(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${ms}ms`)), ms);
      }),
    ]);
  } catch (err) {
    warn(`ob-dashboard: could not read the team_server setting (${(err as Error).message}); binding ${opts.asked} as asked`);
    return opts.asked;
  } finally {
    clearTimeout(timer);
  }
  if (value !== "true") return opts.asked;
  const bound = teamServerBind({ env: opts.asked });
  if (bound.notice) warn(bound.notice);
  return bound.bind;
}
