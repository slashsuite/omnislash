import { always } from "@antithesishq/bombadil";
import { actions, extract, registerCustomAction } from "@antithesishq/bombadil/browser";

const marker = extract(({ document }) => document.querySelector("p")?.textContent === "TEST");
export const markerPersists = always(() => marker.current);
const step = registerCustomAction("journey:step", async (document) => document.querySelector("button")!.click());
export const journey = actions(() => [step()]);
