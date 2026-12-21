// GENERATED from ourhome/worker/src (push.js + index.js). Edit there, not here.
// HomeKitty push: POST /api/homekitty/notify, secret FIREBASE_SA in Pages settings.
// Pure parts of the push Worker: kept separate so they run in plain Node tests.

/** Notification text for each event type. The Worker writes the words, never the
 * sender, so nobody can push made-up text to the family. */
const TEMPLATES = {
  expenseAdded: (e, by) => ({ title: 'New home expense', body: `${by} added ${e.name || 'an expense'}${money(e.amount)}` }),
  flagged: (e, by) => ({ title: "Someone says this isn't right", body: `${by} flagged ${e.name || 'an expense'}. Have a look.` }),
  upiChanged: (_e, by) => ({ title: 'UPI ID changed', body: `${by} changed their UPI ID. Check it before you pay.` }),
  requestNew: (e, by) => ({ title: 'New request', body: `${by} asks for${money(e.amount)}${e.name ? ` for ${e.name}` : ''}` }),
  requestAnswered: (e, by) => ({ title: 'Request answered', body: `${by} answered your request${e.name ? ` for ${e.name}` : ''}` }),
  paid: (e, by) => ({ title: 'Money sent to you', body: `${by} says they paid you${money(e.amount)}. Confirm when you see it.` }),
  received: (e, by) => ({ title: 'Payment confirmed', body: `${by} confirmed your payment${money(e.amount)}` }),
  loanAsked: (e, by) => ({ title: 'Borrow & Lend', body: `${by} sent you a loan request${money(e.amount)}` }),
  loanAnswered: (_e, by) => ({ title: 'Borrow & Lend', body: `${by} answered your loan request` }),
  loanMoney: (e, by) => ({ title: 'Borrow & Lend', body: `${by} says they sent you${money(e.amount)}. Confirm when you see it.` }),
  billAssigned: (e, by) => ({ title: 'A bill for you to pay', body: `${by} set up ${e.name || 'a bill'}${money(e.amount)} for you to pay. Accept or decline it.` }),
  billAccepted: (e, by) => ({ title: 'Bill accepted', body: `${by} accepted ${e.name || 'your bill'}` }),
  billDeclined: (e, by) => ({ title: 'Bill declined', body: `${by} declined ${e.name || 'your bill'}. See why.` }),
  billStopAsk: (e, by) => ({ title: 'Asked to stop a bill', body: `${by} asks you to stop ${e.name || 'a bill'}. See why.` }),
  needAdded: (e, by) => ({ title: 'Home needs', body: `${by} added ${e.name || 'something'} to the list` }),
  needUrgent: (e, by) => ({ title: 'Needed today', body: `${by} needs ${e.name || 'something'} today` }),
  needBought: (e, by) => ({ title: 'Bought', body: `${by} bought ${e.name || 'it'}` }),
  mealAdded: (e, by) => ({ title: 'What to cook', body: `${by} added ${e.name || 'a dish'}${mealWhen(e.meal)}` }),
  settleReminder: () => ({ title: 'Settle-up soon', body: 'The monthly settle-up is coming. Check what you pay or get.' }),
};

/** "2026-12-22_dinner" -> " for dinner tomorrow" (India time). */
function mealWhen(meal, now = Date.now()) {
  const m = /^(\d{4}-\d{2}-\d{2})_(lunch|dinner)$/.exec(meal || '');
  if (!m) return '';
  const day = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
  const when = m[1] === day(now) ? ' today' : m[1] === day(now + 864e5) ? ' tomorrow' : '';
  return ` for ${m[2]}${when}`;
}

function money(paise) {
  if (typeof paise !== 'number' || !Number.isFinite(paise)) return '';
  const r = paise / 100;
  const s = r.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 });
  return ` ₹${s}`;
}

/** Who gets this push: listed people who are active members, not the sender,
 * who have this type switched on (on unless they turned it off), with a token. */
function recipients(event, members) {
  const byId = new Map(members.map((m) => [m.id, m]));
  const out = [];
  for (const id of new Set(event.to || [])) {
    const m = byId.get(id);
    if (!m || m.active === false || id === event.by) continue;
    if (m.notify && m.notify[event.type] === false) continue;
    for (const t of m.fcmTokens || []) out.push({ id, token: t });
  }
  return out;
}

/** Checks the event before anything is sent. Returns an error text or null. */
function checkEvent(event, uid, members) {
  if (!event) return 'No such event';
  if (event.by !== uid) return 'Not your event';
  if (event.pushedAt) return 'Already sent';
  if (!TEMPLATES[event.type]) return 'Unknown type';
  const me = members.find((m) => m.id === uid);
  if (!me || me.active === false) return 'Not in this home';
  if (!Array.isArray(event.to) || event.to.length === 0) return 'Nobody to tell';
  if (event.to.length > 20) return 'Too many people';
  return null;
}

