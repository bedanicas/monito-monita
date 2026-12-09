// Party storage logic. The server side of the gift exchange.
// The server never sees real-name-to-code-name links in the clear: those are encrypted in the browser.
import crypto from 'node:crypto';

// The host (src/worker.js) hands in a redis(...cmds) function that runs Redis-style commands and returns their results in order.
const DEFAULT_TITLE = 'Monito-Monita';
const EMAIL_OK = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;

export function makeStore({ redis, prefix = 'mm:', defaultNames = [], sendMail = null, origin = '', waitUntil = p => p }) {
const P = prefix;
const DEFAULT_CONFIG = { names: defaultNames };
const j = s => (s ? JSON.parse(s) : null);
const hashToObj = arr => { const o = {}; for (let i = 0; arr && i < arr.length; i += 2) o[arr[i]] = JSON.parse(arr[i + 1]); return o; };
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const slug = n => n.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const isStr = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max;
const isObj = o => o && typeof o === 'object' && !Array.isArray(o);
// Code names are compared without case, spaces or punctuation, so "Apple", "apple" and "Ap ple" count as the same.
const norm = s => String(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const CODE_OK = /^[\p{Script=Latin}\p{N} .'\-]+$/u;


// Party settings live with the names. Older saved configs only have names, so fill in the rest.
const cfgOf = raw => ({ title: DEFAULT_TITLE, words: 'filipino', codenames: true, names: DEFAULT_CONFIG.names, ...(j(raw) || {}) });
async function getConfig() { return cfgOf((await redis(['GET', P + 'config']))[0]); }
const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Tell everyone who joined (and has an email on file) that the draw is done. Never says who picked whom.
async function emailDraw() {
  if (!sendMail) return { sent: 0, failed: [], noEmail: [], off: true };
  const [cfgRaw, joined, emailsRaw] = await redis(['GET', P + 'config'], ['HKEYS', P + 'claims'], ['HGETALL', P + 'emails']);
  const cfg = cfgOf(cfgRaw), emails = {};
  for (let i = 0; emailsRaw && i < emailsRaw.length; i += 2) emails[emailsRaw[i]] = emailsRaw[i + 1];
  const nameOf = s => (findName(cfg, s) || { name: s }).name;
  const pick = cfg.words === 'english' ? 'giftee' : 'nabunot';
  const url = origin || '';
  let sent = 0; const failed = [], noEmail = [];
  for (const s of joined || []) {
    if (!emails[s]) { noEmail.push(nameOf(s)); continue; }
    const name = nameOf(s);
    const text = `Hi ${name},\n\nThe draw for ${cfg.title} is done! Open ${url} and sign in with your password to see your ${pick}.\n\nKeep it a secret!`;
    const html = `<p>Hi ${escHtml(name)},</p><p>The draw for <strong>${escHtml(cfg.title)}</strong> is done! <a href="${escHtml(url)}">Open the site</a> and sign in with your password to see your ${pick}.</p><p>Keep it a secret! 🎁</p>`;
    try { await sendMail({ to: emails[s], subject: `🎁 The ${cfg.title} draw is done`, text, html }); sent++; }
    catch (e) { failed.push(name + (e && e.code ? ' (' + e.code + ')' : '')); }
  }
  await orgLog('Organizer’s draw email went to ' + sent + (sent === 1 ? ' person' : ' people') + (failed.length ? '. Failed for ' + failed.join(', ') : ''));
  return { sent, failed, noEmail };
}
async function log(text) { await redis(['LPUSH', P + 'log', JSON.stringify({ at: Date.now(), text })], ['LTRIM', P + 'log', 0, 29]); }
// Organizer-only activity (lookups, resets, setup) goes to a separate log shown in Organizer tools.
async function orgLog(text) { await redis(['LPUSH', P + 'orglog', JSON.stringify({ at: Date.now(), text })], ['LTRIM', P + 'orglog', 0, 49]); }
const isOrgText = t => /^Organizer /.test(t);
function findName(config, s) {
  const n = (config.names || []).find(x => slug(x) === s);
  return n ? { name: n } : null;
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const k = crypto.randomInt(i + 1); [a[i], a[k]] = [a[k], a[i]]; } return a; }

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

// Public view: no code names, no pairs, no who-is-whom.

const REVEAL_TEXT = 'Real names are revealed! Open the app to see who your code name really is.';
// Draw-related activity only shows for the current draw, so undone draws leave no trace in the family's list.
const isDrawText = t => /^The draw happened/.test(t) || / updated their wish list$/.test(t) || t === REVEAL_TEXT;
async function state() {
  const [config, admin, draw, claims, poolLen, logs] = await redis(
        ['GET', P + 'config'], ['GET', P + 'admin'], ['GET', P + 'draw'],
    ['HGETALL', P + 'claims'], ['HLEN', P + 'pool'], ['LRANGE', P + 'log', 0, 29]
  );
  const a = j(admin), d = j(draw), c = hashToObj(claims);
  const keepDraw = x => !isDrawText(x.text) || (d && x.at >= d.at && (x.text !== REVEAL_TEXT || d.revealed));
  return {
    config: cfgOf(config),
        admin: a ? { pub: a.pub } : null,
        draw: d ? { at: d.at, revealed: !!d.revealed } : null,
    joined: Object.keys(c).sort(), poolSize: poolLen || 0,
    wishCount: Object.values(c).filter(x => x.wish === true).length,
    log: (logs || []).map(x => JSON.parse(x)).filter(x => !isOrgText(x.text)).filter(keepDraw).slice(0, 15)
  };
}

const actions = {
  async state() { return state(); },

  // Organizer view: deliberately no code names and no pairs. Real names are sealed so only the organizer's passphrase opens them.
      async adminState() {
    const [admin, draw, pool, delivered, claimsRaw, pubLog, privLog, emailsRaw, startersRaw] = await redis(['GET', P + 'admin'], ['GET', P + 'draw'], ['HGETALL', P + 'pool'], ['HLEN', P + 'letters'],
      ['HGETALL', P + 'claims'], ['LRANGE', P + 'log', 0, 29], ['LRANGE', P + 'orglog', 0, 49], ['HGETALL', P + 'emails'], ['HGETALL', P + 'starter']);
    const emails = {}; for (let i = 0; emailsRaw && i < emailsRaw.length; i += 2) emails[emailsRaw[i]] = emailsRaw[i + 1];
    const starters = {}; for (let i = 0; startersRaw && i < startersRaw.length; i += 2) starters[startersRaw[i]] = startersRaw[i + 1];
    const p = hashToObj(pool), entries = {};
    for (const k in p) entries[k] = { sealedName: p[k].sealedName };
    const a = j(admin), d = j(draw);
    const claims = hashToObj(claimsRaw), wishes = {};
    for (const k in claims) wishes[k] = typeof claims[k].wish === 'boolean' ? claims[k].wish : null;
        const orglog = [...(privLog || []), ...(pubLog || [])].map(x => JSON.parse(x)).filter(x => isOrgText(x.text)).sort((x, y) => y.at - x.at).slice(0, 50);
    const recoverable = Object.keys(claims).filter(k => claims[k].escrow).sort();
    return { lock: a ? a.lock : null, emails, starters, canEmail: !!sendMail, entries, drawn: !!d, revealed: !!(d && d.revealed), inDraw: d ? Object.keys(d.pairs || {}).length : 0, delivered: delivered || 0, recoverable, wishes, orglog };
  },
  // One answer per request, and the server logs it, so a look-up can't happen quietly.
  async lookup({ want, entryId, codename }) {
    const texts = {
      code2name: 'Organizer looked up who is behind one code name',
      name2code: 'Organizer looked up one person’s code name',
      pickCode: 'Organizer looked up one person’s pick (as a code name)',
      pickName: 'Organizer looked up one person’s pick (as a real name)'
    };
    if (!texts[want]) fail(400, 'Unknown look-up.');
    let id = null;
    if (isStr(codename, 80)) {
      id = (await redis(['HGET', P + 'codes', norm(codename)]))[0];
      if (!id) { const pool = hashToObj((await redis(['HGETALL', P + 'pool']))[0]); id = Object.keys(pool).find(k => norm(pool[k].codename) === norm(codename)) || null; }
      if (!id) fail(404, 'Nobody has that code name. Check the spelling.');
    } else if (isStr(entryId, 64) && want !== 'code2name') id = entryId;
    else fail(400, want === 'code2name' ? 'Type the code name to look up.' : 'Choose who to look up.');
    const [entryRaw, drawRaw] = await redis(['HGET', P + 'pool', id], ['GET', P + 'draw']);
    if (!entryRaw) fail(404, 'Couldn’t find them. They may have been reset.');
    const e = JSON.parse(entryRaw);
    // Only echo a code name back when the organizer typed it in; never add one she didn't ask for.
    const asked = isStr(codename, 80) ? { asked: e.codename } : {};
    let out;
    if (want === 'code2name') out = { sealedName: e.sealedName, ...asked };
    else if (want === 'name2code') out = { codename: e.codename };
    else {
      const pairs = (j(drawRaw) || {}).pairs;
      if (!pairs) return { noDraw: true };
      const t = pairs[id] ? j((await redis(['HGET', P + 'pool', pairs[id]]))[0]) : null;
      if (!t) fail(404, 'They aren’t in this draw.');
      out = want === 'pickCode' ? { codename: t.codename, ...asked } : { sealedName: t.sealedName, ...asked };
    }
    await orgLog(texts[want]);
        return out;
  },
  // Hand each person's name to their Santa right after the draw. The organizer's browser gets each nabunot's entry id
  // with an anonymous Santa key, so it can seal the name to the right Santa without learning who that Santa is.
  async deliveryKeys() {
    const [drawRaw, poolRaw] = await redis(['GET', P + 'draw'], ['HGETALL', P + 'pool']);
    const pairs = (j(drawRaw) || {}).pairs; if (!pairs) fail(409, 'Run the draw first.');
    const pool = hashToObj(poolRaw);
    return { keys: shuffle(Object.keys(pairs).filter(g => pool[g] && pool[pairs[g]]).map(g => ({ entryId: pairs[g], pub: pool[g].pub }))) };
  },
  async allEscrows() {
    const claims = hashToObj((await redis(['HGETALL', P + 'claims']))[0]), out = {};
    for (const k in claims) if (claims[k].escrow) out[k] = claims[k].escrow;
        return { escrows: out };
  },
  // Fill in who has written a wish list, read from the backup copies in the organizer's browser.
  async setWishes({ wishes }) {
    if (!isObj(wishes)) fail(400, 'Something is missing.');
    const claims = hashToObj((await redis(['HGETALL', P + 'claims']))[0]);
    const cmds = Object.keys(wishes).filter(k => claims[k] && typeof wishes[k] === 'boolean').map(k => ['HSET', P + 'claims', k, JSON.stringify({ ...claims[k], wish: wishes[k] })]);
    if (cmds.length) await redis(...cmds);
    return { ok: true, updated: cmds.length };
  },
  async deliverAll({ letters }) {
    if (!Array.isArray(letters) || letters.length > 300) fail(400, 'Something is missing.');
    const pairs = (j((await redis(['GET', P + 'draw']))[0]) || {}).pairs; if (!pairs) fail(409, 'Run the draw first.');
    const santaOf = {}; for (const g in pairs) santaOf[pairs[g]] = g;
    // HSETNX: never overwrite a letter the person already sent themselves (it may have a newer wish list).
    const cmds = letters.filter(l => l && isStr(l.entryId, 64) && isObj(l.sealed) && santaOf[l.entryId]).map(l => ['HSETNX', P + 'letters', santaOf[l.entryId], JSON.stringify(l.sealed)]);
    if (cmds.length) await redis(...cmds);
    await orgLog('Organizer sent everyone their picks');
    return { ok: true, sent: cmds.length };
    },
  // Party day: the organizer's browser seals each real name to that person's Santa, then names are switched on.
  async revealNames({ letters }) {
    if (!Array.isArray(letters) || letters.length > 300) fail(400, 'Something is missing.');
    const d = j((await redis(['GET', P + 'draw']))[0]); if (!d) fail(409, 'Run the draw first.');
    const santaOf = {}; for (const g in d.pairs || {}) santaOf[d.pairs[g]] = g;
    const cmds = letters.filter(l => l && isStr(l.entryId, 64) && isObj(l.sealed) && santaOf[l.entryId]).map(l => ['HSET', P + 'names', santaOf[l.entryId], JSON.stringify(l.sealed)]);
    if (cmds.length) await redis(...cmds);
    d.revealed = true; await redis(['SET', P + 'draw', JSON.stringify(d)]);
    await log(REVEAL_TEXT); await orgLog('Organizer revealed real names');
    return { ok: true, sent: cmds.length };
  },
  async hideNames() {
    const d = j((await redis(['GET', P + 'draw']))[0]);
    await redis(['DEL', P + 'names']);
    if (d){ d.revealed = false; await redis(['SET', P + 'draw', JSON.stringify(d)]); }
    await orgLog('Organizer hid real names again');
    return { ok: true };
  },
  async unmaskAll() {
    const [pool, draw] = await redis(['HGETALL', P + 'pool'], ['GET', P + 'draw']);
    const p = hashToObj(pool), out = {};
        for (const k in p) out[k] = { codename: p[k].codename, sealedName: p[k].sealedName };
    await orgLog('Organizer viewed everything (all names, code names and picks)');
    return { pool: out, pairs: (j(draw) || {}).pairs || null };
  },

  // A participant proves they own their entry and gets their Santa's public key, to send their name and wish list.
  async santaKey({ entryId, entryToken }) {
    if (!isStr(entryId, 64) || !isStr(entryToken, 200)) fail(400, 'Something is missing.');
    const [entryRaw, drawRaw] = await redis(['HGET', P + 'pool', entryId], ['GET', P + 'draw']);
    if (!entryRaw) fail(404, 'Your sign-up was reset. Join again.');
    if (!safeEq(JSON.parse(entryRaw).entryTokenHash, sha(entryToken))) fail(403, 'Sign in again.');
    if (!drawRaw) return { drawn: false };
    const pairs = JSON.parse(drawRaw).pairs || {};
    const santa = Object.keys(pairs).find(g => pairs[g] === entryId);
    if (!santa) return { drawn: true, inDraw: false };
    const santaRaw = (await redis(['HGET', P + 'pool', santa]))[0];
        return { drawn: true, inDraw: true, pub: JSON.parse(santaRaw).pub };
  },
  // A Santa proves who they are and gets their nabunot's code name (never the real name, until the organizer reveals names).
  async myPick({ entryId, entryToken }) {
    if (!isStr(entryId, 64) || !isStr(entryToken, 200)) fail(400, 'Something is missing.');
    const [entryRaw, drawRaw] = await redis(['HGET', P + 'pool', entryId], ['GET', P + 'draw']);
    if (!entryRaw) fail(404, 'Your sign-up was reset. Join again.');
    if (!safeEq(JSON.parse(entryRaw).entryTokenHash, sha(entryToken))) fail(403, 'Sign in again.');
    const d = j(drawRaw); if (!d) return { drawn: false };
    const t = (d.pairs || {})[entryId]; if (!t) return { drawn: true, inDraw: false };
    const te = j((await redis(['HGET', P + 'pool', t]))[0]); if (!te) return { drawn: true, inDraw: false };
    return { drawn: true, inDraw: true, codename: te.codename, revealed: !!d.revealed };
  },
  async getNameLetter({ entryId, entryToken }) {
    if (!isStr(entryId, 64) || !isStr(entryToken, 200)) fail(400, 'Something is missing.');
    const [entryRaw, drawRaw, nameRaw] = await redis(['HGET', P + 'pool', entryId], ['GET', P + 'draw'], ['HGET', P + 'names', entryId]);
    if (!entryRaw || !safeEq(JSON.parse(entryRaw).entryTokenHash, sha(entryToken))) fail(403, 'Sign in again.');
    const d = j(drawRaw);
    return { sealed: d && d.revealed && nameRaw ? JSON.parse(nameRaw) : null };
  },

  async getClaim({ slug: s }) {
    if (!isStr(s, 80)) fail(400, 'Missing name.');
    const raw = (await redis(['HGET', P + 'claims', s]))[0];
        if (!raw) fail(404, 'Not joined yet.');
        const c = JSON.parse(raw);
    return { lock: c.lock, ver: c.ver || 0, hasEscrow: !!c.escrow, wish: typeof c.wish === 'boolean' ? c.wish : null };
  },

  // Wish list photos. Each person's photos are encrypted in their browser with a key only they, their Santa
  // and the organizer's backup copy hold. The server only stores the scrambled bytes.
  async saveImages({ entryId, entryToken, imgId, blob }) {
    if (![entryId, imgId].every(x => isStr(x, 64)) || !isStr(entryToken, 200) || !isObj(blob) || !isStr(blob.iv, 64) || typeof blob.ct !== 'string') fail(400, 'Something is missing.');
    if (blob.ct.length > 1400000) fail(413, 'Those photos are too big. Try fewer photos.');
    const [entryRaw, imgRaw] = await redis(['HGET', P + 'pool', entryId], ['HGET', P + 'img', imgId]);
    if (!entryRaw) fail(404, 'Your sign-up was reset. Join again.');
    if (!safeEq(JSON.parse(entryRaw).entryTokenHash, sha(entryToken))) fail(403, 'Sign in again.');
    const prev = j(imgRaw); if (prev && prev.entryId !== entryId) fail(409, 'Try again.');
    await redis(['HSET', P + 'img', imgId, JSON.stringify({ entryId, blob: { iv: blob.iv, ct: blob.ct } })]);
    return { ok: true };
  },
  async getImages({ imgId }) {
    if (!isStr(imgId, 64)) fail(400, 'Missing photos.');
    const r = j((await redis(['HGET', P + 'img', imgId]))[0]);
    return { blob: r ? r.blob : null };
  },

  // Starter wish lists: copied in by the organizer from somewhere already shared (like a planning doc), so people
  // don't have to retype them. Stored as plain text only until that person joins, then deleted.
  async starter({ slug: s }) {
    if (!isStr(s, 80)) fail(400, 'Missing name.');
    const [text, claimed] = await redis(['HGET', P + 'starter', s], ['HGET', P + 'claims', s]);
    return { text: claimed ? null : (text || null) };
  },

  async getLetter({ entryId }) {
    if (!isStr(entryId, 64)) fail(400, 'Missing entry.');
    const raw = (await redis(['HGET', P + 'letters', entryId]))[0];
    return { sealed: raw ? JSON.parse(raw) : null };
  },

      async join(b) {
    const { slug: s, entryId, pub, sealedName, lock, token, entryToken, escrow, hasWish } = b;
    if (![s, entryId, pub, token, entryToken].every(x => isStr(x, 4000)) || !isObj(sealedName) || !isObj(lock)) fail(400, 'Something is missing. Reload and try again.');
    const [cfgRaw, adminRaw, drawRaw, poolRaw] = await redis(['GET', P + 'config'], ['GET', P + 'admin'], ['GET', P + 'draw'], ['HGETALL', P + 'pool']);
    if (!adminRaw) fail(409, 'The organizer hasn’t finished setup yet.');
        if (drawRaw) fail(409, 'The draw already happened. Ask the organizer to undo it so you can join.');
    const cfg = cfgOf(cfgRaw);
    const who = findName(cfg, s);
        if (!who) fail(400, 'That name isn’t on the list.');
    // With code names off, each person's entry is simply labeled with their real name.
    let cn;
    if (cfg.codenames === false) cn = who.name;
    else {
      if (!isStr(b.codename, 200)) fail(400, 'Make up a code name.');
      cn = b.codename.trim().replace(/\s+/g, ' ');
      if (cn.length < 2 || cn.length > 40) fail(400, 'Code names need 2 to 40 characters.');
      if (!CODE_OK.test(cn)) fail(400, 'Use only letters, numbers and spaces in your code name.');
      if (norm(cn).length < 2) fail(400, 'Code names need at least 2 letters or numbers.');
      if ((cfg.names || []).some(n => norm(n) === norm(cn) || String(n).split(/\s+/).some(w => norm(w) === norm(cn)))) fail(400, 'That’s one of the real names on the list. Pick a code name nobody can trace to a person.');
    }
    const key = norm(cn);
        const pool = hashToObj(poolRaw);
    if (Object.values(pool).some(e => norm(e.codename) === key)) fail(409, 'That code name is taken. Pick another.');
        if (pool[entryId]) fail(409, 'Try again.');
    // Reserve the code name atomically, so two people tapping Join at the same moment can't both get it.
    const [gotCode] = await redis(['HSETNX', P + 'codes', key, entryId]);
            if (!gotCode) fail(409, 'That code name is taken. Pick another.');
    const [ok] = await redis(['HSETNX', P + 'claims', s, JSON.stringify({ lock, tokenHash: sha(token), ver: 0, ...(isObj(escrow) ? { escrow } : {}), ...(typeof hasWish === 'boolean' ? { wish: hasWish } : {}) })]);
    if (!ok) { await redis(['HDEL', P + 'codes', key]); fail(409, 'Someone already joined as ' + who.name + '. Ask the organizer if that wasn’t you.'); }
    await redis(['HSET', P + 'pool', entryId, JSON.stringify({ codename: cn, pub, sealedName, entryTokenHash: sha(entryToken) })]);
    await redis(['HDEL', P + 'starter', s]);
    await log(who.name + ' joined');
    return { ok: true };
      },
  async saveClaim({ slug: s, token, lock, escrow, ver, hasWish }) {
    if (!isStr(s, 80) || !isStr(token, 200) || !isObj(lock)) fail(400, 'Something is missing.');
    const raw = (await redis(['HGET', P + 'claims', s]))[0];
    if (!raw) fail(404, 'Not joined yet.');
    const c = JSON.parse(raw);
        if (!safeEq(c.tokenHash, sha(token))) fail(403, 'Sign in again.');
    // If the organizer reset this password since this phone signed in, don't let the old session overwrite it.
    if ((c.ver || 0) !== (ver || 0)) fail(409, 'Your password was changed. Sign out and sign in with the new one.');
            c.lock = lock;
    if (isObj(escrow)) c.escrow = escrow;
    if (typeof hasWish === 'boolean') c.wish = hasWish;
    await redis(['HSET', P + 'claims', s, JSON.stringify(c)]);
    return { ok: true };
    },
  async sendLetter({ fromEntryId, entryToken, sealed, update }) {
    if (!isStr(fromEntryId, 64) || !isStr(entryToken, 200) || !isObj(sealed)) fail(400, 'Something is missing.');
    const [entryRaw, drawRaw] = await redis(['HGET', P + 'pool', fromEntryId], ['GET', P + 'draw']);
    if (!entryRaw || !drawRaw) fail(409, 'No draw yet.');
    if (!safeEq(JSON.parse(entryRaw).entryTokenHash, sha(entryToken))) fail(403, 'Sign in again.');
    const pairs = JSON.parse(drawRaw).pairs || {};
    const santa = Object.keys(pairs).find(g => pairs[g] === fromEntryId);
        if (!santa) fail(409, 'You weren’t in the draw.');
    const [prev] = await redis(['HGET', P + 'letters', santa]);
        await redis(['HSET', P + 'letters', santa, JSON.stringify(sealed)]);
    // After the draw, tell everyone (by code name only) that someone changed their wish list, so their Santa knows to look.
    if (update === true && prev) {
      const text = JSON.parse(entryRaw).codename + ' updated their wish list';
      const [last] = await redis(['LRANGE', P + 'log', 0, 0]);
      if (!last || JSON.parse(last[0] || '{}').text !== text) await log(text);
    }
    return { ok: true };
  },

  // ---- organizer-only (need the ADMIN_KEY header) ----
  async checkAdmin() { return { ok: true }; },

  async setupAdmin({ pub, lock }) {
    if (!isStr(pub, 4000) || !isObj(lock)) fail(400, 'Something is missing.');
    const [ok] = await redis(['SETNX', P + 'admin', JSON.stringify({ pub, lock })]);
        if (!ok) fail(409, 'The passphrase is already set.');
    await orgLog('Organizer finished setup');
    return { ok: true };
  },

  async saveConfig({ config }) {
    if (!isObj(config) || !Array.isArray(config.names)) fail(400, 'Bad name list.');
        const names = [...new Set(config.names.map(n => String(n).trim().slice(0, 40)).filter(Boolean))].slice(0, 100);
    const [drawRaw, joined, cfgRaw] = await redis(['GET', P + 'draw'], ['HKEYS', P + 'claims'], ['GET', P + 'config']);
    if (drawRaw) fail(409, 'Undo the draw before editing names.');
    const kept = new Set(names.map(slug));
    const cfg = cfgOf(cfgRaw), oldNames = cfg.names || [];
    const dropped = (joined || []).filter(x => !kept.has(x)).map(x => (oldNames.find(n => slug(n) === x) || x));
    if (dropped.length) fail(409, dropped.join(', ') + ' already joined. Reset their sign-up first, then remove them.');
    if (new Set(names.map(slug)).size !== names.length) fail(400, 'Two names on the list are too similar. Make each one different.');
    // Emails are optional and organizer-only. They're kept apart from the names, which everyone can see.
    const emailCmds = [['DEL', P + 'emails']];
    if (isObj(config.emails)) {
      for (const n of names) {
        const e = String(config.emails[n] || '').trim().slice(0, 200);
        if (!e) continue;
        if (!EMAIL_OK.test(e)) fail(400, 'The email for ' + n + ' doesn’t look right.');
        emailCmds.push(['HSET', P + 'emails', slug(n), e]);
      }
    }
    await redis(['SET', P + 'config', JSON.stringify({ ...cfg, names })], ...emailCmds);
    return { ok: true };
  },

  async saveSettings({ title, words, codenames }) {
    const [cfgRaw, poolLen] = await redis(['GET', P + 'config'], ['HLEN', P + 'pool']);
    const cfg = cfgOf(cfgRaw);
    const t = String(title || '').trim().replace(/\s+/g, ' ').slice(0, 60) || DEFAULT_TITLE;
    if (words !== 'filipino' && words !== 'english') fail(400, 'Choose the wording.');
    if (typeof codenames !== 'boolean') fail(400, 'Choose whether to use code names.');
    if (codenames !== cfg.codenames && poolLen) fail(409, 'People have already joined. Turn code names on or off before anyone joins, or start a new round first.');
    await redis(['SET', P + 'config', JSON.stringify({ ...cfg, title: t, words, codenames })]);
    await orgLog('Organizer updated the party settings');
    return { ok: true };
  },

  async saveStarters({ starters }) {
    if (!isObj(starters)) fail(400, 'Something is missing.');
    const [cfgRaw, joined] = await redis(['GET', P + 'config'], ['HKEYS', P + 'claims']);
    const cfg = cfgOf(cfgRaw), done = new Set(joined || []), cmds = [['DEL', P + 'starter']];
    for (const [name, text] of Object.entries(starters)) {
      const who = (cfg.names || []).find(n => slug(n) === slug(name));
      if (!who) fail(400, name + ' isn’t on the Names list.');
      const t = String(text || '').trim().slice(0, 4000);
      if (t && !done.has(slug(who))) cmds.push(['HSET', P + 'starter', slug(who), t]);
    }
    await redis(...cmds);
    await orgLog('Organizer saved starter wish lists');
    return { ok: true, saved: cmds.length - 1 };
  },

  async emailDraw() {
    if (!(await redis(['GET', P + 'draw']))[0]) fail(409, 'Run the draw first.');
    if (!sendMail) fail(409, 'Email isn’t set up for this site.');
    return emailDraw();
  },

  async draw() {
    const [drawRaw, poolRaw] = await redis(['GET', P + 'draw'], ['HGETALL', P + 'pool']);
    if (drawRaw) fail(409, 'The draw already happened.');
    const ids = shuffle(Object.keys(hashToObj(poolRaw)));
    if (ids.length < 3) fail(409, 'At least 3 people need to join before the draw.');
    const pairs = {};
        ids.forEach((id, i) => { pairs[id] = ids[(i + 1) % ids.length]; });
    const [set] = await redis(['SET', P + 'draw', JSON.stringify({ pairs, at: Date.now() }), 'NX']);
    if (!set) fail(409, 'The draw already happened.');
    await log('The draw happened. Open the app to see your pick.');
    // Send the emails after answering, so the organizer's screen isn't held up.
    if (sendMail) waitUntil(emailDraw().catch(() => {}));
    return { ok: true, emailing: !!sendMail };
  },

    async undraw() {
    await redis(['DEL', P + 'draw'], ['DEL', P + 'letters'], ['DEL', P + 'names']);
    await orgLog('Organizer undid the draw');
    return { ok: true };
  },

  async reset({ slug: s, entryId }) {
    if (!isStr(s, 80)) fail(400, 'Missing name.');
    if ((await redis(['GET', P + 'draw']))[0]) fail(409, 'Undo the draw before resetting someone.');
    const who = findName(await getConfig(), s);
        const cmds = [['HDEL', P + 'claims', s]];
    if (isStr(entryId, 64)) {
      const raw = (await redis(['HGET', P + 'pool', entryId]))[0];
      if (raw) cmds.push(['HDEL', P + 'codes', norm(JSON.parse(raw).codename)]);
      cmds.push(['HDEL', P + 'pool', entryId]);
    }
        await redis(...cmds);
    await orgLog('Organizer reset ' + (who ? who.name : s) + '’s sign-up');
    return { ok: true };
      },
  // Password recovery: the organizer's browser unlocks the backup copy with the passphrase and re-locks it with a new password.
  async getEscrow({ slug: s }) {
    if (!isStr(s, 80)) fail(400, 'Missing name.');
    const raw = (await redis(['HGET', P + 'claims', s]))[0];
    if (!raw) fail(404, 'They haven’t joined.');
    const c = JSON.parse(raw);
    if (!c.escrow) fail(409, 'No backup for them yet. Ask them to sign in once, then try again.');
    return { escrow: c.escrow };
  },
  async setLock({ slug: s, lock, escrow }) {
    if (!isStr(s, 80) || !isObj(lock)) fail(400, 'Something is missing.');
    const raw = (await redis(['HGET', P + 'claims', s]))[0];
    if (!raw) fail(404, 'They haven’t joined.');
    const c = JSON.parse(raw);
    c.lock = lock; c.ver = (c.ver || 0) + 1;
    if (isObj(escrow)) c.escrow = escrow;
    await redis(['HSET', P + 'claims', s, JSON.stringify(c)]);
        const who = findName(await getConfig(), s);
    await orgLog('Organizer reset ' + (who ? who.name : s) + '’s password');
    return { ok: true };
    },
    async newSeason() {
    await redis(['DEL', P + 'draw', P + 'claims', P + 'pool', P + 'letters', P + 'log', P + 'codes', P + 'orglog', P + 'names', P + 'img', P + 'starter']);
    await log('A new ' + (await getConfig()).title + ' started');
    return { ok: true };
  }
};
const ADMIN_ONLY = new Set(['adminState', 'checkAdmin', 'setupAdmin', 'saveConfig', 'draw', 'undraw', 'reset', 'newSeason', 'getEscrow', 'setLock', 'lookup', 'unmaskAll', 'deliveryKeys', 'allEscrows', 'deliverAll', 'revealNames', 'hideNames', 'setWishes', 'saveSettings', 'emailDraw', 'saveStarters']);
return { actions, ADMIN_ONLY, safeEq, fail };
}

// Runs one request. Returns { status, data } so each host can send it its own way.
export async function handle(store, body, adminHeader, adminKey, hostName) {
  try {
    const fn = store.actions[body.action];
    if (!fn) store.fail(400, 'Unknown action.');
    if (store.ADMIN_ONLY.has(body.action)) {
      if (!adminKey) store.fail(500, 'Set ADMIN_KEY in the ' + hostName + ' settings.');
      if (!store.safeEq(adminHeader || '', adminKey)) store.fail(403, 'Wrong organizer key.');
    }
    return { status: 200, data: await fn(body) };
  } catch (e) {
    return { status: e.status || 500, data: { error: e.message || 'Something went wrong.' } };
  }
}
