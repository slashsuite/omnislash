import { intakeCommands, scopingCommands, isRequestRef } from "./request-ref.ts";
import { constants, closeSync, fstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ApiCtx } from "./api/client-handlers.ts";
import { AppError, UsageError } from "./errors.ts";
import { print } from "./output.ts";

export function sessionPath(base: string) {
  return join(process.env.HOME || homedir(), ".ob-session-" + createHash("sha256").update(base).digest("hex"));
}

export function readSession(path: string) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600)
      throw new AppError("Session file must be owned by you and have mode 0600");
    const token = readFileSync(fd, "utf8");
    if (/^[a-f0-9]{64}$/.test(token)) return token;
  } catch (error) {
    if (error instanceof AppError) throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  throw new AppError("Run ob signin first");
}

function saveSession(path: string, token: string) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, token, { flag: "wx", mode: 0o600 });
  renameSync(tmp, path);
}

export function personCommand(command: "signin" | "signout" | "whoami" | "review-intake") {
  return async ({ client, args, flags, mode }: ApiCtx) => {
    if (flags.email !== undefined || flags.by !== undefined || args.length !== (command === "review-intake" ? 1 : 0))
      throw new UsageError("Use the signed-in identity and only the documented arguments");
    const done = (message: string) => print(mode === "json" ? JSON.stringify({ ok: true }) : message);
    const path = sessionPath(client.base);
    if (command === "signin") {
      const dashboard = process.env.OMNISLASH_PROJECTS_URL;
      const url = dashboard ? new URL("/projects/cli-sign-in", dashboard).href : "/projects/cli-sign-in on your Projects dashboard";
      const { device, code } = await client.request<{ device: string; code: string }>("POST", "/person/start");
      const prompt = `Open ${url} and approve code ${code} within 10 minutes.`;
      if (mode === "json") process.stderr.write(prompt + "\n");
      else print(prompt);
      const end = Date.now() + 600000;
      while (Date.now() < end) {
        await Bun.sleep(3000);
        const { token } = await client.request<{ token: string | null }>("POST", "/person/poll", { device }, [device]);
        if (token) {
          saveSession(path, token);
          done("Signed in. Run ob whoami to check the account.");
          return;
        }
      }
      throw new AppError("Approval expired. Run ob signin again.");
    }
    const token = readSession(path);
    if (command === "whoami") {
      const person = await client.person<{ name: string; email: string }>(command, token);
      print(mode === "json" ? JSON.stringify(person) : `${person.name} <${person.email}>`);
    } else if (command === "signout") {
      await client.person(command, token);
      unlinkSync(path);
      done("Signed out");
    } else {
      let body;
      try { body = JSON.parse(args[0]!); }
      catch { throw new UsageError("Expected an Intake review JSON object"); }
      await client.person(command, token, body);
      done("Intake review saved");
    }
  };
}

export async function editIntakeCommand({ client, args, flags, mode }: ApiCtx) {
  const [, ref, file] = args;
  if (!file || args.length !== 3 || flags.by !== undefined || flags.email !== undefined)
    throw new UsageError("usage: ob project edit PRJ-n[/Rm] <file.json> [--json] as the signed-in requester");
  const token = readSession(sessionPath(client.base));
  let fields: unknown;
  try { fields = await Bun.file(file).json(); }
  catch { throw new UsageError(`Cannot read ${file} as JSON`); }
  type Result = Awaited<ReturnType<typeof import("./release-intake.ts").editIntake>>;
  const result = await client.person<Result>("edit-intake", token, { ref, fields });
  const detail = result.reviewReopened ? `Changed ${result.changed.join(", ")}. Intake review is open for this revision.` : "No change.";
  print(mode === "json" ? JSON.stringify(result) : `${result.ref}  revision ${result.revision}  ${detail}`);
}

