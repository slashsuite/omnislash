import { Pill } from "@slashsuite/ui-react";

const tones = { ok: "positive", wait: "warn", hot: "danger", todo: "neutral" } as const;

export function StatusPill({ tone, children }: { tone: keyof typeof tones; children: string }) {
  return <Pill round tone={tones[tone]} data-status={tone}>{children}</Pill>;
}
