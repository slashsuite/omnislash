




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
