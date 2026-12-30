## A consumer bump is for a new 0.x minor, not a patch, unless the project needs it

Bump projects onto a new 0.x minor, not a patch version, unless that project needs the patch.

- A ticket that moves a consumer onto a newer version of one of our own packages (`@hackcove/ui-react`, `@hackcove/themes`, an SDK) is written when a new 0.x minor ships (0.11 to 0.12). A patch release (0.11.1 to 0.11.2) gets no bump ticket by default: the consumer's caret range (`^0.11.x`) takes it on its next install.
- A bump ticket names the range as the new minor (`^0.12.0`, or the patch that is current when it is drilled), and nothing more.
- **The exception: a project that needs the patch.** When a patch carries a fix or a part that one consumer is waiting on, that consumer gets a ticket to take it (raise its range's floor to that patch and refresh the lockfile), and its body names what it needs from the patch. The other consumers still get none.

## A consumer ticket lands without waiting on a small upstream fix

- When a consumer ticket turns up a small bug in one of our own upstream libraries (a UI library, an SDK), the consumer ticket lands on the version it has. That bug alone never holds its gate.
- The library fixes the bug in its own ticket, PR and release.
- Taking the fix is a separate consumer ticket and PR (the exception in the rule above: the project needs the patch). It closes the consumer-side bug ticket.
- This holds most strongly while the products are alpha or pre-release. The consumer's other problems, and a `needs-human` yes, still hold its gate as usual.

## A dependency takes the priority of what depends on it

If a high ticket depends on a medium ticket, that medium ticket becomes high.

- When an `urgent` or `high` ticket depends on a lower one (it waits on it, it is blocked by it, or its body says it builds on it), the lower one is raised to the same priority with `ob edit <ref> --priority <p>`, and the change goes on the ticket with `ob note`, naming the ticket that raised it.
- It applies down the whole chain: a dependency of a raised ticket is raised too.
- The architect does it when it sees the link: on capture, on a drill, and on a watchdog run. Apply [usage pacing](queue.md#claude-usage-pacing-ahead-of-the-week-means-high-and-above-only) to the inherited priority. At 98% or more only critical work may dispatch or return for fixes.
