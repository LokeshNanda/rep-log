# Rep Log cloud sync (Cloudflare)

An optional backend for Rep Log that you run in your own Cloudflare account: one Worker (`worker.js`) in front of one D1 database. With it turned on, the app keeps a second copy of everything (workout sessions, food days, body weight, inventory, custom exercises, settings) in D1 and keeps your devices in step with each other.

It fits comfortably in Cloudflare's free plan for personal use: a day of logging is a few dozen small requests and a few dozen rows. Check the current Workers and D1 free limits in your dashboard if you plan to share one Worker between many people.

## Set up with Wrangler (about 5 minutes)

You need Node.js and a Cloudflare account. From this `cloudflare/` folder:

```sh
npx wrangler login
npx wrangler d1 create rep-log
```

Copy the `database_id` it prints into `wrangler.toml`, then:

```sh
npx wrangler secret put SYNC_TOKEN   # paste a long random string, this is your password
npx wrangler deploy
```

`deploy` prints your Worker URL, for example `https://rep-log-sync.<you>.workers.dev`. The table and views are created automatically on the first sync, so there is no migration step.

To generate a token: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`

## Set up in the dashboard (no tools)

1. **Storage & Databases > D1 > Create**: name it `rep-log`.
2. **Workers & Pages > Create > Worker**: name it `rep-log-sync`, deploy the placeholder, then **Edit code**, replace everything with the contents of `worker.js`, and deploy.
3. In the Worker's **Settings > Bindings**, add a **D1 database** binding with the variable name `DB` pointing at `rep-log`.
4. In **Settings > Variables and Secrets**, add a **Secret** named `SYNC_TOKEN` with a long random value.

## Turn it on in the app

Home screen > **Settings & data** > **Cloud sync**. Paste the Worker URL, then the token. Do the same on every device you use. The URL and token are included in backups.

- The first sync from a device only adds to the cloud copy. If the same record exists in both places, the cloud version wins, so connecting a new or freshly restored phone cannot overwrite your history.
- After that, edits sync a couple of seconds after you make them, and when the app opens, regains focus or comes back online. Offline edits wait and go up later.
- If two devices edit the same record (one session, one food day, one weight entry), the later edit wins. Different records never conflict.
- Leaving the URL blank turns sync off. Nothing is deleted, on the device or in D1.

Optional: to serve it from your own domain, add a custom domain or route (for example `sync.example.com`) under the Worker's **Settings > Domains & Routes**.

## Your data, for analytics

Everything is in one table, `records (kind, id, data, updated_at, deleted, rev)`, with the record's JSON in `data`. These views flatten it for SQL:

| View | One row per | Columns |
|---|---|---|
| `v_sessions` | workout | `id, date, type, clock_in, clock_out, unit, notes` |
| `v_sets` | set | `session_id, date, type, exercise, set_no, weight, reps, unit` |
| `v_food_items` | item on a food day | `date, name, kcal, protein, price, qty, done` |
| `v_food_days` | food day (ticked items only) | `date, kcal, protein, price, items` |
| `v_weights` | weigh-in | `date, weight` |

Run queries in the dashboard's D1 console, or from here:

```sh
npx wrangler d1 execute rep-log --remote --command "SELECT exercise, MAX(weight) AS best FROM v_sets GROUP BY exercise ORDER BY best DESC"
npx wrangler d1 execute rep-log --remote --command "SELECT d.date, d.kcal, w.weight FROM v_food_days d LEFT JOIN v_weights w USING (date) ORDER BY d.date DESC LIMIT 30"
```

`weight` in `v_sets` is NULL for bodyweight sets. Weights are in the unit shown in the `unit` column (sessions) or the app's unit setting (body weight).

## Security

- The token is the only thing protecting the data, so make it long and random and treat it like a password. Anyone with the URL and token can read and change everything.
- To rotate it, run `npx wrangler secret put SYNC_TOKEN` again, then enter the new token on each device (re-entering makes that device do a fresh, additive first sync).
- The Worker allows requests from any origin, because the token, not the origin, is the gate.

## Local development

```sh
echo "SYNC_TOKEN=test-token" > .dev.vars
npx wrangler dev --local
```

Then use `http://localhost:8787` as the Worker URL in the app.

## API

`GET /` returns `{ "ok": true }` (no auth), handy for checking a deploy.

`POST /sync` with `Authorization: Bearer <SYNC_TOKEN>`:

```json
{ "since": 42, "changes": [
  { "kind": "weight", "id": "2026-12-11", "t": 1796985600000, "data": 72.4 },
  { "kind": "session", "id": "sess-1796900000000", "t": 1796985600000, "deleted": true }
] }
```

It applies each change if its `t` (edit time, ms) is newer than the stored one, then returns every record changed after revision `since`, plus the stored version of any pushed change that lost:

```json
{ "changes": [{ "kind": "food", "id": "2026-12-11", "t": 1796985000000, "deleted": false, "data": { "items": [] } }],
  "cursor": 57, "more": false }
```

At most 100 changes per request and 200 records per response; `more: true` means call again with the new `cursor`.
