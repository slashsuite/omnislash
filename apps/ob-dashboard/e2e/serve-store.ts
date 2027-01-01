import { AsyncLocalStorage } from "node:async_hooks";
import fs, * as fsExports from "node:fs";
import { mock } from "bun:test";
import { loadModelsFile } from "../../cli/src/models-file.ts";
import { countersPath, emptyCounters, MODELS_FILE } from "./world.ts";
import { fileURLToPath } from "node:url";
import { and, eq, gte, inArray, or, sql } from "../../cli/src/db/orm.ts";
import { createSidecar } from "../../cli/src/realtime.ts";
import { provideStore } from "../provided-store.ts";
import { createObHandler } from "../serve-handler.ts";
import type { Store } from "../../cli/src/db/store.ts";

// Only these release tables can establish a workspace from a direct key.
// Match each placeholder to its predicate. A job name or a title is never a scope.
const scopedTables = new Set([
  "initiative", "initiative_release", "planning_detail", "popia_item", "measure_revision", "held_input",
  "staff_record", "pack_revision", "scoping_record", "project_role", "package_snapshot", "evidence_confirmation",
  "process_revision", "overlap_check", "release_intake", "intake_budget", "intake_decision", "check_deadline",
  "event", "snapshot_item", "snapshot_signature", "baseline_revision", "baseline_signature", "project_solo",
  "measure_signature", "process_validation", "steering_decision", "capability_need",
]);

