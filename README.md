# Rep Log

A workout logger for Push / Pull / Legs training, built to feed an LLM coach. Installable as an app (PWA) and fully offline-capable.

**Live:** https://lokeshnanda.com/rep-log/

## How it works

1. Tap **Push**, **Pull**, or **Legs** — your last session of that type loads with exercises, weights, reps, warm-up, and stretch prefilled. Each set shows a faint "was 40kg×12" hint from the previous time you did that exercise.
2. Tap **Clock in** on arrival (stamps the time in your chosen time zone, editable). Log your warm-up activity and minutes.
3. As you train, tick sets done — each tick starts the rest timer (60/90/120s, configurable on the home screen) with a vibration when time's up. Add/remove sets and exercises; custom exercise names are remembered. Removing a set or exercise shows an Undo toast instead of a confirmation. Tap an exercise's name to see its progress: best set, a trend sparkline, and recent sessions.
4. Pick a stretch duration, jot optional notes for the coach, and tap **Clock out**.
5. Tap **Copy for LLM** (or the share button to send straight to another app):

   ```
   Workout Log — Push Day — 6 Aug 2026
   Clock-in: 06:32 IST · Clock-out: 07:48 IST · Time in gym: 1h 16m

   Warm-up: Treadmill — 10 min
   1. Bench Press: 40kg×12, 45kg×10, 45kg×8
   2. Dips: BW×15
   Stretch: 10 min
   Notes: Right shoulder slightly tight
   ```

6. **Finish & Save** stores the session. Browse, re-copy, edit, or delete past sessions under **History**; the **Calendar** shows your gym days, current streak, and best streak. If the app closes mid-workout, nothing is lost: the session is autosaved as a draft and the home screen offers to resume it.

## Food and weight

The **Food** card on the home screen opens today's food log, modeled on a simple calorie spreadsheet: a list of items with calories, protein and price, a running total, and what is left against your daily goals.

- **Inventory** is the master list of things you eat, with per-serving calories, protein and price. Editing an item never changes past days, because each day keeps its own copy of the numbers.
- **Prefill and tick**: a new day opens prefilled (unticked) with anything you ate on at least 3 of your last 7 logged days. Tick what you ate; only ticked items count. Use the stepper for portions (×0.25, ×0.5, ×2), tap an item to edit it for that day, drag the ⠿ handle to reorder (the order carries into the next day's prefill), tap × to remove an item from the day (with Undo), and add anything else by searching the inventory or typing a new item.
- **Weight**: enter one number per day on the home screen. The **Weekly** view shows each Monday-to-Sunday week's average, the change from the week before, and a trend line.
- **Calorie goal graph**: a GitHub-style grid of the last 20 weeks at the bottom of the food screen. A logged day is green when its total is at or under the calorie goal and red when over; unlogged days stay grey. Tap a square to open that day.
- **Copy for LLM** on the food screen exports the day's ticked items, totals against goals, and body weight for the coach.

Food and weight stay on the device (and in backups) unless you turn on **Cloud sync**; website sync does not send them.

## Insights

The **Insights** button on the home screen opens a dashboard over the last 7, 30 or 90 days, built from the food, weight and workout data already on the device.

- **Highlights**: plain-language findings, for example your weight trend per week, an estimated maintenance calorie level (average intake adjusted by the weight trend), how often you met your goals, your hardest weekday, training-day versus rest-day intake, a lagging split, your biggest strength mover, stalled lifts, and food cost.
- **Food**: average calories and protein, goal-met rate, a calories-per-day chart against the goal, and where the calories and the money go.
- **Weight**: 7-day average, change over the range, rate per week, and a chart of daily entries with a 7-day average line.
- **Training**: sessions, sessions per week, average time, split balance, and per-exercise change in estimated 1RM.

Averages cover logged days only, and findings appear only when there is enough data to support them.

## Settings (home screen)

- **Food goals**: daily calorie and protein targets (default 1800 kcal, 110g).
- **Time zone** — auto-detects your device; pin any IANA zone for travel.
- **Units** — kg or lb (labels new logs; saved history keeps the unit it was logged in).
- **Rest timer** — 60s / 90s / 120s / off.
- **Custom exercises**: rename or delete exercises you've added; a rename can also update past sessions so hints stay consistent.

## Data

Everything lives in your browser's localStorage — no server, no account. **Export backup / Import backup** moves your full history, custom exercises, and settings between devices. Leave the weight blank for bodyweight exercises (logged as `BW`).

Browser storage can be lost: clearing site data, uninstalling the app, a lost or reset phone, or the browser evicting storage for a site it thinks is unused all wipe it. Export a backup now and then, or turn on cloud sync.

**Cloud sync (optional, your own Cloudflare account).** The "Cloud sync" setting keeps a second copy of everything (sessions, food days, body weight, inventory, custom exercises, settings) in a Cloudflare D1 database that you own, and keeps your devices in step with each other. You deploy one small Worker from the [`cloudflare/`](cloudflare/README.md) folder (free plan is enough for personal use), then paste its URL and token into the app. Edits sync a couple of seconds after you make them and whenever the app opens; offline edits go up later. If two devices change the same record, the later edit wins. The first sync from a device only adds to the cloud copy, so connecting a new phone restores your history instead of overwriting it. The data sits in plain SQL tables and views, ready for your own analytics.

**Website sync (optional).** The "Website sync" setting pushes two things with one token: gym *days* (dates only) to the public consistency grid on [lokeshnanda.com/now](https://lokeshnanda.com/now/), and *full sessions* (exercises, weights, times, notes) to a private, token-protected endpoint that only the owner's private workout site can read; nothing public ever serves them. Paste the sync token once (it travels with backups); every saved session is pushed at that moment as a one-time history load, and new saves, edits and deletes push automatically after that, with an offline queue that retries the next time the app opens. Blank the token to turn both off. The first time the app opens with a token set, it also pulls the grid's dates back in once: any gym day the website has that the app does not (for example days marked there by hand) becomes a marked day, which counts in the home card, calendar, streaks and Insights but has no workout details. Marked days travel with backups and cloud sync.

## Roadmap

The feature roadmap lives in [docs/ROADMAP.md](docs/ROADMAP.md). The primary use case is feeding an AI coach (the log is pasted daily into Google Fitbit's AI coach), so the coach loop leads the list.

## Deploying

Static files, no build. Deploy the folder (index.html, sw.js, manifest.webmanifest, icons/) to any static host. The `cloudflare/` folder is the optional sync backend and is deployed separately (see its README). **When deploying an update, bump the `CACHE` version at the top of `sw.js`.** Icons are pre-rendered; regenerate after editing `icons/icon.svg` with `node scripts/make-icons.mjs` (needs `playwright-core` + Edge).