/** Firestore REST value -> plain JS. */
function fromFs(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs);
  if ('mapValue' in v) return docFields(v.mapValue.fields);
  return null;
}

function docFields(fields = {}) {
  const o = {};
  for (const [k, v] of Object.entries(fields)) o[k] = fromFs(v);
  return o;
}

// HomeKitty push Worker (Cloudflare free plan).
// POST /notify  {hid, eventId}  with  Authorization: Bearer <Firebase ID token>.
// The app writes households/{hid}/events/{eventId} first (by, type, to[], fields),
// then calls this. The Worker checks the caller, writes the words itself and
// sends FCM to the listed members who want that type.

const PROJECT = 'homekitty-family';
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;

export async function onRequestPost({ request: req, env }) {
  {
    try {
      const uid = await verifyIdToken((req.headers.get('authorization') || '').replace(/^Bearer /, ''));
      const { hid, eventId } = await req.json();
      if (!/^[\w-]{1,64}$/.test(hid || '') || !/^[\w-]{1,64}$/.test(eventId || '')) return json({ error: 'Bad request' }, 400);
      const token = await accessToken(env);
      const ev = await getDoc(token, `households/${hid}/events/${eventId}`);
      const members = (await listDocs(token, `households/${hid}/members`)).map((d) => ({ id: d.id, ...d.data }));
      const why = checkEvent(ev, uid, members);
      if (why) return json({ error: why }, 403);
      // Mark first, so a retry can never push twice.
      await patchDoc(token, `households/${hid}/events/${eventId}`, { pushedAt: { timestampValue: new Date().toISOString() } });
      const by = members.find((m) => m.id === uid)?.name || 'Someone';
      const msg = TEMPLATES[ev.type](ev, by);
      let sent = 0;
      for (const r of recipients(ev, members)) {
        const res = await fetch(`https://fcm.googleapis.com/v1/projects/${PROJECT}/messages:send`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            message: {
              token: r.token,
              notification: msg,
              data: { hid, type: ev.type, eventId, ref: String(ev.expenseId || ev.meal || '') },
              apns: { payload: { aps: { sound: 'default' } } },
              android: { priority: 'high' },
            },
          }),
        });
        if (res.ok) sent++;
      }
      return json({ sent });
    } catch (e) {
      return json({ error: String(e.message || e) }, e.status || 500);
    }
  }
}

function json(o, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
}

function fail(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

// ---- Firebase ID token check (RS256, Google's public keys) ----
let jwks;
async function verifyIdToken(jwt) {
  const [h, p, s] = jwt.split('.');
  if (!s) throw fail('Sign in again', 401);
  const head = JSON.parse(b64urlText(h));
  const body = JSON.parse(b64urlText(p));
  const now = Date.now() / 1000;
  if (head.alg !== 'RS256' || body.aud !== PROJECT || body.iss !== `https://securetoken.google.com/${PROJECT}` ||
      !(body.exp > now) || !(body.iat <= now + 60) || !body.sub) throw fail('Sign in again', 401);
  if (!jwks || jwks.until < now) {
    const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
    jwks = { keys: (await r.json()).keys, until: now + 3600 };
  }
  const jwk = jwks.keys.find((k) => k.kid === head.kid);
  if (!jwk) throw fail('Sign in again', 401);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw fail('Sign in again', 401);
  return body.sub;
}

// ---- Google access token from the service account (secret FIREBASE_SA) ----
let cached;
async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.until > now + 60) return cached.token;
  const sa = JSON.parse(env.FIREBASE_SA);
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })}`;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', b64Bytes(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${unsigned}.${b64url(sig)}`,
  });
  const t = await r.json();
  if (!t.access_token) throw fail('Worker key problem', 500);
  cached = { token: t.access_token, until: now + (t.expires_in || 3600) };
  return cached.token;
}

// ---- Firestore REST ----
async function getDoc(token, path) {
  const r = await fetch(`${FS}/${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (r.status === 404) return null;
  if (!r.ok) throw fail('Could not read the home', 502);
  return docFields((await r.json()).fields);
}

async function listDocs(token, path) {
  const out = [];
  let page = '';
  do {
    const r = await fetch(`${FS}/${path}?pageSize=100${page ? `&pageToken=${page}` : ''}`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) throw fail('Could not read the home', 502);
    const j = await r.json();
    for (const d of j.documents || []) out.push({ id: d.name.split('/').pop(), data: docFields(d.fields) });
    page = j.nextPageToken || '';
  } while (page);
  return out;
}

async function patchDoc(token, path, fields) {
  const mask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${k}`).join('&');
  const r = await fetch(`${FS}/${path}?${mask}&currentDocument.exists=true`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  if (!r.ok) throw fail('Could not mark the event', 502);
}

// ---- base64 helpers ----
function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64Bytes(b64) {
  const s = atob(b64);
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
function b64urlBytes(s) {
  return b64Bytes(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
}
function b64urlText(s) {
  return new TextDecoder().decode(b64urlBytes(s));
}
