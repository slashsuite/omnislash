import { expect, test } from "bun:test";
import { securityResult } from "../src/secrets.ts";

for (const [exitCode, expected] of [[null, 1], [0, 0], [7, 7], [255, 255]] as const) {
  test(`Keychain handles subprocess exit code ${exitCode}`, () => {
    const process = { exitCode, stdout: Buffer.from("clé\n"), stderr: Buffer.from("diagnostic\n") };
    expect(securityResult(process)).toEqual({ exitCode: expected, stdout: "clé\n", stderr: "diagnostic\n" });
  });
}
