- **A flaky test is reported, never rerun past: a flaky test becomes the highest priority in its project.**
  A test that fails and then passes on the same code, locally or in CI, in your change or not: stop and tell the architect
  in the readying note and your thread (`flaky: <test> <run id or command>; <the failing output>`). Do not rerun until green
  and hand off as if nothing happened, and do not retry, raise a timeout, skip or quarantine it to get past it. If the flake
  is in your own change, fix its cause from a reproduction before the handoff. The architect tickets an unrelated one at
  priority `flake` (its own level, between urgent and high).
- **A load-only failure is not a flake.** If the test failed while other work had the machine
  overloaded (check `uptime`: a load average far above `nproc`) and passes once the load is back to normal, it is not a
  flake: do not report it as one or chase it. Say in the handoff that it failed under load and passed at normal load, with
  the load average you saw. Report a flake only when the same test both passes and fails on unchanged code and load does not explain the difference. Treat consistent failures as failing tests.
- **A flake is reproduced by starving only the test, never the machine.** Do not start a machine-wide
  load generator (busy loops, `stress`, a burner script): the desktop is shared with every other builder, and once one
  flake builder's 24 busy loops drove the load average to 85, slowing every build and falsifying the other reproductions. Run
  every test and reproduction in an isolated box with dedicated CPUs and memory and no swap, so it can loop a test without
  touching anyone else. To starve the test further, pin it to fewer of the box's CPUs with `taskset` (and never start a
  process from inside the box in a way that leaves it, such as `systemd-run --user`). Inside the box no lease is needed and there is
  no time cap: no `ob lease run cpu:browser`, no 10 minute limit, loop the test for as long as it takes to fail.
  The box is what keeps it off everyone else. Only one flake fix runs on the machine at a time: `ob spinoff` took `flake:slot` for you when it launched a `flake` ticket, your `ob agent heartbeat` keeps it alive, and your handoff releases it. Name the
  command that reproduced it in the handoff. Flake reproduction on the MacBook is off under an owner rule until the owner lifts it. When it is lifted, a macOS reproduction runs as `ssh -tt <mac host alias> ~/.local/bin/mac-flake-box [--load N] -- <command>` (the script is `skills/ob-spinoff/mac-flake-box`; its load and the command end with it, however it ends), never with `yes`, busy loops or `stress` started by hand. **ob checks a machine hold:** while `ob flake hold <machine>` holds a machine, a flake dispatch, a claim, a send-back or resume and a `flake:slot` take there exit 1 and name the rule, and your launch prompt names each hold. Do not run, loop or load anything on a held machine, by ssh or otherwise. Set and lift a hold only on the owner's word (`ob flake hold`, `ob flake lift`); `ob flake holds` lists them.
- A PixelSlash failure (the visual upload or capture, its check or review, the review server, a hang or wrong verdict), in
  any repo: do not work around it. File it at once, `ob add "<what failed>" --project pixelslash --priority urgent --tag
  pixelslash-failure --body "<repo, PR, run id or command, output>"`, and name the new ref in your thread and readying note
  (`pixelslash: <ref> <what failed>`). Your architect tells the PixelSlash architect (`skills/ob-architect`).
