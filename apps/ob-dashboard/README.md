# ob-dashboard

The OB dashboard: the tracker's own web app. Bare `ob web` builds and serves it (on `:5050` unless `--port`
says otherwise). It has its own Home Screen app (manifest `id` `/ob`). See
[docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md#the-dashboard) for how it fits with the rest.

- `serve.ts` hosts the built app: the realtime socket (`/api/realtime`), the stamped `sw.js`, the static
  client and SSR. No consent pages and no WhatsApp routes. The ob API is its own
  handler (`createObApi` in `apps/cli/src/api/server.ts`) and is not mounted here. The request handling is `serve-handler.ts`, which `test/serve.test.ts` drives.
- Errors go to Sentry when its DSN is in the `ob secret` store (`apps/cli/src/sentry/report.ts`).
  `OMNISLASH_SENTRY_ENVIRONMENT` names the environment.
- Shared parts (realtime hook, PWA register, item drawer, guarded writes) come from
  `platform/dashboard-kit` by path. Nothing under `src/` opens the store itself: `serve.ts` opens it and
  hands the getter over with `provideStore` (`provided-store.ts`), and a server function
  reads it with `providedStore()`; a write wraps a kit write. A test provides a fixture store the same way.
  `vite dev` has no `serve.ts`, so a page that reads the store (`/alerts`) throws there; run the built app.
- Pages: `/` (To review and the ranked focus), `/focus` (Today’s Focus), `/queue`, `/alerts` (with ack and snooze), `/tokens` (the
  credential inventory with Check now and paste, and the WhatsApp pairing panel), `/models` (model routes and
  review readers), `/timeline`, `/machine` (the role state machine as a graph) and `/overview` (the same machine
  as persona swimlanes), plus `/schedules` and `/projects`.
- `components/ObFrame.tsx` groups pages under Work, Projects and Settings in one sidebar
  with fixed sections on desktop and one Menu on phones. All projects, My work, Steering
  and New request stay visible throughout the dashboard. Team selection follows `?team=`
  outside Projects. The picker stays available in Projects without filtering it. An absent team
  restores the tab choice. Empty and confirmed unknown teams clear it. The tab restores the last
  Projects workspace for the same staff member. Signed-in users see Live, Test for staff,
  the account and Sign out. Settings sits above the account at the bottom of the sidebar. The header
  keeps the brand, alert bell with its live count, connection badge and TEST marker in Test.
  Projects sign-in has no frame. Today’s Focus starts at All teams and keeps its team and project in its own URL without changing the shared tab choice.

Commands (moon): `bunx moon run ob-dashboard:build`, `ob-dashboard:test` (builds first; `bun test` over `test/`
and `src/`, then vitest for the happy-dom route tests in `src/route-tests/*.vitest.tsx`), `ob-dashboard:typecheck`.
Dev: `PORT=$(ob ports next -q --holder <you>) bunx moon run ob-dashboard:dev` (binds `--host`, on that port only).
Built: `ob web --port <n>` (ob-dashboard is what bare `ob web` serves).

## Today’s Focus

The read-only Work page shows a verified viewer’s day plan, active work, review and
tracker closures. For the dashboard server, set `OMNISLASH_FOCUS_EMAIL` to the
signed-in Jasper staff account authorized to see the plan, `OMNISLASH_FOCUS_HANDLE`
to its exact lowercase planner handle, and `OMNISLASH_FOCUS_TIME_ZONE` to the
planning timezone (for example, `Africa/Johannesburg`). A matching staff session
is required. Missing configuration or a mismatched viewer leaves the page
unavailable, with a link to Queue. The page reads an exact `day-focus:<handle>`
plan with today’s date in its title and uses the corresponding `focus:<handle>`
ticket tags. The server never derives the handle from the email address. Verify the
mapping with the intended staff member before rollout. A signed-out smoke check
can verify the served revision and Queue link only.

Plans, work and open dependencies must belong to eligible projects. Up next uses
Queue priority and rank within each project, including blocked candidates. It does
not imply that work can start. A queued or active build takes precedence over a
parallel review or landing. PR checks and reviews reflect recorded phases.
A human request alone does not indicate owner approval. Completed today uses the
local close date and excludes tickets that lost the tag.

## Local SmokeSlash check

Use a Linux checkout with Node, Bun and the browser lease available. From the
repository root, run `bun install --frozen-lockfile`. If Chromium is missing,
install the matching browser in the default cache with
`(cd apps/ob-dashboard && ob lease run cpu:browser -- bunx playwright install chromium)`.
The launcher copies build inputs to a private directory and excludes local dotenv files.

Run the following command from the repository root. It builds the dashboard
and runs the checks every time.

```sh
ob lease run cpu:browser -- bunx moon run ob-dashboard:smokeslash
```

SmokeSlash 0.1.1 evaluates six required application checks. Each Chromium
viewport (`desktop` and `phone`) runs these checks in fresh browser contexts.

- `focus` opens Today’s Focus as the synthetic planner and verifies the seeded
  goal and section counts of 15, 3, 2 and 2.
- `queue` follows the Queue link from Focus and finds a seeded ticket.
- `wrong-viewer` confirms a different signed-in account sees the unavailable
  message and no plan in the server response or hydrated page.

Keep the terminal summary as evidence. Success means six passes, zero missing
and exit 0. Append ` -- --without-focus` to the Moon command to clear the plan
for the Focus checks. Expect two `baseline_mismatch` failures, four passes and
exit 1. Remove the flag to restore the fixture. For `isolation_violation`, check
the viewer binding and both copies of the page. For missing results or
`check_execution_error`, check the build, browser install and local environment,
then run again. The command suppresses child output, traces, screenshots and
video. Never supply an origin or production credentials.

Each run gives Playwright a private home, temporary directory and loopback port
pair. The fixture starts a new server, seeds SQLite with UTC data and uses
`example.test` sessions. It inherits no service configuration. The browser
blocks other origins and service workers. The fixture refuses OAuth and these
read-only journeys send no messages. Playwright stops its server and browsers,
then the launcher removes the temporary directory on success or failure.
After a hard kill, confirm the processes belonging to that run have stopped
before removing only its `dashboard-smokeslash-*` directory under the system
temporary directory. The run leaves the checkout’s `dist` directory untouched.

This local check requires no hosted changes. It leaves the default Playwright
suite, deployed Jasper smoke and rollout checks unchanged. Full SmokeSlash
release verification requires six canonical isolation adapters, which these
application checks do not cover. To roll back, revert the opt-in task, its
tests, the development dependency and lockfile change, and these docs together.

## Manual Jasper smoke test

On the dashboard host, run as the service user with the deployment store settings,
master key and `chrome-headless-shell` on `PATH`. Use the full deployed commit ID.

Verified on Linux x64 with Chrome for Testing Headless Shell 160.0.8195.19.
Keep the extracted shell directory intact and enable the Chromium sandbox.
Bombadil 0.8.1 defaults to full Chrome even in headless mode, so the runner passes
`--headless --chrome-variant headless-shell` and ignores `CHROME` and `NO_SANDBOX`.
A missing shell or launch error leaves the revision unverified (exit 1).
There is no desktop fallback.

```sh
export PATH="/path/to/chrome-headless-shell-linux64:$PATH"
bun apps/ob-dashboard/smoke/run.ts \
  --origin https://omnislash.madangryscientist.com:5070 \
  --expect-sha "$DEPLOYED_SHA" --time-limit 1m --report smoke.json
```

The runner checks the served revision and requires a configured `jasper_signin_domain`.
It creates a session for Jasper smoke test directly, bypassing Google, and revokes it
on exit. The person stays for reuse. Normal sign-in also clears expired sessions.
By default Bombadil visits Jasper home and Steering without clicking controls or creating requests.

Add `--test-journey` to submit one synthetic request through the Test form. This
requires the Linux x64 Headless Shell version above and active staff eligibility
under the configured directory. No roles are granted. The runner verifies the
visible TEST marker, reloads Intake, checks the project's card, reads Scoping,
the gate and Steering at stage one, and checks the Live register for leaks.
Projects shows five cards per stage. A request outside that window fails proof.
The server accepts only the exact fixture bound to that session. It checks for
notifications by project and release, revokes the session before cleanup and
retains the audit event. If cleanup fails, inspect the marked Test record before
retrying with `bun apps/ob-dashboard/smoke/cleanup.ts --run-id <uuid>`.
A changed request or a dependent record prevents deletion.

The session cookie is visible in process arguments during the run. Use a trusted host.

Linux x64 only. The runner downloads Bombadil 0.8.1 on first use and checks its SHA-256
on every run, including with `--bombadil /path/to/bombadil`. The default budget is one
minute. JSON goes to stdout and optionally to `--report`. Exit 0 means all required steps passed,
2 means a property failed or a step was missed, and 1 means the run could not be verified.
Treat the five retained traces under `${XDG_STATE_HOME:-~/.local/state}/omnislash/smoke`
as private. Only one run can hold the lock there.

Run `ob lease run cpu:browser -- bunx moon run ob-dashboard:smoke-proof` from the repository
root to check the broken and fixed fixtures and the built dashboard with temporary SQLite.
The proof isolates the shell on PATH, checks both signed-in pages, suppresses client
JavaScript to trigger `jasperHydrates` (exit 2), then removes the shell from PATH
(exit 1). It also exercises failed and lost saves, redirects, a hidden marker,
timeout, unsafe cleanup and a revision mismatch. The Test journey accepts empty and
populated Steering pages and rejects a page with neither state or one listing the
smoke fixture. Each case checks for leftover
sessions and requests and verifies unrelated Test and Live records.
Only a loopback HTTP origin on 127.0.0.1 with an explicit port accepts and requires
`--test-store <sqlite file>`. Use a disposable database.
