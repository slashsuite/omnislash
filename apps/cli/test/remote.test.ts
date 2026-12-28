import { expect, test } from "bun:test";
import { sshExec } from "../src/remote.ts";

for (const [exitCode, code] of [[null, 1], [0, 0], [7, 7], [255, 255]] as const) {
  test(`SSH handles subprocess exit code ${exitCode}`, () => {
    const stdout = Buffer.from("résultat\0");
    const spawn = () => ({ exitCode, stdout, stderr: Buffer.from("diagnostic\n") });
    const exec = sshExec(spawn, spawn);
    const status = { code, connectionFailed: exitCode === 255 };
    expect(exec.stream("example", [])).toEqual(status);
    expect(exec.capture("example", [])).toEqual({ ...status, stdout: "résultat\0", stderr: "diagnostic\n" });
    expect(exec.fetch("example", [])).toEqual({ ...status, bytes: new Uint8Array(stdout), stderr: "diagnostic\n" });
  });
}
