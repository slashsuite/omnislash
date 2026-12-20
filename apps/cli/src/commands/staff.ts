import { refuseUnreadFlags } from "./capture.ts";
import type { Ctx } from "../ctx.ts";
import { UsageError } from "../errors.ts";
import { print } from "../output.ts";
import { staffAdmin } from "../staff-admin.ts";

type Admin = ReturnType<typeof staffAdmin>;
type List = Awaited<ReturnType<Admin["list"]>>;
type Row = List["roles" | "projectRoles" | "grants"][number];
function render(row: Row) {
  if ("kind" in row) {
    const scope = [row.release_id, row.role, row.decisions && JSON.parse(row.decisions).join(",")].filter(Boolean);
    return [`#${row.id}`, row.kind, row.grantee, ...scope, ...(row.ends_at ? ["until", row.ends_at] : [])].join(
      " ",
    );
  }
  return ("initiative_key" in row ? row.initiative_key + " " : "") + row.role + " " + row.email;
}

export function cmdStaff(ctx: Ctx) {
  return runStaff(ctx, staffAdmin(ctx.store ?? ctx.db));
}

export async function runStaff(ctx: Pick<Ctx, "args" | "flags" | "mode">, io: Admin) {
  const [sub, ...args] = ctx.args;
  const [first, second, third] = args;
  const f = ctx.flags;
  const json = ctx.mode === "json";
  function check(count: number, ...allowed: string[]) {
    if (args.length !== count) throw new UsageError(`Expected ${count} arguments for staff ${sub}`);
    refuseUnreadFlags(`staff ${sub}`, f, allowed);
  }
  if (sub === "list") {
    check(0);
    const list = await io.list();
    print(
      json
        ? JSON.stringify(list)
        : [
            `directory: ${list.directory.detail}`,
            ...[...list.roles, ...list.projectRoles, ...list.grants].map(render),
          ].join("\n"),
    );
    return;
  }
  if (sub === "resolve") {
    check(1, "release", "decision", "made-by");
    if (f.decision && f.decision.length > 1) throw new UsageError("Supply one --decision");
    const actor = await io.resolve({
      email: first,
      releaseId: f.release,
      decision: f.decision?.[0],
      madeBy: f["made-by"],
    });
    if (json) print(JSON.stringify(actor));
    else if (!actor) print("no active staff authority");
    else
      print(
        [
          actor.email,
          "company roles: " + actor.companyRoles.join(", "),
          "roles: " + actor.roles.join(", "),
          ...(actor.deputy ? [`deputy: ${actor.deputy.holder} ${actor.deputy.role}`] : []),
          "accountable: " + actor.accountable,
        ].join("\n"),
      );
    return;
  }
  const by = f.by;
  let row: Row;
  switch (sub) {
    case "bootstrap-ceo":
      check(1);
      row = await io.bootstrapCeo({ email: first });
      break;
    case "role":
      check(3, "by");
      if (first !== "set" && first !== "end") throw new UsageError("Expected staff role set or end");
      row = await io[first === "set" ? "setRole" : "endRole"]({ by, role: second, email: third });
      break;
    case "assign":
      check(3, "by");
      row = await io.assign(first!, { by, role: second, email: third });
      break;
    case "unassign":
      check(2, "by");
      row = await io.unassign(first!, { by, role: second });
      break;
    case "grant":
      check(2, "by", "role", "release", "decision", "until", "reason");
      row = await io.grant({
        by,
        kind: first,
        grantee: second,
        releaseId: f.release,
        role: f.role,
        decisions: f.decision,
        endsAt: f.until,
        absenceReason: f.reason,
      });
      break;
    case "revoke":
      check(1, "by", "reason");
      row = await io.revoke(first!, { by, reason: f.reason });
      break;
    default:
      throw new UsageError("Expected staff list, resolve, bootstrap-ceo, role, assign, unassign, grant or revoke");
  }
  print(json ? JSON.stringify(row) : render(row));
}