// A bound Hub release cannot vouch for the Jasper side of an OR. On the
// disposable SQLite connection replay the read with the same filters and
// pagination, projecting source and payload even for a cursor-only lookup.
function testJournal(db: Store["sqlite"], query: string, params: unknown[]) {
  if (!db || !params.every(p => typeof p === "string" || typeof p === "number")) return false;
  const release = params.find(p => typeof p === "string" && /^TEST-\d+\/R\d+$/.test(p));
  if (typeof release !== "string") return false;
  const [initiative, name] = release.split("/");
  // Overlap checks count duplicates across releases. Both the check and its
  // duplicate count must bind the same ID, with Test ownership on the count.
  if (params.includes("scoping.overlap")) {
    const field = (match: string) => 'case when instr("event"."payload", char(0)) > 0 then 0 ' +
      'when json_valid("event"."payload") then (select ' + match + ' from json_each("event"."payload") where key = ? order by id desc limit 1) ' +
      'when length("event"."payload") > 2000 then scoping_json_match("event"."payload", ?, ?) else 0 end';
    const check = '("event"."source" = ? and "event"."type" = ? and ' +
      field(`case when type = 'real' then scoping_json_match("event"."payload", ?, ?) else type = 'integer' and atom = ? end`) + ')';
    const expected = 'select "actor", "ts", "payload" from "event" where (' + check + ' and ' +
      field("type = 'text' and atom = ?") + ' and ((select count(*) from "event" inner join "initiative_release" ' +
      'on "initiative_release"."id" = case when instr("event"."payload", char(0)) = 0 then scoping_release("event"."payload") end ' +
      'inner join "initiative" on "initiative"."key" = "initiative_release"."initiative_key" where (' + check +
      ' and "initiative"."workspace" = ? and "initiative"."key" glob ? and substr("initiative"."key", ?) ' +
      `not glob '*[^0-9]*' and "initiative_release"."id" = "initiative"."key" || '/R' || "initiative_release"."seq"))) = 1)`;
    const id = params[3];
    const keys = ["jasper", "scoping.overlap", "checkId", id, id, "checkId", "checkId", id];
    const bindings = [...keys, release, "release", "release", release, ...keys, "test", "TEST-[0-9]*", 6];
    if (query.replace(/\s+/g, " ") !== expected || !Number.isSafeInteger(id) ||
      params.length !== bindings.length || !bindings.every((value, i) => params[i] === value)) return false;
    return db.query<{ payload: string }, (number | string)[]>(query).all(...params)
      .every(row => JSON.parse(row.payload)?.release === release);
  }
  if (/\bnot\b/i.test(query)) return false;
  const from = query.indexOf(' from "event" ');
  if (!query.startsWith("select ") || from < 0 || !/^ from "event" (?:"event" )?where /.test(query.slice(from)) ||
    !query.includes("json_each(") || /\bjoin\b/i.test(query)) return false;
  const fields = query.slice(7, from).split(", ");
  if (!fields.every(field => /^(?:"event"\.)?"(?:id|ts|source|actor|payload)"$/.test(field))) return false;
  // A nested read can depend on Live rows even when the outer event is Test.
  const nested = query.slice(from + ' from "event" '.length).replace(/\s+/g, " ");
  const guardedPayload = 'case when instr("event"."payload", char(0)) = 0 and json_valid("event"."payload") then "event"."payload" end';
  for (const match of nested.matchAll(/\bfrom\b/gi)) {
    const source = nested.slice(match.index);
    // WHERE must immediately follow the iterator. A comma can introduce a second table.
    if (source.startsWith('from json_each("event"."payload") where key = ?') ||
      source.startsWith(`from json_each(${guardedPayload}) where key = ?`)) continue;
    const index = nested.slice(0, match.index).split("?").length - 1;
    if (source.startsWith('from "package_snapshot" where "package_snapshot"."release_id" = ?)') &&
      params[index] === release) continue;
    if (source.startsWith('from "planning_detail" where ("planning_detail"."initiative" = ? and "planning_detail"."release" = ?))') &&
      params[index] === initiative && params[index + 1] === name) continue;
    return false;
  }
  const activity = params.includes("history.imported");
  if (activity && !(params.includes("jasper.write") && params.includes("target") && params.includes("release") &&
    query.includes('from "package_snapshot"') && query.includes('from "planning_detail"'))) return false;
  if (!activity && !params.includes("release.refused")) return false;
  const rows = db.query<{ source: string; type: string; payload: string }, (number | string)[]>(
    // Append ownership fields so positional ORDER BY still refers to the original columns.
    query.slice(0, from) + ', "event"."source", "event"."type", "event"."payload"' + query.slice(from),
  ).all(...params);
  return rows.every(row => {
    let data;
    try { data = JSON.parse(row.payload); } catch { return false; }
    if (row.source === "hub") return row.type === "history.imported" && data?.release === release;
    if (row.source !== "jasper") return false;
    if (!activity) return data?.release === release;
    const target = data?.target;
    if (row.type !== "jasper.write" || typeof target !== "string") return false;
    if (target.startsWith("snapshot:")) return !!db.query(
      "select 1 from package_snapshot where id = ? and release_id = ?",
    ).get(target.slice(9), release);
    if (target.startsWith("planning:") && !target.startsWith("planning:" + release + ":")) return !!db.query(
      "select 1 from planning_detail where item_id = ? and initiative = ? and release = ?",
    ).get(target.slice(9), initiative!, name!);
    return [release, "intake:" + release, "process:" + release, "release:" + release].includes(target) ||
      target.startsWith(release + "/") || ["planning", "staff-record", "measure", "baseline"].some(
        kind => target.startsWith(kind + ":" + release + ":"),
      );
  });
}

// Only the known foreign-key joins propagate the outer workspace predicate.
const register = 'from "initiative_release" inner join "initiative" on "initiative_release"."initiative_key" = "initiative"."key"';
const scopedJoins = new Set([
  'from "initiative" inner join "initiative_release" on "initiative_release"."initiative_key" = "initiative"."key"',
  'from "initiative" inner join "initiative_release" on "initiative"."key" = "initiative_release"."initiative_key"',
  'from "initiative_release" inner join "initiative" on "initiative"."key" = "initiative_release"."initiative_key"',
  'from "initiative_release" inner join "initiative" on "initiative_release"."initiative_key" = "initiative"."key"',
  'from "initiative_release" left join "package_snapshot" on "package_snapshot"."release_id" = "initiative_release"."id"',
  'from "measure_signature" inner join "signin_person" on "signin_person"."id" = "measure_signature"."person_id" ' +
    'inner join "initiative_release" on "initiative_release"."id" = "measure_signature"."release_id" ' +
    'inner join "project_role" on ("project_role"."id" = "measure_signature"."assignment_id" and "project_role"."initiative_key" = "initiative_release"."initiative_key")',
  'from "overlap_check" left join "overlap_match" on "overlap_check"."id" = "overlap_match"."check_id"',
  'from "pack_revision" left join "pack_review" on "pack_review"."revision_id" = "pack_revision"."id"',
  'from "package_snapshot" inner join "initiative_release" on "package_snapshot"."release_id" = "initiative_release"."id"',
  'from "planning_detail" inner join "item" on "item"."id" = "planning_detail"."item_id"',
  'from "project_role" inner join "initiative_release" on "initiative_release"."initiative_key" = "project_role"."initiative_key"',
  'from "staff_record" inner join "initiative_release" on "staff_record"."release_id" = "initiative_release"."id"',
]);

