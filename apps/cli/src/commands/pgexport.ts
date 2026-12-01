// Postgres target URLs: resolveTargetUrl reads one from `--to` or `--to-file`, redactUrl prints it without its password.
//
// NO DEFAULTS. A target is never guessed and never read from the environment: it is `--to` or the first
// line of `--to-file`, and redactUrl is how a person sees which one without seeing its password.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { UsageError } from "../errors.ts";

/** Everything after the password is what a person needs to recognise the target; the password is not. */
export function redactUrl(url: string): string {
	try {
		const parsed = new URL(url);
		if (parsed.password) parsed.password = "***";
		return parsed.toString();
	} catch {
		return "<unparseable connection url>";
	}
}

export async function resolveTargetUrl(flags: { to?: string; "to-file"?: string }): Promise<string> {
	const inline = flags.to?.trim();
	const file = flags["to-file"]?.trim();
	if (inline && file) throw new UsageError("pass --to or --to-file, not both");
	if (file) {
		// ob 320's bootstrap trap: the connection secret cannot live in the secret store, because the
		// secret store is inside the database being migrated. It lives in a chmod 600 token file, and
		// reading it here keeps the password out of the shell history and out of the process table.
		const path = resolve(file);
		if (!existsSync(path)) throw new UsageError(`no such connection file: ${path}`);
		const contents = (await readFile(path, "utf8")).trim();
		if (!contents) throw new UsageError(`the connection file ${path} is empty`);
		return contents.split("\n")[0]!.trim();
	}
	if (inline) return inline;
	throw new UsageError(
		"pg-export needs an explicit target: --to <postgres-url> or --to-file <path>. There is no default, on purpose.",
	);
}
