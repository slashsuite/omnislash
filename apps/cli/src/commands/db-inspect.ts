import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readMigrations } from "../db/pg/migrate.ts";
import { AppError, UsageError } from "../errors.ts";
import { print, type Mode } from "../output.ts";

// Send a fixed program over stdin. The connection URL and database errors stay on the SSH host.
const inspect = `
import { SQL } from "bun";
try {
  const url = new URL((await Bun.file(profile.urlFile).text()).trim());
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw Error();
  const socket = url.searchParams.get("host");
  if (socket !== null) {
    if (!socket.startsWith("/") || url.searchParams.has("port")) throw Error();
    url.searchParams.delete("host");
  }
  const db = new SQL(url.href, socket ? { path: socket } : {});
  const result = await db.begin("READ ONLY", async tx => {
    await tx.unsafe("SET LOCAL statement_timeout = '5s'");
    const [row] = await tx.unsafe("SELECT current_database() AS name, current_setting('transaction_read_only') AS ro");
    if (row.name !== profile.database || row.ro !== "on") throw Error();
    const [record] = await tx.unsafe("SELECT EXISTS(SELECT FROM public.__drizzle_migrations WHERE hash = $1) AS applied", [hash]);
    const objects = await tx.unsafe("SELECT c.relname AS name, c.relkind::text AS kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname::text IN (SELECT json_array_elements_text($1::text::json))", [JSON.stringify(names)]);
    return { applied: record.applied, objects };
  });
  await db.close();
  console.log(JSON.stringify(result));
} catch { process.exit(1); }
`;

export async function dbInspect({ args, mode }: { args: string[]; mode: Mode }) {
  const number = args[1];
  if (args.length !== 2 || !number || !/^\d{4}$/.test(number)) throw new UsageError("usage: ob db inspect <NNNN>");
  const migration = readMigrations().find(m => m.tag.startsWith(number + "_"));
  if (!migration) throw new UsageError(`unknown Postgres migration ${number}`);
  const expected = migration.statements.flatMap(statement => {
    const match = /^CREATE (TABLE|(?:UNIQUE )?INDEX) "([^"]+)"(?=\s|\(|$)/i.exec(statement);
    return match ? [{ name: match[2]!, kind: match[1]!.toUpperCase() === "TABLE" ? "r" : "i" }] : [];
  });
  const xdg = process.env.XDG_CONFIG_HOME;
  const file = join(xdg?.startsWith("/") ? xdg : join(homedir(), ".config"), "ob/db-inspect.json");
  let profile;
  try {
    profile = JSON.parse(readFileSync(file, "utf8"));
    if (Object.keys(profile).length !== 3 || ![profile.host, profile.urlFile, profile.database].every(v => typeof v === "string" && v.trim())
      || !/^[\w.@-]+$/.test(profile.host) || profile.host.startsWith("-") || !profile.urlFile.startsWith("/")) throw Error();
  } catch {
    throw new AppError(`configure host, urlFile and database in ${file} (see ob help db inspect)`);
  }
  const input = { profile: { urlFile: profile.urlFile, database: profile.database }, hash: migration.hash, names: expected.map(o => o.name) };
  let applied: boolean;
  let objects: typeof expected;
  try {
    const result = Bun.spawnSync(["ssh", "-oBatchMode=yes", "-oConnectTimeout=5", profile.host, "bun", "-"], {
      stdin: Buffer.from(`const {profile, hash, names} = ${JSON.stringify(input)};\n${inspect}`),
      stderr: "pipe", timeout: 25000,
    });
    if (!result.success) throw Error();
    const reply = JSON.parse(result.stdout.toString());
    if (typeof reply.applied !== "boolean" || !Array.isArray(reply.objects) || Object.keys(reply).length !== 2) throw Error();
    applied = reply.applied;
    objects = reply.objects;
    const seen = new Set<string>();
    for (const object of objects) {
      if (Object.keys(object).length !== 2 || !input.names.includes(object.name) || seen.has(object.name)
        || typeof object.kind !== "string" || !/^[riSvtmcfpI]$/.test(object.kind)) throw Error();
      seen.add(object.name);
    }
  } catch {
    throw new AppError("Postgres inspection failed. Check SSH, remote Bun, database name and migration access.");
  }
  const missing = expected.filter(e => !objects.some(o => o.name === e.name && o.kind === e.kind)).map(e => e.name);
  const verified = applied === true && !missing.length;
  const report = { database: profile.database, migration: migration.tag, applied, objects: input.names, missing, verified };
  if (mode === "json") print(JSON.stringify(report));
  else if (mode !== "quiet") print(`${report.database} ${migration.tag}: hash ${applied ? "found" : "missing"}, ${expected.length - missing.length}/${expected.length} objects present${missing.length ? ". Missing: " + missing.join(", ") : ""}`);
  if (!verified) throw new AppError("Migration check failed");
}
