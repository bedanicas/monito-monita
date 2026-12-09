// Cloudflare host: a Worker that serves index.html and answers /api/store, backed by a D1 database.
// The party logic lives in lib/core.js.
import { makeStore, handle } from '../lib/core.js';

// D1 is SQL, so these three small tables stand in for the Redis strings, hashes and lists the party logic uses.
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS hash (k TEXT NOT NULL, f TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (k, f))',
  'CREATE TABLE IF NOT EXISTS list (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT NOT NULL, v TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS list_k ON list (k, id)'
];
let schemaReady = false;

// Turn one Redis-style command into D1 statements, plus a function that reads the answer from their results.
function plan(db, [cmd, k, ...a]) {
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  const changes = r => r.meta.changes;
  switch (cmd) {
    case 'GET': return [[q('SELECT v FROM kv WHERE k = ?', k)], ([r]) => r.results[0]?.v ?? null];
    case 'SET':
      if (a[1] === 'NX') return [[q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT DO NOTHING', k, a[0])], ([r]) => changes(r) ? 'OK' : null];
      return [[q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, a[0])], () => 'OK'];
    case 'SETNX': return [[q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT DO NOTHING', k, a[0])], ([r]) => changes(r)];
    case 'DEL': {
      const stmts = [];
      for (const key of [k, ...a]) stmts.push(q('DELETE FROM kv WHERE k = ?', key), q('DELETE FROM hash WHERE k = ?', key), q('DELETE FROM list WHERE k = ?', key));
      return [stmts, rs => rs.filter(r => changes(r) > 0).length];
    }
    case 'HGET': return [[q('SELECT v FROM hash WHERE k = ? AND f = ?', k, a[0])], ([r]) => r.results[0]?.v ?? null];
    case 'HSET': return [[q('INSERT INTO hash (k, f, v) VALUES (?, ?, ?) ON CONFLICT (k, f) DO UPDATE SET v = excluded.v', k, a[0], a[1])], () => 1];
    case 'HSETNX': return [[q('INSERT INTO hash (k, f, v) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', k, a[0], a[1])], ([r]) => changes(r)];
    case 'HDEL': return [[q('DELETE FROM hash WHERE k = ? AND f = ?', k, a[0])], ([r]) => changes(r)];
    case 'HGETALL': return [[q('SELECT f, v FROM hash WHERE k = ?', k)], ([r]) => r.results.flatMap(x => [x.f, x.v])];
    case 'HKEYS': return [[q('SELECT f FROM hash WHERE k = ?', k)], ([r]) => r.results.map(x => x.f)];
    case 'HLEN': return [[q('SELECT COUNT(*) AS n FROM hash WHERE k = ?', k)], ([r]) => r.results[0].n];
    case 'LPUSH': return [[q('INSERT INTO list (k, v) VALUES (?, ?)', k, a[0])], () => 1];
    case 'LTRIM': // only LTRIM key 0 n is used: keep the newest n + 1
      return [[q('DELETE FROM list WHERE k = ? AND id NOT IN (SELECT id FROM list WHERE k = ? ORDER BY id DESC LIMIT ?)', k, k, Number(a[1]) + 1)], () => 'OK'];
    case 'LRANGE': {
      const start = Number(a[0]), stop = Number(a[1]);
      return [[q('SELECT v FROM list WHERE k = ? ORDER BY id DESC LIMIT ? OFFSET ?', k, stop < 0 ? -1 : stop - start + 1, start)], ([r]) => r.results.map(x => x.v)];
    }
    default: throw new Error('Unsupported storage command ' + cmd);
  }
}

function d1Redis(db) {
  // Each call runs as one D1 batch, which is a single transaction.
  return async (...cmds) => {
    const plans = cmds.map(c => plan(db, c));
    const results = await db.batch(plans.flatMap(p => p[0]));
    let i = 0;
    return plans.map(([stmts, read]) => { const rs = results.slice(i, i + stmts.length); i += stmts.length; return read(rs); });
  };
}

const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname !== '/api/store') return env.ASSETS.fetch(req);
    if (!env.DB) return json(500, { error: 'The database isn’t connected. Add the D1 binding named DB in wrangler.jsonc.' });
    if (!schemaReady) { await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s))); schemaReady = true; }
    let body;
    try { body = req.method === 'POST' ? await req.json() : { action: 'state' }; } catch (_) { return json(400, { error: 'Bad request.' }); }
    const sendMail = env.EMAIL && env.FROM_EMAIL
      ? m => env.EMAIL.send({ ...m, from: env.FROM_NAME ? { email: env.FROM_EMAIL, name: env.FROM_NAME } : env.FROM_EMAIL })
      : null;
    const store = makeStore({
      redis: d1Redis(env.DB),
      prefix: env.STORE_PREFIX || 'mm:',
      sendMail,
      origin: env.SITE_URL || url.origin,
      waitUntil: p => ctx.waitUntil(p)
    });
    const { status, data } = await handle(store, body, req.headers.get('x-admin-key'), env.ADMIN_KEY || '', 'Cloudflare Worker');
    return json(status, data);
  }
};
