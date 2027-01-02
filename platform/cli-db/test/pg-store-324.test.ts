















import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableColumns, is } from "drizzle-orm";
import { SQLiteTable } from "drizzle-orm/sqlite-core";
import { PgTable } from "drizzle-orm/pg-core";
import * as sqliteSchema from "../../../apps/cli/src/db/schema.ts";
import * as pgSchema from "../../../apps/cli/src/db/pg/schema.ts";
import {
	encodeBool,
	encodeJson,
	readBool,
	readJson,
	readNumber,
	resolveStoreKind,
	sqliteStoreFor,
	STORE_ENV,
} from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The files ob 324 ported: they run against either engine, so they may not use a dialect terminator. */
const PORTED = [
	"apps/cli/src/db/store.ts",
];

function tableColumns(mod: Record<string, unknown>, table: (v: unknown) => boolean): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const [name, value] of Object.entries(mod)) {
		if (!table(value)) continue;
		const columns = Object.keys(getTableColumns(value as never)).sort();
		out.set(name, columns);
	}
	return out;
}

describe("the two schemas agree (ob 321's promise, which ob 324's single code path depends on)", () => {
	const lite = tableColumns(sqliteSchema as Record<string, unknown>, (v) => is(v, SQLiteTable));
	const pg = tableColumns(pgSchema as Record<string, unknown>, (v) => is(v, PgTable));

	it("exports the same table names, apart from the sqlite-only FTS artifacts", () => {


		const liteNames = [...lite.keys()].filter((n) => !/fts/i.test(n)).sort();
		expect([...pg.keys()].sort()).toEqual(liteNames);
	});

	it("gives every shared table every column key the sqlite schema has", () => {



		const missing: string[] = [];
		for (const [name, columns] of pg) {
			const liteColumns = lite.get(name);
			if (!liteColumns) {
				missing.push(`${name}: absent from the sqlite schema`);
				continue;
			}
			const absent = liteColumns.filter((c) => !columns.includes(c));
			if (absent.length > 0) missing.push(`${name}: postgres is missing ${absent.join(",")}`);
		}
		expect(missing).toEqual([]);
	});

	it("adds nothing on the postgres side but ob 322's search vectors", () => {


		const extras: string[] = [];
		for (const [name, columns] of pg) {
			const liteColumns = lite.get(name) ?? [];
			for (const c of columns) {
				if (!liteColumns.includes(c) && c !== "search_vec") extras.push(`${name}.${c}`);
			}
		}
		expect(extras).toEqual([]);
	});
});

describe("no ported consumer uses a sqlite-only terminator", () => {
	for (const rel of PORTED) {
		it(`${rel} awaits its builders`, () => {
			const src = readFileSync(join(REPO, rel), "utf8");

			const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
			const hits = [...code.matchAll(/\.(all|get|run)\(\s*\)/g)].map((m) => m[0]);
			expect(hits).toEqual([]);
		});
	}
});

describe("the engine is chosen by configuration, and defaults to POSTGRES (337j)", () => {



	it("treats unset and empty as postgres, because a fresh shell must not land on the frozen sqlite file", () => {


		expect(resolveStoreKind("")).toBe("postgres");
		expect(resolveStoreKind("   ")).toBe("postgres");
	});

	it("accepts the postgres spellings", () => {
		expect(resolveStoreKind("postgres")).toBe("postgres");
		expect(resolveStoreKind("postgresql")).toBe("postgres");
		expect(resolveStoreKind("PG")).toBe("postgres");
	});

	it("keeps sqlite reachable by NAME, which the unported commands and the foreign sqlite files need", () => {
		expect(resolveStoreKind("sqlite")).toBe("sqlite");
		expect(resolveStoreKind("SQLite")).toBe("sqlite");
		expect(resolveStoreKind(" sqlite ")).toBe("sqlite");
	});

	it("refuses a value it does not recognise rather than guessing an engine", () => {
		expect(() => resolveStoreKind("mysql")).toThrow(/not a store/);
		expect(() => resolveStoreKind("mysql")).toThrow(new RegExp(STORE_ENV));
	});

	it("reads the environment when no value is passed", () => {
		const before = process.env[STORE_ENV];
		try {
			delete process.env[STORE_ENV];
			expect(resolveStoreKind()).toBe("postgres");
			process.env[STORE_ENV] = "sqlite";
			expect(resolveStoreKind()).toBe("sqlite");
		} finally {
			if (before === undefined) delete process.env[STORE_ENV];
			else process.env[STORE_ENV] = before;
		}
	});
});

describe("the value shapes the two engines disagree about", () => {
	it("encodes a flag as a boolean for sqlite and 0/1 for postgres", () => {
		expect(encodeBool("sqlite", true)).toBe(true as unknown as boolean);
		expect(encodeBool("sqlite", false)).toBe(false as unknown as boolean);
		expect(encodeBool("postgres", true) as unknown).toBe(1);
		expect(encodeBool("postgres", false) as unknown).toBe(0);
	});

	it("reads a flag back as a real boolean from either engine", () => {
		expect(readBool(true)).toBe(true);
		expect(readBool(false)).toBe(false);
		expect(readBool(1)).toBe(true);
		expect(readBool(0)).toBe(false);
		expect(readBool(null)).toBe(false);
		expect(readBool(undefined)).toBe(false);
	});

	it("encodes json as a value for sqlite and a string for postgres, and reads either back parsed", () => {
		const rules = { categories: ["Groceries"], descriptionGlobs: ["PNP*"] };
		expect(encodeJson("sqlite", rules)).toEqual(rules);
		expect(encodeJson("postgres", rules) as unknown).toBe('{"categories":["Groceries"],"descriptionGlobs":["PNP*"]}');
		expect(readJson(rules)).toEqual(rules);
		expect(readJson(encodeJson("postgres", rules))).toEqual(rules);
	});

	it("coerces an aggregate, because postgres returns sum() and count() as strings", () => {


		expect(readNumber(3500)).toBe(3500);
		expect(readNumber("3500")).toBe(3500);
		expect(readNumber(null)).toBe(0);
		expect(readNumber(undefined)).toBe(0);
		expect(readNumber("1000") + readNumber("2500")).toBe(3500);
	});
});

describe("sqliteStoreFor wraps a handle without opening anything else", () => {
	it("reports sqlite, keeps the handle reachable, and runs an awaited query", async () => {
		const db = freshDb();
		const store = sqliteStoreFor(db);
		expect(store.kind).toBe("sqlite");
		expect(store.sqlite).toBe(db);
		const rows = await store.q.select().from(store.t.item);
		expect(rows).toEqual([]);
	});
});
