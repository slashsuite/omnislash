**A change that adds or touches a browser test (Playwright, Storybook, a DOM route test) follows `ob-ui-testing`**, its Done when list included.

**Browser test runs take the `cpu:browser` lease.** Run every local Storybook or Playwright command as `ob lease run cpu:browser -- <command>`, never bare: it waits for the machine-wide slot, so one browser run loads the desktop at a time, and it always releases it. Wrap the whole command that starts the browsers, a moon gate that includes an e2e task too. Your repo's `AGENTS.md` (`ob project rules`) lists its commands. CI is out of scope. Marketing sites are exempt and run them bare.

**Marketing copy is transcribed, never written.** The words on a marketing site (headlines, pitch, product claims, footer line, share card, meta description) change only through a ticket that carries copy the owner approved through `ob-marketing-copy`; transcribe that text word for word, and report a line that will not fit rather than editing it. Any other PR leaves a marketing site's copy as it is: when your feature needs new words there, ship without them and name the gap in your handoff.

**A dev server takes its port from `ob ports next` and binds the LAN.** The owner opens dev servers on a tablet and a phone, so a port
comes from the shared range, never a guess: `PORT=$(ob ports next -q --holder <builder id>)`, then start the server on `--host --port "$PORT" --strictPort` (bind `0.0.0.0`, on that port only; a server
on loopback shows as `loopback only` in `ob ports` and the tablet gets nothing, and without `--strictPort` Vite drifts to a port nobody leased). `ob ports` shows what is free, leased or listening; release with
`ob lease release port:<n> --holder <builder id>` when you are done. **Any dev server address you write (a message, the handoff, a PR, a note) is the
LAN URL `ob ports next` prints, `http://<lan-ip>:<port>`, never `localhost` or `127.0.0.1`.** Internal client endpoints and test `baseURL`s are not dev
server printouts and stay as they are. If the ufw rule for the range is missing, `ob ports` prints the one `sudo` line for the owner; never run it yourself.
