// Rep Log cloud sync: a Cloudflare Worker over one D1 table.
//
// Every syncable thing in the app (a workout session, a food day, a body
// weight entry, the inventory, custom exercises, settings) is one row in
// `records`, keyed by (kind, id), with its JSON in `data`.
//
// Conflicts resolve per record, last write wins, by the editing device's
// timestamp (`updated_at`). Deletes are kept as tombstones so they reach
// every device. `rev` is a server-side counter bumped on every accepted
// write; a device remembers the highest rev it has seen and asks only for
// rows after it.
//
// Bindings: DB (a D1 database) and SYNC_TOKEN (a secret). See README.md.

const MAX_PUSH = 100;          // records accepted per request
const PAGE = 200;              // records returned per request
const MAX_DATA = 256 * 1024;   // JSON characters per record
const MAX_SKEW = 24 * 60 * 60 * 1000; // a device clock may run this far ahead

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};

// The table, plus read-only views that flatten the JSON for analytics.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS records (
     kind TEXT NOT NULL,
     id TEXT NOT NULL,
     data TEXT,
     updated_at INTEGER NOT NULL,
     deleted INTEGER NOT NULL DEFAULT 0,
     rev INTEGER NOT NULL,
     PRIMARY KEY (kind, id)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS records_rev ON records (rev)`,
  `CREATE VIEW IF NOT EXISTS v_sessions AS
     SELECT id,
            json_extract(data, '$.date') AS date,
            json_extract(data, '$.type') AS type,
            json_extract(data, '$.clockIn') AS clock_in,
            json_extract(data, '$.clockOut') AS clock_out,
            json_extract(data, '$.unit') AS unit,
            json_extract(data, '$.notes') AS notes
     FROM records WHERE kind = 'session' AND deleted = 0`,
  `CREATE VIEW IF NOT EXISTS v_sets AS
     SELECT r.id AS session_id,
            json_extract(r.data, '$.date') AS date,
            json_extract(r.data, '$.type') AS type,
            json_extract(e.value, '$.name') AS exercise,
            s.key + 1 AS set_no,
            json_extract(s.value, '$.weight') AS weight,
            json_extract(s.value, '$.reps') AS reps,
            json_extract(r.data, '$.unit') AS unit
     FROM records r, json_each(r.data, '$.entries') e, json_each(e.value, '$.sets') s
     WHERE r.kind = 'session' AND r.deleted = 0`,
  `CREATE VIEW IF NOT EXISTS v_food_items AS
     SELECT r.id AS date,
            json_extract(i.value, '$.name') AS name,
            json_extract(i.value, '$.kcal') AS kcal,
            json_extract(i.value, '$.protein') AS protein,
            json_extract(i.value, '$.price') AS price,
            json_extract(i.value, '$.qty') AS qty,
            json_extract(i.value, '$.done') AS done
     FROM records r, json_each(r.data, '$.items') i
     WHERE r.kind = 'food' AND r.deleted = 0`,
  `CREATE VIEW IF NOT EXISTS v_food_days AS
     SELECT date,
            ROUND(SUM(kcal * qty), 1) AS kcal,
            ROUND(SUM(protein * qty), 1) AS protein,
            ROUND(SUM(price * qty), 2) AS price,
            COUNT(*) AS items
     FROM v_food_items WHERE done = 1 GROUP BY date`,
  `CREATE VIEW IF NOT EXISTS v_weights AS
     SELECT id AS date, CAST(data AS REAL) AS weight
     FROM records WHERE kind = 'weight' AND deleted = 0`,
];

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json' }, CORS),
  });
}

// Creates the table and views the first time each Worker instance runs,
// so there is no separate migration step.
let ready = null;
function init(env) {
  if (!ready) {
    ready = env.DB.batch(SCHEMA.map(sql => env.DB.prepare(sql)))
      .catch(e => { ready = null; throw e; });
  }
  return ready;
}

async function authorized(req, env) {
  const m = /^Bearer (.+)$/.exec(req.headers.get('Authorization') || '');
  if (!m) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all(
    [m[1], env.SYNC_TOKEN].map(s => crypto.subtle.digest('SHA-256', enc.encode(s)))
  );
  return crypto.subtle.timingSafeEqual(a, b);
}

// Validates one pushed change; returns null when it is malformed.
function cleanChange(c, now) {
  if (!c || typeof c.kind !== 'string' || !/^[a-z]{1,20}$/.test(c.kind)) return null;
  if (typeof c.id !== 'string' || !c.id || c.id.length > 100) return null;
  if (!Number.isSafeInteger(c.t) || c.t < 1) return null;
  const deleted = c.deleted === true;
  let data = null;
  if (!deleted) {
    if (c.data === undefined || c.data === null) return null;
    data = JSON.stringify(c.data);
    if (data.length > MAX_DATA) return null;
  }
  return { kind: c.kind, id: c.id, t: Math.min(c.t, now + MAX_SKEW), deleted: deleted ? 1 : 0, data };
}

function toChange(row) {
  return {
    kind: row.kind,
    id: row.id,
    t: row.updated_at,
    deleted: !!row.deleted,
    data: row.deleted || row.data == null ? null : JSON.parse(row.data),
  };
}

// POST /sync  { since, changes: [{ kind, id, t, data } | { kind, id, t, deleted: true }] }
// Applies the pushed changes, then returns everything after `since`:
//   { changes: [{ kind, id, t, deleted, data }], cursor, more }
// A pushed change that loses to a newer stored version comes back in
// `changes`, so the device ends up holding the winning version.
async function sync(req, env) {
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'body must be JSON' }, 400); }
  const since = body && Number.isSafeInteger(body.since) && body.since > 0 ? body.since : 0;
  const raw = body && Array.isArray(body.changes) ? body.changes : [];
  if (raw.length > MAX_PUSH) return json({ error: 'too many changes, max ' + MAX_PUSH }, 413);

  const now = Date.now();
  const pushed = [];
  for (const c of raw) {
    const ok = cleanChange(c, now);
    if (!ok) return json({ error: 'malformed change', kind: c && c.kind, id: c && c.id }, 400);
    pushed.push(ok);
  }

  await init(env);

  const upsert = env.DB.prepare(
    `INSERT INTO records (kind, id, data, updated_at, deleted, rev)
     VALUES (?1, ?2, ?3, ?4, ?5, (SELECT COALESCE(MAX(rev), 0) + 1 FROM records))
     ON CONFLICT (kind, id) DO UPDATE SET
       data = excluded.data, updated_at = excluded.updated_at,
       deleted = excluded.deleted, rev = excluded.rev
     WHERE excluded.updated_at > records.updated_at`
  );
  const head = env.DB.prepare(`SELECT COALESCE(MAX(rev), 0) AS rev FROM records`);
  const stored = env.DB.prepare(
    `SELECT kind, id, data, updated_at, deleted, rev FROM records WHERE kind = ?1 AND id = ?2`
  );
  const pull = env.DB.prepare(
    `SELECT kind, id, data, updated_at, deleted, rev FROM records
     WHERE rev > ?1 ORDER BY rev LIMIT ?2`
  );

  // One batch is one transaction: note the head revision, write, read back
  // what is stored for each pushed key, then read what the device is missing.
  const results = await env.DB.batch([
    head,
    ...pushed.map(c => upsert.bind(c.kind, c.id, c.data, c.t, c.deleted)),
    ...pushed.map(c => stored.bind(c.kind, c.id)),
    pull.bind(since, PAGE + 1),
  ]);

  const n = pushed.length;
  const before = results[0].results[0].rev; // rows above this were written by this request
  const out = new Map();

  // A pushed change lost if its row was not rewritten: send back the winner.
  for (let i = n + 1; i < 2 * n + 1; i++) {
    for (const row of results[i].results) {
      if (row.rev <= before) out.set(row.kind + '/' + row.id, toChange(row));
    }
  }

  const rows = results[2 * n + 1].results;
  const more = rows.length > PAGE;
  const page = more ? rows.slice(0, PAGE) : rows;
  const sent = new Set(pushed.map(c => c.kind + '/' + c.id));
  for (const row of page) {
    const key = row.kind + '/' + row.id;
    if (row.rev > before && sent.has(key)) continue; // the echo of what this request just wrote
    out.set(key, toChange(row));
  }

  return json({
    changes: [...out.values()],
    cursor: page.length ? page[page.length - 1].rev : since,
    more,
  });
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    try {
      if (req.method === 'GET' && path === '') return json({ ok: true, service: 'rep-log-sync' });
      if (req.method === 'POST' && path === '/sync') {
        if (!env.DB) return json({ error: 'D1 binding DB is missing' }, 500);
        if (!env.SYNC_TOKEN) return json({ error: 'SYNC_TOKEN secret is not set' }, 500);
        if (!(await authorized(req, env))) return json({ error: 'unauthorized' }, 401);
        return await sync(req, env);
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: 'server error', detail: String(e && e.message || e) }, 500);
    }
  },
};
