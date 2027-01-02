









import { AppError } from "./errors.ts";

/** A call that did not finish inside its deadline. `call` names it; `ms` is the budget it was given. */
export class CallTimeoutError extends AppError {
	readonly call: string;
	readonly ms: number;
	constructor(call: string, ms: number) {
		super(`${call} timed out after ${ms}ms`);
		this.name = "CallTimeoutError";
		this.call = call;
		this.ms = ms;
	}
}

/** `OB_*_TIMEOUT_MS`-style override: a positive integer, anything else is the fallback. */
export function timeoutFromEnv(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
	const parsed = Number(env[name]);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Run `run` and reject with a `CallTimeoutError` if it has not settled within `ms`. */
export async function withDeadline<T>(
	call: string,
	ms: number,
	run: () => Promise<T>,
	onTimeout?: () => void,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const work = run();

	work.catch(() => {});
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					try {
						onTimeout?.();
					} finally {
						reject(new CallTimeoutError(call, ms));
					}
				}, ms);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}
