---
name: ob-deploy-a-worker-on-a-subdomain-of-a-live-zone
description: "Deploy a Cloudflare Worker (or TanStack Start / Vite app) to a subdomain of an existing live zone, using credentials from the ob secret store instead of `wrangler login`, and attach the hostname as a managed custom domain. Use when asked to \"put this on a subdomain of a domain\", to deploy to Cloudflare without a login, to add a subdomain to Cloudflare, or when a deploy fails with \"hostname already has a DNS record\"."
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# Deploy a Worker on a subdomain of a live zone

Worked end to end on a TanStack Start app published to a subdomain of a live
company zone, with no `wrangler login` anywhere in the loop.

## 1. Find the credentials before you ask for a login

Do not assume `wrangler login` is set up, and do not send anyone to an
interactive device flow first. Check the secret store (the `ob-infra` skill names
your own accounts and zones). Export the API token and the account id and wrangler behaves as if logged in:

```bash
export CLOUDFLARE_API_TOKEN="$(ob secret get cloudflare-api-token)"
export CLOUDFLARE_ACCOUNT_ID="$(ob secret get cloudflare-account-id)"
```

Never write the token to a file in a worktree, and never echo it. Size-check it
(`wc -c`) if you want to prove it is there.

## 2. Survey the zone before touching it

Assertions about someone's DNS are worth nothing; read it:

```bash
curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/zones/<zone-id>/dns_records?per_page=100" \
  | python3 -c "import json,sys; [print(r['type'], r['name'], '->', r['content']) for r in json.load(sys.stdin)['result']]"
```

Then check the exact hostname you intend to use is free, with a **named** query
so you get a definite answer rather than eyeballing the list:

```bash
curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/zones/<zone-id>/dns_records?name=app.example.com"
```

Classify the zone before you plan anything:

- **Is this a live company zone?** If it carries a site and email
  (MX, SPF, DKIM, DMARC, a sending subdomain), then **every change must be
  additive**. Never edit or delete an existing record to make a deploy work:
  you will take down mail, not just a website.

## 3. Attach the hostname in config, not by hand

Add a route to `wrangler.jsonc`:

```jsonc
"routes": [
  { "pattern": "app.example.com", "custom_domain": true }
]
```

`custom_domain: true` is the whole point: Cloudflare creates the DNS record and
provisions the certificate, and cleans both up if the route is removed.

**The trap.** Because Cloudflare owns that record, a hand-added CNAME in the
dashboard is not "also fine": the *next* deploy fails with `hostname already has a
DNS record`, or, with no TTY, wrangler overwrites the record without asking. So
deploy only when the named query in step 2 came back empty or shows this Worker's
own proxied `AAAA 100::` (it is this Worker's only when the hostname's entry in
`GET /accounts/<account-id>/workers/domains` has this Worker's name in `service`). Any other record: stop and ask the zone's owner.

## 4. Deploy, then actually look at it

```bash
npm run deploy     # or, after the app's build: npx wrangler deploy
```

A success line is not proof. The failure mode this class of change has is a
build that deploys cleanly and renders blank in production: it has happened, and
`wrangler deploy` printed "Success" on that occasion too.

So, in order:

1. DNS was created: re-query the record and confirm it exists and is proxied.
2. It serves: `curl` the hostname until you get a 200. The certificate can take
   a moment after the first deploy, so retry rather than declaring failure.
3. It *renders*: open the real URL in a browser and check the things the build
   cannot tell you: element counts, client-side library initialisation, and the
   browser console. `curl` returning 200 with the right `<title>` is not the
   same as a working page.
4. If the app has themes or modes, check them **at the live URL**, not just
   locally.

## 5. Record it before you finish

Update the repo's own docs in the same commit: the live URL, the credential
path, and the trap above. For a public repo the credential path stays out of the repo and goes in your private `repos/<project>/AGENTS.md` instead. A README that still says `wrangler login` and
`<name>.<subdomain>.workers.dev` sends the next person down a path that does not
exist.

## Why this shape

- Credentials from a secret store, not a login: survives being run by an agent
  with no TTY, and leaves nothing on disk.
- `custom_domain` over a manual DNS record: one source of truth for the record
  and the certificate, and no drift when the Worker is removed.
- Additive-only on live zones: the blast radius of a mistake is someone's email,
  which is a far worse outcome than a failed deploy.
