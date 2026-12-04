// The rendered size of the text on a page: its CSS font size times every scale a transform above it applies, so a
// 14px label in a diagram drawn at 0.75 reads as the 10.5px it is on screen.
import type { Locator } from "@playwright/test";

/** Every visible text under `root` drawn under `min` px, as "<px>px: <text>". */
export async function textUnder(root: Locator, min = 14): Promise<string[]> {
  return await root.evaluateAll(
    (roots, floor) => {
      const out: string[] = [];
      for (const root of roots) {
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          if (!el || !n.textContent?.trim() || el.getClientRects().length === 0) continue;
          if (getComputedStyle(el).visibility === "hidden") continue;
          let scale = 1;
          for (let a: Element | null = el; a; a = a.parentElement) {
            const t = getComputedStyle(a).transform;
            if (t && t !== "none") {
              const m = new DOMMatrixReadOnly(t);
              scale *= Math.hypot(m.a, m.b);
            }
          }
          const px = parseFloat(getComputedStyle(el).fontSize) * scale;
          if (px < floor - 0.01) out.push(`${px.toFixed(1)}px: ${n.textContent.trim().slice(0, 40)}`);
        }
      }
      return out;
    },
    min,
  );
}

/** How many pieces of visible text are under `root`, so a check that finds none small also found some. */
export async function textCount(root: Locator): Promise<number> {
  return await root.evaluateAll((roots) =>
    roots.reduce((sum, root) => {
      let count = 0;
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent?.trim() && n.parentElement?.getClientRects().length) count++;
      return sum + count;
    }, 0),
  );
}
