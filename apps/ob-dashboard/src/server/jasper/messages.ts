export function nextStep(message: string): string {
  switch (message.endsWith(".") ? message.slice(0, -1) : message) {
    case "Current assignment required":
    case "Decision role required":
      return "You do not have the role for this action on this release. Reload the page. If the role is yours, ask an administrator to check it.";
    case "Active Intake required":
      return "This release is no longer in active Intake. Open Overview to see its stage.";
    case "Invalid, restricted or stale staff record":
      return "The staff rule was not saved. It changed, it is restricted, or a value is missing. Reload the page and try again.";
    default:
      return message;
  }
}