async function file(path: string): Promise<unknown> {
  try { return await Bun.file(path).json(); }
  catch { throw new UsageError(`Cannot read ${path} as JSON`); }
}
export async function intakeCommand({ client, args, flags, mode }: ApiCtx, type: keyof typeof intakeCommands) {
  const [, ref, ...values] = args;
  const [first, second] = values;
  if (Object.hasOwn(scopingCommands, type)) {
    const read = type === "scoping";
    const subcommand = type === "measure" || type === "plan" || type === "item" || type === "pack" || type === "staff-rule";
    const sign = type === "measure" && first === "sign";
    if (!isRequestRef(ref) || flags.by !== undefined || flags.email !== undefined || flags.revision !== undefined ||
      (read ? flags.version !== undefined : !flags.version) ||
      values.length !== (read ? 0 : subcommand && !sign ? 2 : 1) ||
      (type === "measure" && !sign && first !== "define" && first !== "limits") ||
      (type === "item" && first !== "add" && first !== "set") ||
      (type === "pack" && first !== "record" && first !== "check") ||
      (type === "staff-rule" && !["record", "date", "approve", "unused", "delete"].includes(first!)) ||
      (type === "plan" && first !== "fallback" && first !== "incident"))
      throw new UsageError(`usage: ob project ${type} REF ${intakeCommands[type][0]}`);
    const token = readSession(sessionPath(client.base));
    const action = { type, ...(subcommand && { kind: first }), ...(!read && { version: flags.version }),
      ...(!read && !sign && { data: await file(values.at(-1)!) }) };
    const result = await client.person<{ signedAs?: string; key?: string }>("scoping", token, { ref, action });
    if (mode !== "json" && result.key) return print(result.key);
    if (mode !== "json" && result.signedAs)
      return print(`${ref}  measure signed as ${result.signedAs === "pm" ? "PM" : "business owner"}`);
    return print(mode === "json" ? JSON.stringify(result) : read ? JSON.stringify(result, null, 2) : `${ref}  ${type} saved`);
  }
  if (type === "solo") {
    if (!isRequestRef(ref) || ref.includes("/") || flags.by !== undefined || flags.email !== undefined ||
        (first !== "on" && first !== "off") || values.length !== (first === "on" ? 3 : 2))
      throw new UsageError("usage: ob project solo PRJ-n on <email> <reason> | off <reason>");
    const result = await client.person("solo", readSession(sessionPath(client.base)), {
      ref, mode: first, ...(first === "on" && { email: second }), reason: values.at(-1),
    });
    return print(mode === "json" ? JSON.stringify(result) : `${ref}  Solo mode ${first}`);
  }
  if (type === "process" || type === "process-save" || type === "process-validate" || type === "sr1"
    || type === "baseline-collect" || type === "baseline-totals" || type === "baseline-sign"
    || (type === "advance" && flags.version !== undefined)) {
    const revision = type === "process-save" || type === "process-validate";
    const version = !revision && type !== "process";
    const count = revision || type === "sr1" || type === "baseline-totals" ? 1 : 0;
    if (!isRequestRef(ref) || flags.by !== undefined || flags.email !== undefined || values.length !== count
      || (revision ? !/^(0|[1-9]\d*)$/.test(flags.revision ?? "") : flags.revision !== undefined)
      || (version ? !flags.version : flags.version !== undefined)
      || (type === "process-validate" && first !== "process" && first !== "data")
      || (type === "sr1" && first !== "record" && first !== "approve"))
      throw new UsageError(`usage: ob project ${type} REF ${intakeCommands[type][0]} as the signed-in person`);
    const token = readSession(sessionPath(client.base));
    const action = {
      type: { process: "show", "process-save": "save", "process-validate": first, sr1: first,
        "baseline-collect": "collect", "baseline-totals": "totals", "baseline-sign": "sign", advance: "agree" }[type],
      ...(revision && { revision: Number(flags.revision) }),
      ...(version && { version: flags.version }),
      ...(type === "process-save" && { evidence: await file(first!) }),
      ...(type === "baseline-totals" && { totals: await file(first!) }),
    };
    type Result = Awaited<ReturnType<typeof import("./person-process.ts").personProcess>>;
    const result = await client.person<Result>("process", token, { ref, action });
    if (mode === "json") return print(JSON.stringify(result));
    if ("ok" in result) return print(`${ref}  ${type} saved`);
    return print(JSON.stringify(result, null, 2));
  }
  const discovery = type === "discovery" || type === "discovery-save";
  if (discovery && Object.keys(flags).some(key => key !== "json"))
    throw new UsageError("Use only --json and the signed-in identity. Save controls belong in the file.");
  const read = type === "discovery" || type === "intake" || type === "popia";
  const single = type === "popia-record" || type === "popia-sign" || type === "popia-reopen";
  const count = read || type === "advance" || type === "overlap-check" ? 0 : single ? 2 : 1;
  if (!isRequestRef(ref) || flags.by !== undefined || flags.email !== undefined
    || (type === "popia-mark" ? !values.length : values.length !== count))
    throw new UsageError(`usage: ob project ${type} REF ${intakeCommands[type][0]} as the signed-in person`);
  const token = readSession(sessionPath(client.base));
  function revision(key: "revision" | "item-revision") {
    const n = flags[key];
    if (typeof n !== "string" || !/^[1-9]\d*$/.test(n) || !Number.isSafeInteger(Number(n)))
      throw new UsageError(`--${key} requires a positive integer`);
    return Number(n);
  }
  if (type === "overlap-check" && (!flags.checked || !flags.due))
    throw new UsageError("overlap-check requires --checked and --due (YYYY-MM-DD)");
  const action = type === "discovery-save"
    ? { ...(await import("./person-intake.ts")).discoveryInput(await file(first!)), type }
    : { type, ...(!read && { revision: revision("revision") }),
    ...(type === "overlap-check" && { checkedOn: flags.checked, dueOn: flags.due }),
    ...(type === "overlap-match" && { match: await file(first!) }),
    ...(type === "popia-mark" && { ids: values }),
    ...(single && { id: first, itemRevision: revision("item-revision"), value: type === "popia-record" ? await file(second!) : second }),
    ...((type === "budget" || type === "reject" || type === "send-back") && { text: first }),
  };
  type Result = Awaited<ReturnType<typeof import("./person-intake.ts").personIntake>>;
  const result = await client.person<Result>("intake", token, { ref, action });
  if (mode === "json") return print(JSON.stringify(result));
  if ("ok" in result) return print(`${ref}  ${type} saved`);
  if ("expected" in result) {
    return print([
      "Will discovery use any real personal information beyond routine OmniSlash project administration?",
      `${ref}  revision ${result.revision}  version ${result.version}  expected ${result.expected || "(unavailable, cannot save)"}`,
      "Recorded history only. This does not establish current authorization for collection or processing.",
      ...result.history.map(row => [
        `version ${row.version}  revision ${row.request_revision}  person ${row.person_id}  ${row.recorded_at}`,
        row.answer === "no" ? "No additional personal information for discovery" : row.answer,
        `Scope: ${row.scope}`,
        row.answer === "yes" ? `Information: ${row.information}  Purpose: ${row.purpose}  Selected: ${row.selected_ids}` : `Reason: ${row.reason}`,
      ].join("\n")),
    ].join("\n"));
  }
  if ("rows" in result) {
    print([`${result.initiative}/${result.release}  revision ${result.revision}`, result.readOnly,
      ...result.rows.map(row => `${row.id}  revision ${row.revision}  ${row.name}  ${row.status}${row.discovery ? "  discovery" : ""}`),
    ].filter(Boolean).join("\n"));
    return;
  }
  const { overlap } = result;
  print([`${result.release.id}  revision ${result.request?.revision ?? "none"}`,
    ...result.checks.map(c => `${c.pass ? "pass" : "open"}  ${c.label}`),
    `Hold: ${result.hold ? "open" : "none"}`, `Budget: ${result.budget?.value ?? "none"}`,
    overlap ? `Overlap check ${overlap.id}  ${overlap.checked_on}  due ${overlap.due_on}` : "Overlap check: none",
    ...(overlap?.matches ?? []).map(m => `${m.kind}  ${m.target}  ${m.note}  ${m.recorded_on}`),
  ].join("\n"));
}