// The latest revision and its parent each bind the release and area.
const deadlineFilter = ' where ("check_deadline"."release_id" = ? and "check_deadline"."area" = ?)';
const deadlines = 'select "check_deadline"."check_id", "check_deadline"."revision", "check_deadline"."due_on" ' +
  'from "check_deadline" inner join (select "check_id", max("revision") as "latest_revision" from "check_deadline"' +
  deadlineFilter + ' group by "check_deadline"."check_id") "latest" on ("check_deadline"."check_id" = "latest"."check_id" ' +
  'and "check_deadline"."revision" = "latest_revision")' + deadlineFilter;

// The snapshot foreign key alone does not establish ownership. Check which
// documents the real join admits, even when their reference is null.
function testSnapshot(db: Store["sqlite"], query: string, params: unknown[]) {
  if (!db || !params.every(p => typeof p === "string" || typeof p === "number")) return false;
  const [key, , release, seq] = params;
  if (typeof key !== "string" || !/^TEST-\d+$/.test(key) || !Number.isSafeInteger(seq) || release !== key + "/R" + seq) return false;
  const bindings = [key, "test", release, seq, key, "", "moving", "jasper-live", "jasper-test", "jasper-test",
    "jasper-test", "jasper-test", "jasper-test", "Projects (Test)", "side", "active", "reference", "planning", "popia", release];
  if (params.length !== bindings.length || !bindings.every((value, i) => params[i] === value)) return false;
  const from = query.indexOf(' from "package_snapshot" ');
  const joins = ' from "package_snapshot" left join "item" on ("item"."id" = "package_snapshot"."doc_item_id" and ' +
    '"item"."project_id" in (select "project"."id" from "project" inner join "initiative" on ("initiative"."key" = ? and ' +
    '"initiative"."workspace" = ?) inner join "initiative_release" on ("initiative_release"."initiative_key" = "initiative"."key" ' +
    'and "initiative_release"."id" = ? and "initiative_release"."seq" = ?) where ("project"."id" in (select min("item"."project_id") ' +
    'from "planning_detail" left join "item" on "item"."id" = "planning_detail"."item_id" where "planning_detail"."initiative" = ? ' +
    'having (count("item"."project_id") = count(*) and min("item"."project_id") = max("item"."project_id"))) and "project"."id" <> ? ' +
    'and "project"."status" <> ? and ("project"."id" not in (?, ?) or ("project"."id" = ? and "project"."name" = ? and not exists ' +
    '(select "id" from "project" where ("project"."name" = ? and "project"."id" <> ?)) and "project"."display_name" = ? and ' +
    '"project"."kind" = ? and "project"."status" = ? and "project"."group_name" is null and "project"."key" is null and ' +
    '"project"."git_remote" is null)))) and "item"."type" = ?) left join "snapshot_item" on ("snapshot_item"."snapshot_id" = ' +
    '"package_snapshot"."id" and "snapshot_item"."source" in (?, ?)) where "package_snapshot"."release_id" = ? ' +
    'group by "package_snapshot"."id", "item"."ref" order by "package_snapshot"."n" desc';
  if (from < 0 || query.slice(from) !== joins ||
    !/^select (?:"package_snapshot"\."[a-z_]+", )+"item"\."ref", count\("snapshot_item"\."key"\)$/.test(query.slice(0, from))) return false;
  const rows = db.query<{ owner: string | null; kind: string | null }, (string | number)[]>(
    'select "item"."project_id" as owner, "item"."type" as kind' + query.slice(from),
  ).all(...params);
  const owners = db.query<{ owner: string | null }, [string]>(`
    select distinct item.project_id as owner from planning_detail d
    left join item on item.id = d.item_id where d.initiative = ?
  `).all(key);
  return rows.every(({ owner, kind }) => kind === null ||
    (kind === "reference" && owner !== null && owner !== "jasper-live" && owners.length === 1 && owners[0]?.owner === owner));
}

