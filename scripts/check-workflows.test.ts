import { describe, expect, test } from "bun:test";
import { checkWorkflow } from "./check-workflows.ts";

describe("checkWorkflow", () => {
  test("ubuntu-latest passes", () => {
    const text = `jobs:\n  gate:\n    runs-on: ubuntu-latest\n    steps: []\n`;
    expect(checkWorkflow("ci.yml", text)).toEqual([]);
  });

  test("self-hosted fails", () => {
    const text = `jobs:\n  gate:\n    runs-on: self-hosted\n`;
    expect(checkWorkflow("ci.yml", text)).toHaveLength(1);
  });

  test("a label list containing self-hosted fails", () => {
    const text = `jobs:\n  gate:\n    runs-on: [self-hosted, linux]\n`;
    expect(checkWorkflow("ci.yml", text)).toHaveLength(1);
  });

  test("an expression fails", () => {
    const text = `jobs:\n  gate:\n    runs-on: ubuntu-\${{ matrix.os }}\n`;
    expect(checkWorkflow("ci.yml", text)).toHaveLength(1);
  });

  test("a uses job whose with.runs-on is not hosted fails", () => {
    const text = `jobs:\n  call:\n    uses: ./.github/workflows/other.yml\n    with:\n      runs-on: proxmox\n`;
    expect(checkWorkflow("ci.yml", text)).toHaveLength(1);
  });

  test("a uses job with no runs-on passes", () => {
    const text = `jobs:\n  call:\n    uses: ./.github/workflows/other.yml\n`;
    expect(checkWorkflow("ci.yml", text)).toEqual([]);
  });
});

test("only Java and TLC depend on the pull request path check", async () => {
  const text = await Bun.file(new URL("../.github/workflows/ci.yml", import.meta.url)).text();
  type Step = { id?: string; uses?: string; run?: string; if?: string };
  const ci = Bun.YAML.parse(text) as {
    on: Record<string, unknown>;
    jobs: { tla: { steps: Step[] } };
  };
  for (const trigger of Object.values(ci.on)) {
    if (!trigger) continue;
    expect(trigger).not.toHaveProperty("paths");
    expect(trigger).not.toHaveProperty("paths-ignore");
  }

  const { steps } = ci.jobs.tla;
  expect(steps[0]).toMatchObject({ uses: "actions/checkout@v7", with: { "fetch-depth": 0 } });
  for (const step of steps) {
    expect(step.uses ?? "").not.toContain("setup-bun");
    expect(step.run ?? "").not.toMatch(/\$\{\{\s*github\.event/);
  }
  expect(steps[1]).toMatchObject({
    id: "changes",
    env: {
      EVENT_NAME: "${{ github.event_name }}",
      BASE_SHA: "${{ github.event.pull_request.base.sha }}",
      HEAD_SHA: "${{ github.event.pull_request.head.sha }}",
    },
  });
  const guard = "steps.changes.outputs.run == 'true'";
  expect(steps.find((step) => step.uses === "actions/setup-java@v6")?.if).toBe(guard);
  expect(steps.find((step) => step.run === "bash platform/state-machine/model/tlc.sh")?.if).toBe(guard);
});
