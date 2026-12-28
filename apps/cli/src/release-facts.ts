// The facts Jasper can give the shared release checks today, used by the Scoping page and the Scoped gate alike,
// so both pages give a release the same check results.
import { freezeChecks, type Check, type ReleaseFacts } from "../../../platform/state-machine/src/release-checks.ts";

export const NOT_RECORDED = "Not recorded in Jasper yet";
// These checks pass on empty input, but Jasper has no store for their records yet, so they fail closed.
export const UNRECORDED = new Set(["check-7", "check-8", "check-10", "recheck"]);
const ROLLOUT_STEPS = [0, 1, 2, 3];

type Recorded = Pick<ReleaseFacts, "popia" | "questions" | "risks" | "scope" | "requirements" | "criteria">;

export function jasperFacts(r: Recorded): ReleaseFacts {
  return {
    ...r,
    provider: false, sponsorAssignedByCeo: false, sensitiveDataPassed: false, discoveryBudgetRecorded: false,
    processValidated: false, mapValidated: false, namesAndPlacesOnly: false, baseline: {},
    sr1: { used: false }, sr4: { used: false }, sr2Approved: false, sources: [], claims: [], purposes: [],
    steps: ROLLOUT_STEPS.map((step) => ({ step, requiredConditions: [] })),
    conditions: [], scopeChangedOn: "", evidence: [], costRecorded: false, peopleConfirmed: false,
    usesProvider: false, providerTestsConfirmed: false, dependencies: [],
  };
}

// Frozen snapshots still use UNRECORDED until they carry immutable staff evidence.
export function jasperChecks(facts: ReleaseFacts, staff?: Pick<ReleaseFacts,"sr1"|"sr4">): Check[] {
  return freezeChecks({...facts,...staff}).map((c) => (UNRECORDED.has(c.id) && !(staff && c.id === "check-8") ? { ...c, pass: false, gaps: [...c.gaps, NOT_RECORDED] } : c));
}
