// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LiveBadge } from "../src/components/LiveBadge.tsx";
import { fmtClock } from "../src/lib/localTime.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows connection changes and the time of the last push", () => {
  const socket = { onopen() {}, onmessage(_event: { data: string }) {}, onclose() {}, close() {} };
  vi.stubGlobal("WebSocket", class { constructor() { return socket; } });
  const { container } = render(<LiveBadge />);
  expect(container.textContent).toBe("offline");
  act(() => socket.onopen());
  expect(container.textContent).toBe("online");
  const at = "2026-01-01T10:15:00Z";
  act(() => socket.onmessage({ data: JSON.stringify({ type: "snapshot", data: { at } }) }));
  expect(container.textContent).toBe(`online · ${fmtClock(at)}`);
  act(() => socket.onclose());
  expect(container.textContent).toBe("offline");
});
