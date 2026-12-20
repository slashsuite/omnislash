import { lastAction } from "@antithesishq/bombadil/browser/defaults/actions";
import { always } from "@antithesishq/bombadil";
import { actions, extract, registerCustomAction } from "@antithesishq/bombadil/browser";
export { scroll, waitOnce, back, forward, reload } from "@antithesishq/bombadil/browser/defaults/actions";
export {
  noHttpErrorCodes, noUncaughtExceptions, noUnhandledPromiseRejections, noConsoleErrors,
} from "@antithesishq/bombadil/browser/defaults/properties";

const signedIn = extract(({ document }) => !document.location.pathname.startsWith("/jasper/sign-in"));
export const stayedSignedIn = always(() => signedIn.current);
const homeDone = extract(({ document }) =>
  document.location.pathname === "/jasper" && document.body.innerText.includes("Signed in as Jasper smoke test"));
const steeringDone = extract(({ document }) =>
  document.location.pathname === "/jasper/steering" && document.querySelector("h1")?.textContent === "Steering");

const home = registerCustomAction("journey:home", async (_, window) => window.location.assign("/jasper"));
const steering = registerCustomAction("journey:steering", async (_, window) => window.location.assign("/jasper/steering"));

let visitedHome = false;
let visitedSteering = false;
export const journey = actions(() => {
  const action = lastAction.current;
  const name = action && typeof action === "object" && "Custom" in action ? action.Custom.name : null;
  visitedHome ||= name === "journey:home" && homeDone.current;
  visitedSteering ||= name === "journey:steering" && steeringDone.current;
  if (!visitedHome) return [home()];
  if (!visitedSteering) return [steering()];
  return [home(), steering()];
});
