import { AsyncLocalStorage } from "node:async_hooks";

export const writeChannel = new AsyncLocalStorage<"cli">();