function testPredicate(table: string, sql: string, params: unknown[], db: Store["sqlite"]) {
  if (table === "package_snapshot" && sql.includes('left join "item"')) return testSnapshot(db, sql, params);
  if (!scopedTables.has(table) || /\b(?:union|except|intersect)\b/i.test(sql)) return false;
  if (table === "event") return testJournal(db, sql, params);
  if (/\bnot\b/i.test(sql)) return false;
  if (table === "process_validation") {
    return sql === 'select "release_id", "revision", "owner", "signed_by", "signed_at" from "process_validation" ' +
      'where ("process_validation"."release_id" = ? and "process_validation"."revision" >= ?)' &&
      params.length === 2 && typeof params[0] === "string" && /^TEST-\d+\/R\d+$/.test(params[0]) &&
      Number.isSafeInteger(params[1]);
  }
  if (sql === deadlines) return typeof params[0] === "string" && /^TEST-\d+\/R\d+$/.test(params[0]) &&
    params[0] === params[2] && params[1] === params[3];
  if (/\bselect\b/i.test(sql.replace(/^select /, ""))) return false;
  if (table === "held_input") {
    const targetFilter = ' and ("held_input"."target" = ? or substr("held_input"."target", 1, length(?)) = ?))';
    const read = 'select 1 from "held_input" where ("held_input"."state" = ?' + targetFilter + ' limit ?';
    const expiry = 'update "held_input" set "body" = ?, "state" = ?, "decided_by" = ?, "decided_at" = ?' +
      ' where ("held_input"."state" = ? and "held_input"."expires_at" <= ?' + targetFilter + ' returning "id", "target", "kind"';
    if (sql !== read && sql !== expiry) return false;
    const index = sql === read ? 1 : 6;
    const target = params[index];
    return typeof target === "string" && /:TEST-\d+\/R\d+/.test(target) &&
      params[index + 1] === target + ":" && params[index + 2] === target + ":";
  }

  // Accept only positive conjuncts in the outer WHERE. Scope in a projection,
  // a subquery or one alternative of an OR does not constrain the result.
  const start = sql.indexOf(" where ");
  if (start < 0) return false;
  const from = sql.slice(sql.indexOf("from "), start);
  if (!scopedJoins.has(from) && !new RegExp('^from "' + table + '"(?: "[a-zA-Z_]+")?$').test(from)) return false;
  const where = sql.slice(start + 7).split(/ order by | group by | limit /)[0]!;
  const clause = where.startsWith("(") && where.endsWith(")") ? where.slice(1, -1) : where;
  let index = sql.slice(0, start).split("?").length - 1;
  let scoped = false;
  for (const term of clause.split(" and ")) {
    const match = /^"([a-zA-Z_]+)"\."([a-z_]+)" (?:= \?|is null|in \(\?(?:, \?)*\))$/.exec(term);
    if (!match) return false;
    const end = index + term.split("?").length - 1;
    const values = params.slice(index, end);
    index = end;
    if (!values.length) continue;
    const [, source, field] = match;
    if (source === "initiative" && field === "workspace") {
      scoped = from === register && values.length === 1 && values[0] === "test";
    } else if (field === "snapshot_id" || (source === "package_snapshot" && field === "id")) {
      // Neither the snapshot nor its children can establish ownership by ID.
      if (!db || !values.every(id => {
        if (typeof id !== "string" || !/^TEST-\d+\//.test(id)) return false;
        const snapshot = db.query<{ release_id: string }, [string]>(
          "select release_id from package_snapshot where id = ?",
        ).get(id);
        if (!snapshot || !/^TEST-\d+\/R\d+$/.test(snapshot.release_id)) return false;
        return !!db.query(`select 1 from initiative_release r join initiative i on i.key = r.initiative_key
          where r.id = ? and r.id = i.key || '/R' || r.seq and i.workspace = 'test'`).get(snapshot.release_id);
      })) return false;
      scoped = true;
    } else if (["initiative", "initiative_key", "release_id"].includes(field!) ||
      (source === "initiative" && field === "key") ||
      (field === "id" && source === "initiative_release")) {
      if (!values.every(v => typeof v === "string" && /^TEST-\d+(?:\/|$)/.test(v))) return false;
      scoped = true;
    }
  }
  return scoped;
}

// Exact disposable identity reads. A join or scalar subquery can read Live
// records even when the first table is an authorization table.
const identityReads = new Set([
  'select "name", "google_sub" from "signin_person" where "signin_person"."id" = ?',
  'select "id", "email", "role", "set_by", "set_at", "ended_at", "ended_by" from "staff_role" where ("staff_role"."email" = ? and "staff_role"."role" = ? and "staff_role"."ended_at" is null)',
  'select "email" from "signin_person" where "signin_person"."id" = ?',
  'select "email", "name" from "signin_person" where "signin_person"."email" in (?)',
  'select "google_sub" from "signin_person" where "signin_person"."id" = ?',
  'select "id", "email", "role", "set_by", "set_at", "ended_at", "ended_by" from "staff_role" where ("staff_role"."email" = ? and "staff_role"."ended_at" is null)',
  'select "id", "email", "role", "set_by", "set_at", "ended_at", "ended_by" from "staff_role" where ("staff_role"."role" = ? and "staff_role"."ended_at" is null)',
  'select "id", "google_sub", "email", "name", "hd", "created_at", "last_signin_at" from "signin_person" where "signin_person"."id" = ?',
  'select "id", "kind", "grantee", "release_id", "role", "decisions", "holder", "holder_role_id", "absence_reason", "appointed_by", "appointed_at", "ends_at", "revoked_at", "revoked_by", "revoke_reason" from "staff_grant" where "staff_grant"."grantee" = ?',
  'select "id", "kind", "grantee", "release_id", "role", "decisions", "holder", "holder_role_id", "absence_reason", "appointed_by", "appointed_at", "ends_at", "revoked_at", "revoked_by", "revoke_reason" from "staff_grant" where "staff_grant"."kind" = ?',
  'select "id", "name" from "signin_person" where "signin_person"."id" in (?)',
  'select "id", "name" from "signin_person" where false',
  'select "name" from "signin_person" "signinPerson" where "signinPerson"."id" = ? limit ?',
  'select "role", "email" from "staff_role" "staffRole" where "staffRole"."ended_at" is null',
  'select "role", "email" from "staff_role" "staffRole" where ("staffRole"."ended_at" is null and "staffRole"."role" in (?))',
  'select "signin_person"."id", "signin_person"."email", "signin_person"."name" from "signin_session" inner join "signin_person" on "signin_person"."id" = "signin_session"."person_id" where ("signin_session"."kind" = ? and "signin_session"."token_sha256" = ? and "signin_session"."expires_at" > ? and "signin_person"."hd" = ?)',
]);

function sharedRead(sql: string, params: unknown[]) {
  if (sql === 'select "value" from "config" where "config"."key" = ? limit ?')
    return params[0] === "jasper_signin_domain" || params[0] === "jasper_directory_subject";
  if (sql === 'select "name" from "secret" where "secret"."name" = ? limit ?' ||
      sql === 'select "ciphertext", "iv", "auth_tag" from "secret" where "secret"."name" = ? limit ?')
    return params[0] === "jasper-directory-key" || params[0] === "jasper-signing-key";
  return identityReads.has(sql.replace(/ in \(\?(?:, \?)*\)/g, " in (?)"));
}

export async function serveStore(store: Store, port: number, domain: string, options?: { workspaceCounters: true }) {
  provideStore(async () => store);
  // Only instrument the disposable Playwright server. The sidecar polls
  // independently, including when no page has subscribed.
  // Bind each request to its original observation window, even if an
  // abandoned page finishes loading actions after the next reset.
  let current = emptyCounters();
  const observation = () => ({ counts: current, trackers: new Set<string>(), documents: new Map<string, string>() });
  const request = new AsyncLocalStorage<ReturnType<typeof observation>>();
  const env = process.env;
  const original = { ...fsExports };
  const read = fs.readFileSync;
  if (options?.workspaceCounters) {
    fs.readFileSync = new Proxy(read, {
      apply(target, self, args) {
        const active = request.getStore();
        if (active && args[0] === MODELS_FILE) active.counts.host++;
        return Reflect.apply(target, self, args);
      },
    });
    // Bun's syncBuiltinESMExports leaves named imports pointing at the
    // original function. Update those bindings too, including the SSR bundle.
    await mock.module("node:fs", () => ({ ...original, readFileSync: fs.readFileSync }));
  }
  if (options?.workspaceCounters) process.env = new Proxy(env, {
    get(target, key) {
      const active = request.getStore();
      if (active && key === "OB_MODELS_FILE") active.counts.host++;
      return Reflect.get(target, key);
    },
  });
  const session = (store.q as unknown as { session: { logger: { logQuery(sql: string, params: unknown[]): void } } }).session;
  const logger = session.logger;
  if (options?.workspaceCounters) session.logger = { logQuery(sql, params) {
    const active = request.getStore();
    if (!active) { current.sidecar++; return; }
    const { counts, trackers, documents } = active;
    const table = /(?:from|update|into) ["`]?([a-z_]+)/i.exec(sql)?.[1] ?? "unknown";
    const write = /^(insert|update|delete)/i.test(sql);
    const hasTest = testPredicate(table, sql, params, store.sqlite);
    const hasLive = params.some(p => typeof p === "string" && (p === "live" || /(?:^|:)PRJ-\d+/.test(p)));
    if (write && !(table === "held_input" && hasTest && !hasLive)) counts.writes++;
    if (sharedRead(sql, params)) {
      counts.shared++;
      return;
    }
    if (table === "project_group") counts.groups++;
    if (["jasper_link", "incident", "incident_detail"].includes(table)) counts.incidents++;
    // Derive indirect IDs from the Test releases queried in this request.
    // Both fixtures use the intake tracker, so a tracker alone cannot prove
    // ownership of a document. Check the pack link and the actual item too.
    const [first, second, doc, owner, type] = params;
    if (table === "pack_revision" && hasTest && !write && !hasLive && typeof first === "string" && /^TEST-\d+\/R\d+$/.test(first)) {
      const links = store.sqlite?.query<{ tracker: string; document: string | null }, [string]>(`
        select distinct plan.project_id as tracker, ref.id as document
        from initiative_release r join initiative i on i.key = r.initiative_key
        join planning_detail d on d.initiative = i.key join item plan on plan.id = d.item_id
        left join pack_revision p on p.release_id = r.id
        left join item ref on ref.id = json_extract(p.record, '$.evidence.document')
          and ref.project_id = plan.project_id and ref.type = 'reference'
        where r.id = ? and i.workspace = 'test' and plan.project_id in ('intake', 'jasper-test')
      `).all(first);
      for (const link of links ?? []) {
        trackers.add(link.tracker);
        if (link.document) documents.set(link.document, link.tracker);
      }
    }
    const tracker = table === "project" && params.length === 1 && typeof first === "string" &&
      trackers.has(first) && sql === 'select "id", "name", "kind", "git_remote", "created_at", "key", "icon", "display_name", "stage", "group_name", "status" from "project" where "project"."id" = ?';
    const reference = table === "event" && first === "ob" && second === "reference_version" &&
      typeof doc === "string" && typeof owner === "string" && documents.get(doc) === owner && type === "reference" &&
      sql === 'select (select count(*) from "event" where ("event"."item_id" = "item"."id" and "event"."source" = ? and "event"."type" = ?)) ' +
        'from "item" where ("item"."id" = ? and "item"."project_id" = ? and "item"."type" = ?)';
    const scopeHistory = table === "event" && first === "jasper" && second === "scope.changed" && params.length > 2 &&
      sql === `select "id", "ts", "source", "type", "item_id", "actor", "cause", "payload" from "event" where ("event"."source" = ? and "event"."type" = ? and "event"."item_id" in (${params.slice(2).map(() => "?").join(", ")}))` &&
      params.slice(2).every(id => typeof id === "string" && store.sqlite?.query(
        "select 1 from planning_detail d join initiative i on i.key = d.initiative where d.item_id = ? and i.workspace = 'test' and d.kind = 'scope'",
      ).get(id));
    if (!hasLive && (hasTest || scopeHistory || tracker || reference)) {
      if (table === "package_snapshot" && sql.includes('left join "item"')) counts.snapshots++;
      if (reference) counts.references++;
      if (tracker) counts.trackers++;
      counts.test++;
      return;
    }
    counts.live++;
    if (!counts.tables.includes(table)) counts.tables.push(table);
  } };

  const ssr = (await import(fileURLToPath(new URL("../dist/server/server.js", import.meta.url)))).default as {
    fetch: (req: Request) => Response | Promise<Response>;
  };
  const sidecar = createSidecar({ store: async () => store, pollMs: 500 });
  const handler = createObHandler({
    clientDir: fileURLToPath(new URL("../dist/client", import.meta.url)),
    ssr,
    sidecar,
    swSource: null,
    jasperAuth: {
      domain: async () => domain,
      async load() { throw new Error("Unexpected OAuth"); },
      async fetch() { throw new Error("Unexpected network request"); },
    },
  });

  const pending = new Set<Promise<unknown>>();
  const server = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 255, websocket: handler.websocket,
    async fetch(req, srv) {
      if (!options?.workspaceCounters) return handler.fetch(req, srv);
      const path = new URL(req.url).pathname;
      if (path === countersPath) {
        // Include in-flight loader work in the assertion before resetting.
        await Promise.allSettled(pending);
        const calibrate = req.method === "POST" && new URL(req.url).search === "?calibrate";
        // A continuation started before reset belongs to the previous window.
        const late = calibrate && request.run(observation(), async () => {
          await Promise.resolve();
          fs.readFileSync(MODELS_FILE, "utf8");
        });
        if (req.method === "POST") current = emptyCounters();
        if (calibrate) {
          await late;
          fs.readFileSync(MODELS_FILE, "utf8"); // outside a request
          // Exercise the write detector without changing a record or running a job.
          const jobs = store.t.scheduledJob;
          await request.run(observation(), async () => {
            fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
            if (current.host !== 0) throw new Error("Unrelated host read counted after reset");
            // Pass the path explicitly so a counted env lookup cannot mask
            // a missed named read in the application's models loader.
            if (!loadModelsFile({ OB_MODELS_FILE: MODELS_FILE })) throw new Error("Missing models fixture");
            for (const name of ["test", "TEST-1"]) {
              await store.q.query.scheduledJob.findFirst({ columns: { id: true }, where: (job, { ne }) => ne(job.name, name) });
            }
            const i = store.t.initiative;
            const live = await store.q.select({ workspace: i.workspace }).from(i)
              .where(sql`not (${eq(i.workspace, "test")})`).limit(1);
            if (live[0]?.workspace !== "live") throw new Error("Missing Live control");
            const fixture = store.sqlite?.query<{ key: string }, []>("select key from initiative where workspace = 'test' limit 1").get();
            if (!fixture) throw new Error("Missing Test initiative");
            const nested = await store.q.select({ workspace: i.workspace }).from(i)
              .where(sql`exists (select 1 from ${i} where ${eq(i.key, fixture.key)} limit 1)`);
            if (!nested.some(row => row.workspace === "live")) throw new Error("Missing nested Live control");
            const joined = await store.q.select({ workspace: i.workspace }).from(store.t.staffRole).innerJoin(i, sql`1 = 1`);
            if (!joined.some(row => row.workspace === "live")) throw new Error("Missing joined Live control");
            // A Test signature alone cannot establish ownership of its assignment.
            const { measureSignature: v, signinPerson: p, projectRole: a } = store.t;
            await store.q.select({ key: a.initiative_key }).from(v)
              .innerJoin(p, eq(p.id, v.person_id)).innerJoin(a, eq(a.id, v.assignment_id))
              .where(eq(v.release_id, fixture.key + "/R1"));
            const { packageSnapshot: snapshot, item, snapshotItem: entry } = store.t;
            const unsafe = await store.q.select({ owner: item.project_id }).from(snapshot)
              .leftJoin(item, eq(item.id, snapshot.doc_item_id))
              .leftJoin(entry, and(eq(entry.snapshot_id, snapshot.id), inArray(entry.source, ["planning", "popia"])))
              .where(eq(snapshot.release_id, "TEST-1/R1"));
            if (!unsafe.some(row => row.owner === "jasper-live")) throw new Error("Missing foreign snapshot control");
            // An unowned Test-shaped ID must fail closed even for an empty read.
            await store.q.select({ release: snapshot.release_id }).from(snapshot).where(eq(snapshot.id, "TEST-1/R1/S-404"));
            const e = store.t.event;
            const projected = await store.q.select({ name: jobs.name }).from(e).innerJoin(jobs, sql`1 = 1`)
              .where(and(eq(e.type, "release.refused"),
                sql`(select value from json_each(${e.payload}) where key = ${"release"}) = ${"TEST-1/R1"}`)).limit(1);
            if (!projected.length) throw new Error("Missing Live projection control");
            const [latest] = await store.q.select({ id: e.id, payload: e.payload }).from(e)
              .where(and(eq(e.actor, "journal-control"), or(eq(e.type, "release.refused"),
                sql`(select value from json_each(${e.payload}) where key = ${"release"}) = ${"TEST-1/R1"}`)))
              .orderBy(sql`1 desc`).limit(1);
            if (!latest?.payload?.includes("PRJ-14/R1")) throw new Error("Missing positional journal control");
            const dependent = await store.q.select({ actor: e.actor }).from(e).where(and(eq(e.type, "release.refused"),
              sql`(select value from json_each(${e.payload}) where key = ${"release"}) = ${"TEST-1/R1"}`,
              sql`exists (select 1 from ${e} where actor = ${"journal-control"} and json_extract(payload, '$.release') <> ${"TEST-1/R1"})`));
            if (!dependent.length) throw new Error("Missing nested event control");
            const comma = await store.q.select({ actor: e.actor }).from(e).where(and(eq(e.type, "release.refused"),
              sql`exists (select 1 from json_each(${e.payload}) j, ${e} x
                where j.key = ${"release"} and j.value = ${"TEST-1/R1"} and x.actor = ${"journal-control"}
                and json_extract(x.payload, '$.release') <> j.value)`));
            if (!comma.length) throw new Error("Missing comma join control");
            const mixed = await store.q.select({ source: e.source }).from(e).where(or(eq(e.source, "jasper"),
              sql`(select value from json_each(${e.payload}) where key = ${"release"}) collate binary = ${"TEST-1/R1"}`));
            if (!mixed.some(row => row.source === "jasper")) throw new Error("Missing mixed journal control");
            const validation = store.t.processValidation;
            await store.q.select().from(validation)
              .where(and(eq(validation.release_id, "PRJ-14/R1"), gte(validation.revision, 1)));
            await store.q.update(jobs).set({ name: "unused" }).where(eq(jobs.name, "missing-fixture-job"));
          });
        }
        return Response.json({ ...current, activeSockets: srv.pendingWebSockets });
      }
      if (path === "/api/realtime") {
        current.sockets++;
        return handler.fetch(req, srv);
      }
      if (path.startsWith("/_serverFn/")) current.functions++;
      if (req.method === "POST") current.posts++;
      const response = request.run(observation(), () => handler.fetch(req, srv));
      pending.add(response);
      try { return await response; }
      finally { pending.delete(response); }
    }, });
  return {
    url: server.url.origin,
    async stop() {
      if (options?.workspaceCounters) {
        process.env = env;
        fs.readFileSync = read;
        await mock.module("node:fs", () => original);
        session.logger = logger;
      }
      sidecar.stop();
      await server.stop(true);
    },
  };
}
