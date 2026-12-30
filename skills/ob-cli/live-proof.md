# Prove a CLI change with an isolated tracker

Use a disposable checkout and a new scratch database for each run. Keep the installed client and live tracker untouched. Set WT to the absolute checkout path and run the following in a fresh shell. An API override takes precedence over the URL file. Neither `--local` nor `OB_REMOTE=0` alone disables API requests.

```bash
set -eu
: "${WT:?set WT to the checkout}"
export WT
cd "$WT"
PROOF=$(mktemp -d)
export PROOF
unset OMNISLASH_API
export OMNISLASH_API_URL_FILE="$PROOF/no-such-file"
export OMNISLASH_STORE=sqlite OMNISLASH_DB="$PROOF/proof.sqlite"
export OMNISLASH_DB_CREATE=1 OB_REMOTE=0
proof_cli() {
  bun -e 'const {resolveApiBase}=await import(process.env.WT+"/apps/cli/src/api/config.ts");
    const e=process.env;
    if(resolveApiBase() !== null || e.OMNISLASH_STORE !== "sqlite" ||
       e.OMNISLASH_DB !== e.PROOF+"/proof.sqlite" || e.OB_REMOTE !== "0") process.exit(1)' || return 1
  bun "$WT/apps/cli/src/index.ts" "$@"
}
proof_cli list -q
test -f "$PROOF/proof.sqlite"
proof_cli t3 team add proof --icon 🧪 --display-name Proof
proof_cli project add demo --kind side --team proof
proof_cli add "scratch" --type task --project demo --kind side
proof_cli list -q
```

Stop on any failed check or unexpected data. Confirm the scratch item is present in the new database. A file alone proves nothing. Use only `proof_cli` in that shell. Compare baseline and candidate with the same fixture in separate fresh shells and directories. Record revisions, exit status, observed results and cleanup. If a real write is suspected, stop and report the affected records before attempting any repair.

## Handoff and queue proofs

The scratch database does not isolate T3, role delivery, Git hosting or processes. For ordinary handoffs use the injected inbox and delivery doubles in `platform/cli-coord/test/t3-readying-note-1133.test.ts` and the dispatcher cases in `platform/cli-core/test/api-spinoff-dispatcher.test.ts`. Check the Sentinel destination for ordinary team builds, Architect for spike answers and dispatcher for scoped routes. A registered agent alone cannot constrain role delivery.

If the acceptance criteria require real queue delivery, first verify the resolved T3 server, team, role, open run and exact receiving thread in an isolated test environment you control. Disable automatic role starts and fallback delivery there. Stop if any destination or launch path is uncontrolled. Use synthetic data and a unique marker. Capture the queue before sending, verify the exact held message, withdraw only its returned queuedRunId and compare the remaining queue with the baseline. Preserve unrelated messages and report any delivery you cannot account for. Never start a real Builder or use a live team as a fixture.
