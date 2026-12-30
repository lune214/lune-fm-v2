import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();
app.use(express.json({ limit: '4mb' }));

/* ---------- helpers ---------- */
const norm = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const trackKey = (t) => `${norm(t.artist)}|${norm(t.title)}`;
const coreTitle = (title) =>
  norm(
    String(title || '')
      .replace(/[([]\s*(?:feat\.?|ft\.?|featuring|with)\b[^)\]]*[)\]]/gi, '')
      .replace(
        /[([]\s*(?:explicit|dirty|clean|censored|edited|uncensored|radio edit|album version|single version|official (?:audio|music video|video)|lyric video|visuali[sz]er|bonus track|deluxe(?: edition)?)\s*[)\]]/gi,
        ''
      )
      .replace(/\s*[-–—]\s*(?:explicit|dirty|clean|censored|edited|radio edit|single version|album version)\s*$/i, '')
      .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, '')
  );
const coreTrackKey = (t) => {
  const ma =
    norm(String(t?.artist || '').split(/\s*(?:,|&|\bx\b|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b)\s*/i)[0]) ||
    norm(t?.artist || '');
  return `${ma}|${coreTitle(t?.title || '') || norm(t?.title || '')}`;
};
const trackHash = (k) => crypto.createHash('sha1').update(String(k)).digest('hex').slice(0, 20);
const cleanHost = (s) =>
  String(s || '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/,\s*([,.!?])/g, '$1')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

const firstSentence = (s) => (String(s || '').match(/^[^.!?]+[.!?]?/) || [''])[0].trim();
const words = (s) => String(s || '').split(/\s+/).filter(Boolean).length;
const listJoin = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] || '');
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (a) => {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
};

const pacificDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const localDay = () => new Date().toISOString().slice(0, 10);

const maskKey = (k) => {
  const s = String(k || '').trim();
  if (!s) return '';
  if (s.length <= 10) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
};

/* Map any legacy model IDs from imported v1 backups to Gemini models */
function normalizeGeminiModel(m, role = 'director') {
  const raw = String(m || '').trim();
  if (!raw || /^claude-/i.test(raw)) {
    if (/haiku/i.test(raw)) return 'gemini-3.5-flash-lite';
    if (/opus/i.test(raw)) return 'gemini-4-hydrogen';
    return role === 'host' ? 'gemini-3.5-flash-lite' : 'gemini-3.8-flash';
  }
  return raw;
}

function modelCandidates(requested, role = 'director') {
  const primary = normalizeGeminiModel(requested, role);
  const fallbacks =
    role === 'host'
      ? ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.8-flash']
      : ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'];
  return [...new Set([primary, ...fallbacks])];
}

const MODEL_PRICES = {
  'gemini-3.8-flash': [0.5, 3.0],
  'gemini-3.6-flash': [0.4, 2.5],
  'gemini-3.5-flash': [0.3, 2.5],
  'gemini-3.5-flash-lite': [0.1, 0.4],
  'gemini-3.1-flash-lite': [0.1, 0.4],
  'gemini-2.5-flash-lite': [0.1, 0.4],
  'gemini-4-hydrogen': [1.25, 5.0],
  'gemini-4-neon': [2.0, 10.0],
};

/* ---------- JSON extraction ---------- */
function scanJSON(t, start) {
  const closers = [];
  let inStr = false;
  let escp = false;
  let safeEnd = -1;
  let safeStack = null;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) {
      if (escp) escp = false;
      else if (c === '\\') escp = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') closers.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') {
      closers.pop();
      if (!closers.length) return { whole: t.slice(start, i + 1) };
      safeEnd = i + 1;
      safeStack = closers.slice();
    }
  }
  if (safeEnd < 0) return {};
  return { patched: t.slice(start, safeEnd) + safeStack.reverse().join('') };
}

function tryParse(s) {
  try {
    return JSON.parse(s);
  } catch {}
  try {
    return JSON.parse(s.replace(/,(\s*[}\]])/g, '$1'));
  } catch {}
  return undefined;
}

function extractJSON(text) {
  const t = String(text || '');
  const fence = t.match(/```(?:json)?\s*(\{[\s\S]*?)```/i);
  const tries = fence ? [fence[1], t] : [t];
  let patched;
  for (const src of tries) {
    for (let a = src.indexOf('{'), n = 0; a >= 0 && n < 5; n++) {
      const s = scanJSON(src, a);
      if (s.whole) {
        const d = tryParse(s.whole);
        if (d && typeof d === 'object') return d;
        a = src.indexOf('{', a + s.whole.length);
      } else {
        if (s.patched && patched === undefined) patched = tryParse(s.patched);
        break;
      }
    }
  }
  if (patched && typeof patched === 'object') return patched;
  throw new Error(t.trim() ? 'AI reply came back in an unexpected format.' : 'AI reply came back empty.');
}

/* ---------- Auth & Private Station Gate ---------- */
async function requireAuth(req, res, next) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ error: 'Sign in with Google to use your station.' });
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const uid = decoded.uid;
    const email = String(decoded.email || '').toLowerCase();

    // Enforce personal station lock: first signed-in owner claims the station gate;
    // owner can invite additional emails via allowedEmails in their station settings.
    const gateRef = adminDb.collection('broadcastCache').doc('global_station_gate');
    const gateSnap = await gateRef.get();
    if (!gateSnap.exists) {
      await gateRef.set({
        ownerId: uid,
        kind: 'gate',
        payload: { primaryUid: uid, primaryEmail: email },
        updatedAt: Date.now(),
      });
    } else {
      const gate = gateSnap.data()?.payload || {};
      if (gate.primaryUid && gate.primaryUid !== uid) {
        const ownerStationSnap = await adminDb.collection('stations').doc(gate.primaryUid).get();
        const allowed = (ownerStationSnap.data()?.allowedEmails || []).map((e) =>
          String(e || '').trim().toLowerCase()
        );
        if (!email || !allowed.includes(email)) {
          return res.status(403).json({
            error: 'This personal Lune FM station is locked to its owner. Ask the owner to add your email to the station allowlist.',
          });
        }
      }
    }

    req.user = { uid, email, name: decoded.name || '' };
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Your sign-in session expired. Sign in again.' });
  }
}

async function getUserSecrets(uid) {
  const snap = await adminDb.collection('userSecrets').doc(uid).get();
  return snap.exists ? snap.data() : {};
}

async function recordSpend(uid, cost, kind = 'ai') {
  if (!cost || cost <= 0) return;
  const day = localDay();
  const ref = adminDb.collection('broadcastCache').doc(`${uid}_spend_${day}`);
  try {
    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const prev = snap.exists ? snap.data()?.payload || {} : { total: 0, voice: 0 };
      const total = Number(prev.total || 0) + cost;
      const voice = Number(prev.voice || 0) + (kind === 'voice' ? cost : 0);
      tx.set(ref, {
        ownerId: uid,
        kind: 'spend',
        date: day,
        payload: { total, voice },
        updatedAt: Date.now(),
      });
    });
  } catch {}
}

/* ---------- Gemini Text + Google Search Grounding ---------- */
function geminiReadableError(status, data) {
  const msg = data?.error?.message || '';
  if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(msg)) {
    return { msg: 'Google rejected your Gemini API key. Copy a fresh key from aistudio.google.com and save it in Settings.', fatal: true };
  }
  if (status === 401 || status === 403) {
    return { msg: `Gemini key permission error${msg ? `: ${msg}` : '.'}`, fatal: true };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return { msg: 'Gemini hit its rate limit right now. Give it a moment and try again.', fatal: false };
  }
  return { msg: `Gemini returned an error${msg ? `: ${msg}` : '.'}`, fatal: false };
}

async function callGeminiText({
  uid,
  apiKey,
  model,
  role = 'director',
  system,
  user,
  useSearch = false,
  jsonMode = true,
  maxOutputTokens = 2500,
  temperature = 0.85,
}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    const err = new Error('Add your Gemini API key in Settings first.');
    err.fatal = true;
    throw err;
  }

  const candidates = modelCandidates(model, role);
  let lastErr = null;

  for (const candidateModel of candidates) {
    const generationConfig = {
      maxOutputTokens,
      temperature,
    };
    if (jsonMode && !useSearch) {
      generationConfig.responseMimeType = 'application/json';
    }

    const body = {
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig,
    };
    if (system) {
      body.systemInstruction = { parts: [{ text: system }] };
    }
    if (useSearch) {
      body.tools = [{ google_search: {} }];
    }

    let res;
    try {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': key,
          },
          body: JSON.stringify(body),
        }
      );
    } catch (netErr) {
      throw new Error("Couldn't reach Gemini API. Check network connectivity.");
    }

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data?.error?.message || '';
      if (res.status === 404 || /not found|not supported|deprecated/i.test(msg)) {
        lastErr = new Error(`Model ${candidateModel} unavailable: ${msg}`);
        continue;
      }
      const ge = geminiReadableError(res.status, data);
      const err = new Error(ge.msg);
      err.fatal = ge.fatal;
      throw err;
    }

    const cand = data?.candidates?.[0] || {};
    const parts = cand?.content?.parts || [];
    const text = parts
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => p.text)
      .join('');

    const urls = [];
    const chunks = cand?.groundingMetadata?.groundingChunks || [];
    for (const ch of chunks) {
      if (ch?.web?.uri) urls.push({ url: ch.web.uri, title: ch.web.title || '' });
    }

    const u = data?.usageMetadata || {};
    const inTok = Number(u.promptTokenCount || 0);
    const outTok = Number(u.candidatesTokenCount || 0);
    const [pi, po] = MODEL_PRICES[candidateModel] || [0.3, 2.5];
    const searchCount = (cand?.groundingMetadata?.webSearchQueries || []).length;
    const cost = (inTok * pi) / 1e6 + (outTok * po) / 1e6 + (searchCount > 0 ? 0.005 : 0);
    if (uid) recordSpend(uid, cost, 'ai');

    return { text, urls, cost, modelUsed: candidateModel, finishReason: cand.finishReason || '' };
  }

  throw lastErr || new Error('No compatible Gemini model was available for this API key.');
}

/* ---------- Free Music Metadata Verification (iTunes + Deezer) ---------- */
const metaMemCache = new Map();

async function verifyTrackMetadata(artist, title) {
  const k = `${norm(artist)}|${norm(title)}`;
  if (metaMemCache.has(k)) return metaMemCache.get(k);

  const cleanTitle = String(title || '').replace(/\s*[\(\[](feat|ft|with)[^\)\]]*[\)\]]/i, '').trim();
  const q = `${artist} ${cleanTitle}`.trim();
  const aNorm = norm(artist);
  const tNorm = norm(cleanTitle);

  let result = null;

  // 1. Try iTunes Search API (fast, free, 600x600 artwork, release year, explicitness, exact duration)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    const res = await fetch(
      `https://itunes.apple.com/search?${new URLSearchParams({
        term: q,
        entity: 'song',
        limit: '6',
      })}`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      const items = Array.isArray(data?.results) ? data.results : [];
      const scored = items
        .map((it) => {
          const ia = norm(it.artistName);
          const itTitle = norm(it.trackName);
          let sc = 0;
          if (ia === aNorm || ia.includes(aNorm) || aNorm.includes(ia)) sc += 5;
          if (itTitle === tNorm || itTitle.includes(tNorm) || tNorm.includes(itTitle)) sc += 5;
          if (it.trackExplicitness === 'explicit') sc += 1;
          return { it, sc };
        })
        .filter((x) => x.sc >= 8)
        .sort((a, b) => b.sc - a.sc);

      if (scored.length) {
        const best = scored[0].it;
        const art = String(best.artworkUrl100 || '').replace(/100x100bb/i, '600x600bb');
        result = {
          verified: true,
          source: 'itunes',
          canonicalArtist: best.artistName || artist,
          canonicalTitle: best.trackName || title,
          album: best.collectionName || '',
          year: best.releaseDate ? String(best.releaseDate).slice(0, 4) : '',
          albumArt: art || '',
          durationSec: best.trackTimeMillis ? Math.round(best.trackTimeMillis / 1000) : 0,
          explicit: best.trackExplicitness === 'explicit',
        };
      }
    }
  } catch {}

  // 2. Fallback to Deezer Public Search API if iTunes didn't find a match
  if (!result) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3200);
      const res = await fetch(
        `https://api.deezer.com/search?${new URLSearchParams({ q, limit: '6' })}`,
        { signal: controller.signal }
      );
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const items = Array.isArray(data?.data) ? data.data : [];
        const scored = items
          .map((it) => {
            const da = norm(it.artist?.name);
            const dt = norm(it.title);
            let sc = 0;
            if (da === aNorm || da.includes(aNorm) || aNorm.includes(da)) sc += 5;
            if (dt === tNorm || dt.includes(tNorm) || tNorm.includes(dt)) sc += 5;
            if (it.explicit_lyrics) sc += 1;
            return { it, sc };
          })
          .filter((x) => x.sc >= 8)
          .sort((a, b) => b.sc - a.sc);

        if (scored.length) {
          const best = scored[0].it;
          result = {
            verified: true,
            source: 'deezer',
            canonicalArtist: best.artist?.name || artist,
            canonicalTitle: best.title || title,
            album: best.album?.title || '',
            year: '',
            albumArt: best.album?.cover_xl || best.album?.cover_big || '',
            durationSec: Number(best.duration) || 0,
            explicit: !!best.explicit_lyrics,
          };
        }
      }
    } catch {}
  }

  const finalMeta = result || {
    verified: false,
    source: 'none',
    canonicalArtist: artist,
    canonicalTitle: title,
    album: '',
    year: '',
    albumArt: '',
    durationSec: 0,
    explicit: false,
  };

  metaMemCache.set(k, finalMeta);
  if (metaMemCache.size > 600) {
    const firstKey = metaMemCache.keys().next().value;
    metaMemCache.delete(firstKey);
  }
  return finalMeta;
}

/* ---------- YouTube Quota, Scoring & Resolution ---------- */
const YT_DAILY = 10000;
const BAD_WORDS = [
  'live', 'cover', 'reaction', 'karaoke', 'instrumental', '1 hour', 'loop', 'remix',
  'acoustic', 'tutorial', 'lesson', 'mashup', 'type beat', 'review', 'piano',
  'interview', 'highlights', 'trailer', 'podcast', 'behind the scenes',
];
const ALTERED = [
  /\bslow(ed)?\b/, /\breverb(ed)?\b/, /\bsp(e|ee)d\s*up\b/, /\bnightcore\b/,
  /\bdaycore\b/, /\b8d\b/, /\bbass\s*boost(ed)?\b/, /\bchopped\b/, /\bscrewed\b/,
  /\bpitched\b/, /\bunderwater\b/,
];
const LIVE_RES = [
  /[([][^)\]]*\blive\b[^)\]]*[)\]]/,
  /\blive (at|from|in|on|session|sessions|performance|version|recording|acoustic|set|audio|video|album|tour|20\d{2}|19\d{2})\b/,
  /\s[-–|:]\s*live\b/,
  /\b(official live|recorded live|performed live|full concert|world tour|tour film|tiny desk|npr music|audiotree|a colors show|colors show|sofar sounds|live lounge|bbc radio 1|kexp|triple j|like a version|mtv unplugged|unplugged|vevo (dscvr|lift|ctrl)|in concert|concert|on stage|performance video|live performance|late show|tonight show|jimmy fallon|stephen colbert|seth meyers|kimmel|saturday night live|\bsnl\b|coachella|glastonbury|lollapalooza|rolling loud|boiler room|mahogany session|acoustic session|acoustic version|studio session|rooftop)\b/,
];
const LIVE_CHANNEL_RE =
  /\b(kexp|npr music|colorsxstudios|a colors show|audiotree|sofar sounds|boiler room|triple j|bbc radio 1|mahogany|vevo (dscvr|lift|ctrl)|mtv unplugged|tiny desk)\b/i;
const LIVE_DESC_RE =
  /\b(recorded live|performed live|live at|live from|live in|live on stage|official live|tiny desk concert)\b/i;
const BEAT_RES = [
  /\btype\s*beat\b/, /\bbeats?\b/, /[([]\s*free\s*[)\]]/, /\bfree for profit\b/,
  /\bfor profit\b/, /\bboom ?bap instrumental\b/, /\bprod\.? by .* x /,
];
const BEAT_CHANNEL = /beats?\b|instrumentals?\b|\bprod\b|producer|type ?beat/i;
const INST_RES = [
  /\binstrumentals?\b/, /[([]\s*inst\.?\s*[)\]]/, /\binst\.?\s+version\b/, /\bkaraoke\b/,
  /\boff vocal\b/, /\bno vocals?\b/, /\bwithout vocals?\b/, /\bw\/o vocals?\b/,
  /\bbacking track\b/, /\bbeat only\b/, /\bminus one\b/, /\bplay ?along\b/,
  /\bdrumless\b/, /\bguitarless\b/, /\bpiano (cover|version)\b/, /\bguitar (cover|version)\b/,
  /\bviolin cover\b/, /\borchestral version\b/, /\bmusic box\b/, /\blullaby\b/,
  /\b8-?bit\b/, /\blo-?fi (cover|version|beat|remix)\b/, /\breproduction\b/,
  /\bacapella\b|\ba cappella\b/,
];
const CLEAN_RE =
  /[([]\s*(clean|edited|censored)(\s+(version|audio|edit))?\s*[)\]]|\b(clean|edited|censored) version\b|\bclean (audio|edit)\b|\bradio (edit|version)\b|\btv (version|track)\b|\bkidz bop\b|\bcensored\b/i;
const EXPLICIT_RE =
  /[([]\s*(explicit|dirty|uncensored)(\s+(version|audio))?\s*[)\]]|\b(explicit|dirty|uncensored) (version|audio)\b|\buncensored\b|\bexplicit\b/i;
const BAD_CATEGORY = { 17: 'sports', 25: 'news', 26: 'how-to', 27: 'education', 28: 'tech' };

const mainArtist = (artist) =>
  norm(String(artist || '').split(/\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?|\bwith\b)\s*/i)[0]) || norm(artist);

const artistParts = (artist) =>
  String(artist || '')
    .split(/\s*(?:,|&|\band\b|\bx\b|\bfeat\.?|\bft\.?|\bwith\b)\s*/i)
    .map(norm)
    .filter((p) => p.length >= 3);

function autoLines(desc) {
  const d = String(desc || '');
  if (!/^\s*provided to youtube by/i.test(d)) return '';
  const parts = d.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  return [parts[1] || '', parts[2] || ''].join('\n').toLowerCase();
}

function versionKind(v, artist, title) {
  const s = String(title || '').toLowerCase();
  const a = String(artist || '').toLowerCase();
  const rawTitle = String(v.title || '').toLowerCase();
  const rawChan = String(v.channel || '');
  const hay = `${rawTitle}\n${autoLines(v.desc)}`;
  const hit = (res) => res.some((re) => re.test(hay) && !re.test(s) && !re.test(a));
  if (hit(INST_RES) || hit(BEAT_RES)) return 'instrumental';
  if (BEAT_CHANNEL.test(rawChan) && !BEAT_CHANNEL.test(s) && !norm(rawChan).includes(mainArtist(artist))) {
    return 'instrumental';
  }
  if (hit(LIVE_RES)) return 'live';
  if (LIVE_CHANNEL_RE.test(rawChan) && !LIVE_CHANNEL_RE.test(s) && !LIVE_CHANNEL_RE.test(a)) {
    return 'live';
  }
  if (LIVE_DESC_RE.test(String(v.desc || '').slice(0, 600)) && !/\blive\b/.test(s)) {
    return 'live';
  }
  return '';
}

function versionHint(text, songTitle) {
  const x = String(text || '');
  const s = norm(songTitle);
  const word = (m) =>
    norm(m)
      .split(' ')
      .find((w) => /clean|edited|censored|radio|tv|kidz|explicit|dirty|uncensored/.test(w)) || '';
  const mc = x.match(CLEAN_RE);
  const me = x.match(EXPLICIT_RE);
  return {
    clean: !!mc && !s.includes(word(mc[0])),
    explicit: !!me && !s.includes(word(me[0])),
  };
}

function hasArtist(v, artist) {
  const hay = ` ${norm(`${v.title} ${v.channel} ${v.desc || ''}`)} `;
  const chan = norm(v.channel).replace(/ /g, '');
  const names = [...new Set([norm(artist), mainArtist(artist), ...artistParts(artist)])]
    .filter(Boolean)
    .map((n) => n.replace(/^the /, ''));
  return names.some(
    (n) =>
      hay.includes(` ${n} `) ||
      (n.length >= 3 && chan.startsWith(n.replace(/ /g, ''))) ||
      (n.length >= 6 && hay.replace(/ /g, '').includes(n.replace(/ /g, '')))
  );
}

const isoSecs = (d) => {
  const m = String(d || '').match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
};

function blockedVideo(it, country = 'US') {
  const cd = it.contentDetails || {};
  const st = it.status || {};
  const rr = cd.regionRestriction || {};
  if (cd.contentRating?.ytRating === 'ytAgeRestricted') return 'age';
  if (st.embeddable === false) return 'embed';
  if (st.privacyStatus && st.privacyStatus !== 'public' && st.privacyStatus !== 'unlisted') return 'private';
  if ((Array.isArray(rr.blocked) && rr.blocked.includes(country)) || (Array.isArray(rr.allowed) && !rr.allowed.includes(country))) {
    return 'region';
  }
  return '';
}

function scoreVideo(
  v,
  artist,
  title,
  preferExplicit = true,
  expectedDurationSec = 0,
  censoredSet = new Set(),
  wrongKind = ''
) {
  if (versionKind(v, artist, title)) return -999;

  const t = norm(v.title);
  const c = norm(v.channel);
  const a = norm(artist);
  const s = norm(String(title || '').replace(/\s*[\(\[](feat|ft|with)[^\)\]]*[\)\]]/i, ''));
  const aFirst = a.split(' ')[0] || a;
  let sc = 0;

  if (/ - topic$/i.test(v.channel)) sc += wrongKind === 'censored' ? 12 : 7;
  if (/vevo/i.test(v.channel)) sc += wrongKind === 'censored' ? 0 : 2;
  if (c.includes(a) || (aFirst.length > 3 && c.includes(aFirst))) sc += 3;
  if (s && t.includes(s)) sc += 4;
  else if (s) {
    const w = s.split(' ').filter((x) => x.length > 2);
    if (w.length && w.filter((x) => t.includes(x)).length / w.length >= 0.6) sc += 2;
    else sc -= 15;
  }
  if (t.includes(a)) sc += 1;
  if (/official audio/.test(t)) sc += wrongKind === 'censored' ? 6 : 4;
  else if (/official (music )?video/.test(t)) sc += wrongKind === 'censored' ? -18 : preferExplicit ? 1 : 2;
  else if (/visuali[sz]er/.test(t)) sc += 2;
  if (wrongKind === 'censored' && /\b(music video|mv)\b/.test(t)) sc -= 12;

  for (const b of BAD_WORDS) {
    if (new RegExp(`\\b${b}\\b`).test(t) && !s.includes(b)) sc -= 5;
  }
  for (const re of ALTERED) {
    if (re.test(t) && !re.test(s)) sc -= 30;
  }
  if (/\blyrics?\b/.test(t)) sc -= 1;
  if (!hasArtist(v, artist)) sc -= 30;
  if (v.category) {
    if (BAD_CATEGORY[v.category]) sc -= 30;
    else if (String(v.category) === '10') sc += 2;
  }
  if (v.secs) {
    if (v.secs < 70 || v.secs > 15 * 60) sc -= 30;
    // Match against verified studio track duration from iTunes/Deezer!
    if (expectedDurationSec > 60) {
      const diff = Math.abs(v.secs - expectedDurationSec);
      if (diff <= 8) sc += 4;
      else if (diff > Math.max(25, expectedDurationSec * 0.16)) sc -= 10;
    }
  }
  if (preferExplicit || wrongKind === 'censored') {
    const ht = versionHint(v.title, title);
    const hd = versionHint(v.desc, title);
    if (ht.clean || hd.clean) sc -= wrongKind === 'censored' ? 40 : 12;
    else if (ht.explicit || hd.explicit) sc += wrongKind === 'censored' ? 12 : 4;
    if (wrongKind === 'censored' && /\b(album version|uncensored|dirty)\b/i.test(`${v.title} ${v.desc || ''}`)) {
      sc += 6;
    }
  }
  if (censoredSet.has(v.id)) sc -= 80;
  if (v.blocked) sc -= 80;
  return sc;
}

async function getYtQuotaState(uid) {
  const day = pacificDay();
  const ref = adminDb.collection('broadcastCache').doc(`${uid}_ytquota_${day}`);
  const snap = await ref.get();
  const base = snap.exists ? snap.data()?.payload || {} : {};
  return {
    ref,
    day,
    units: Array.isArray(base.units) ? [Number(base.units[0] || 0), Number(base.units[1] || 0)] : [0, 0],
    out: Array.isArray(base.out) ? [!!base.out[0], !!base.out[1]] : [false, false],
  };
}

async function saveYtQuotaState(uid, qState) {
  await qState.ref.set({
    ownerId: uid,
    kind: 'ytquota',
    date: qState.day,
    payload: { units: qState.units, out: qState.out },
    updatedAt: Date.now(),
  });
}

function ytSummary(secrets, qState) {
  const keys = [String(secrets.ytKey || '').trim(), String(secrets.ytKey2 || '').trim()];
  let leftUnits = 0;
  let activeSlot = -1;
  for (let i = 0; i < 2; i++) {
    if (keys[i] && !qState.out[i]) {
      leftUnits += Math.max(0, YT_DAILY - qState.units[i]);
      if (activeSlot < 0) activeSlot = i;
    }
  }
  return {
    leftSongs: Math.floor(leftUnits / 100),
    leftUnits,
    exhausted: activeSlot < 0 && !!keys[0],
    usingBackup: activeSlot === 1,
    hasBackup: !!keys[1],
  };
}

function ytErrInfo(status, data) {
  const reason = data?.error?.errors?.[0]?.reason || '';
  const msg = data?.error?.message || '';
  if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
    return { msg: "Today's YouTube lookups are used up until midnight Pacific.", quota: true };
  }
  if (reason === 'keyInvalid' || /API key not valid/i.test(msg)) {
    return { msg: 'YouTube rejected your API key. Copy it again from Google Cloud Console and save it in Settings.' };
  }
  if (reason === 'accessNotConfigured' || /has not been used|is disabled/i.test(msg)) {
    return { msg: 'YouTube Data API v3 is not enabled on that Google Cloud project.' };
  }
  return { msg: `YouTube API error${msg ? `: ${msg}` : '.'}` };
}

async function ytApiFetch(uid, secrets, pathName, params, units) {
  const keys = [String(secrets.ytKey || '').trim(), String(secrets.ytKey2 || '').trim()];
  if (!keys[0]) {
    const err = new Error('Add your YouTube API key in Settings first.');
    err.fatal = true;
    throw err;
  }
  const qState = await getYtQuotaState(uid);
  for (let attempt = 0; attempt < 3; attempt++) {
    let slot = -1;
    for (let i = 0; i < 2; i++) {
      if (keys[i] && !qState.out[i]) {
        slot = i;
        break;
      }
    }
    if (slot < 0) return { out: true, qState };

    const res = await fetch(
      `https://www.googleapis.com/youtube/v3/${pathName}?${new URLSearchParams({
        ...params,
        key: keys[slot],
      })}`
    );
    qState.units[slot] += units;
    if (qState.units[slot] >= YT_DAILY) qState.out[slot] = true;
    await saveYtQuotaState(uid, qState);

    const data = await res.json().catch(() => null);
    if (res.ok) return { data, qState };

    const e = ytErrInfo(res.status, data);
    if (e.quota) {
      qState.out[slot] = true;
      await saveYtQuotaState(uid, qState);
      continue;
    }
    if (slot === 1) {
      qState.out[1] = true;
      await saveYtQuotaState(uid, qState);
      continue;
    }
    const err = new Error(e.msg);
    err.fatal = true;
    throw err;
  }
  return { out: true, qState };
}

async function resolveTrackOnServer({
  uid,
  secrets,
  artist,
  title,
  preferExplicit = true,
  extraQuery = '',
  badVideoId = '',
  dropKind = '',
  wrongKind = '',
  rejectedIds = [],
}) {
  const k = trackKey({ artist, title });
  const docId = `${uid}_track_${trackHash(k)}`;
  const cacheRef = adminDb.collection('broadcastCache').doc(docId);
  const cacheSnap = await cacheRef.get();
  const cached = cacheSnap.exists ? cacheSnap.data()?.payload || {} : {};

  const censoredList = new Set(Array.isArray(cached.censoredIds) ? cached.censoredIds : []);
  if (badVideoId) censoredList.add(badVideoId);
  for (const rid of Array.isArray(rejectedIds) ? rejectedIds : []) {
    if (typeof rid === 'string' && rid.trim()) censoredList.add(rid.trim());
  }

  const meta = cached.meta?.verified ? cached.meta : await verifyTrackMetadata(artist, title);
  const searchArtist = meta.canonicalArtist || artist;
  const searchTitle = meta.canonicalTitle || title;

  let savedIds = (Array.isArray(cached.videoIds) ? cached.videoIds : []).filter((id) => !censoredList.has(id));

  // Fast path: already resolved in Firestore cache and not forcing a wrong-version search
  if (savedIds.length && !extraQuery && !badVideoId) {
    return {
      videoIds: savedIds,
      meta,
      fromCache: true,
    };
  }

  // If reporting a wrong version and we still have alternative cached IDs, check them first (1 unit vs 100!)
  if (badVideoId && savedIds.length && dropKind) {
    const detRes = await ytApiFetch(
      uid,
      secrets,
      'videos',
      { part: 'snippet,contentDetails,status', id: savedIds.slice(0, 10).join(',') },
      1
    );
    if (detRes.data?.items) {
      const filtered = detRes.data.items
        .map((it) => ({
          id: it.id,
          title: it.snippet?.title || '',
          channel: it.snippet?.channelTitle || '',
          desc: it.snippet?.description || '',
        }))
        .filter((v) => versionKind(v, searchArtist, searchTitle) !== dropKind)
        .map((v) => v.id);
      if (filtered.length) {
        await cacheRef.set({
          ownerId: uid,
          kind: 'track',
          payload: {
            trackKey: k,
            artist: searchArtist,
            title: searchTitle,
            videoIds: filtered,
            censoredIds: [...censoredList].slice(-80),
            meta,
          },
          updatedAt: Date.now(),
        });
        return { videoIds: filtered, meta, fromCache: false };
      }
    }
  } else if (badVideoId && savedIds.length && !extraQuery) {
    await cacheRef.set({
      ownerId: uid,
      kind: 'track',
      payload: {
        trackKey: k,
        artist: searchArtist,
        title: searchTitle,
        videoIds: savedIds,
        censoredIds: [...censoredList].slice(-80),
        meta,
      },
      updatedAt: Date.now(),
    });
    return { videoIds: savedIds, meta, fromCache: true };
  }

  // Search YouTube Data API v3
  const q = `${searchArtist} ${searchTitle}${extraQuery ? ` ${extraQuery}` : ''}`.trim();
  const sRes = await ytApiFetch(
    uid,
    secrets,
    'search',
    {
      part: 'snippet',
      type: 'video',
      maxResults: badVideoId ? '15' : '8',
      videoEmbeddable: 'true',
      videoSyndicated: 'true',
      q,
    },
    100
  );

  if (sRes.out || !sRes.data) {
    return { videoIds: savedIds, meta, quotaExhausted: true };
  }

  const found = (sRes.data.items || [])
    .filter((it) => it?.id?.videoId)
    .map((it) => ({
      id: it.id.videoId,
      title: it.snippet?.title || '',
      channel: it.snippet?.channelTitle || '',
      desc: it.snippet?.description || '',
    }));

  if (found.length) {
    const detRes = await ytApiFetch(
      uid,
      secrets,
      'videos',
      { part: 'snippet,contentDetails,status', id: found.map((v) => v.id).join(',') },
      1
    );
    const detMap = {};
    for (const it of detRes.data?.items || []) {
      detMap[it.id] = {
        id: it.id,
        title: it.snippet?.title || '',
        channel: it.snippet?.channelTitle || '',
        desc: it.snippet?.description || '',
        category: it.snippet?.categoryId || '',
        secs: isoSecs(it.contentDetails?.duration),
        blocked: blockedVideo(it, 'US'),
      };
    }
    for (let i = 0; i < found.length; i++) {
      if (detMap[found[i].id]) found[i] = { ...found[i], ...detMap[found[i].id] };
    }
  }

  let ranked = found
    .filter((v) => !censoredList.has(v.id))
    .map((v) => ({
      ...v,
      score: scoreVideo(v, searchArtist, searchTitle, preferExplicit, meta.durationSec, censoredList, wrongKind),
    }))
    .filter((v) => v.score > 0);

  if (dropKind) {
    ranked = ranked.filter((v) => versionKind(v, searchArtist, searchTitle) !== dropKind);
  }

  const lens = ranked.map((v) => v.secs).filter(Boolean).sort((x, y) => x - y);
  if (lens.length >= 3) {
    const mid = lens[Math.floor(lens.length / 2)];
    ranked = ranked
      .map((v) =>
        v.secs && Math.abs(v.secs - mid) > Math.max(20, mid * 0.12) ? { ...v, score: v.score - 6 } : v
      )
      .filter((v) => v.score > 0);
  }
  ranked.sort((a, b) => b.score - a.score);

  if (preferExplicit || wrongKind === 'censored' || extraQuery.includes('explicit')) {
    const nonClean = ranked.filter(
      (v) => !versionHint(v.title, searchTitle).clean && !versionHint(v.desc, searchTitle).clean
    );
    if (nonClean.length) ranked = nonClean;
  }

  const freshIds = ranked.slice(0, 6).map((v) => v.id);
  const videoIds = (
    badVideoId && freshIds.length
      ? freshIds
      : [...new Set([...freshIds, ...savedIds])]
  ).slice(0, 6);
  const videoMeta = {};
  for (const v of ranked) {
    if (videoIds.includes(v.id)) {
      videoMeta[v.id] = {
        title: String(v.title || '').slice(0, 120),
        channel: String(v.channel || '').slice(0, 80),
        secs: Number(v.secs || 0),
      };
    }
  }
  const thumbFallback = videoIds[0] ? `https://i.ytimg.com/vi/${videoIds[0]}/hqdefault.jpg` : '';
  if (!meta.albumArt && thumbFallback) meta.albumArt = thumbFallback;

  await cacheRef.set({
    ownerId: uid,
    kind: 'track',
    payload: {
      trackKey: k,
      artist: searchArtist,
      title: searchTitle,
      videoIds,
      censoredIds: [...censoredList].slice(-80),
      meta,
    },
    updatedAt: Date.now(),
  });

  return { videoIds, videoMeta, meta, fromCache: false };
}

/* ---------- Voice Synthesis Proxy (Gemini Expressive TTS + Chirp 3 HD) ---------- */
const GEM_TTS_MODELS = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'];
const TAG_LIST = [
  'laughing', 'chuckle', 'sigh', 'gasp', 'uhm',
  'short pause', 'medium pause', 'long pause',
  'whispering', 'sarcasm', 'shouting',
];
const TAG_ALIAS = {
  laugh: 'laughing', laughs: 'laughing', laughter: 'laughing',
  chuckles: 'chuckle', chuckling: 'chuckle', giggle: 'chuckle', giggles: 'chuckle',
  gasps: 'gasp', sighs: 'sigh', sighing: 'sigh',
  um: 'uhm', umm: 'uhm', uh: 'uhm',
  pause: 'short pause', beat: 'short pause',
  'pause short': 'short pause', 'pause long': 'long pause',
  whisper: 'whispering', whispers: 'whispering',
  shout: 'shouting', shouts: 'shouting',
  sarcastic: 'sarcasm', sarcastically: 'sarcasm',
};
const GEM_TAG = {
  laughing: '<laugh>', chuckle: '<chuckle>', sigh: '<sigh>', gasp: '<gasp>',
  uhm: 'uhm,', 'short pause': '<short pause>', 'medium pause': '<short pause>',
  'long pause': '<long pause>', whispering: '<whispering>', shouting: '<shout>', sarcasm: '',
};

const normTagName = (s) => {
  const t = String(s || '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  return TAG_LIST.includes(t) ? t : TAG_ALIAS[t] || '';
};
const tidy = (s) => String(s || '').replace(/\s+([,.!?])/g, '$1').replace(/\s+/g, ' ').trim();
const stripTags = (s) => tidy(String(s || '').replace(/\[[^\]]*\]/g, ' '));
function keepTags(s) {
  let n = 0;
  return tidy(
    String(s || '').replace(/\[([^\]]*)\]/g, (_, x) => {
      const t = normTagName(x);
      return t && n++ < 3 ? ` [${t}] ` : ' ';
    })
  );
}
const gemText = (s) =>
  tidy(keepTags(s).replace(/\[([^\]]*)\]/g, (_, x) => ` ${GEM_TAG[normTagName(x)] || ''} `));

function chirpInput(s) {
  const map = { 'short pause': '[pause short]', 'medium pause': '[pause]', 'long pause': '[pause long]' };
  let has = false;
  const out = tidy(
    String(s || '').replace(/\[([^\]]*)\]/g, (_, x) => {
      const t = map[normTagName(x)];
      if (t) {
        has = true;
        return ` ${t} `;
      }
      return ' ';
    })
  );
  return has ? { markup: out } : { text: out };
}

function findAudioBlocks(o, out = []) {
  if (!o || typeof o !== 'object') return out;
  if (Array.isArray(o)) {
    o.forEach((x) => findAudioBlocks(x, out));
    return out;
  }
  if (o.type === 'audio' && typeof o.data === 'string') out.push(o);
  else if (o.inlineData && typeof o.inlineData.data === 'string') {
    out.push({ data: o.inlineData.data, mime_type: o.inlineData.mimeType });
  }
  for (const k of Object.keys(o)) {
    if (k !== 'data' && o[k] && typeof o[k] === 'object') findAudioBlocks(o[k], out);
  }
  return out;
}

function pcmToWavBuffer(pcmBuf, rate = 24000) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]);
}

const ttsMemCache = new Map();

async function synthesizeExpressive({ uid, geminiKey, text, voice = 'Algieba', style = '', rate = 1 }) {
  const key = String(geminiKey || '').trim();
  if (!key) throw new Error('Add your Gemini API key in Settings for expressive voices.');
  const formatted = gemText(text);
  if (!stripTags(formatted.replace(/<[^>]*>/g, ' '))) throw new Error('Empty line.');

  const pace = rate >= 1.04 ? ' A little quick.' : rate <= 0.96 ? ' Unhurried.' : '';
  const stylePrompt = `Loose, conversational radio host, not an announcer. ${String(style || 'Friendly and natural.').slice(0, 175)}${pace}`;

  const ck = `gem|${voice}|${stylePrompt}|${formatted}`;
  if (ttsMemCache.has(ck)) return ttsMemCache.get(ck);

  let lastErr = null;
  for (const model of GEM_TTS_MODELS) {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': key,
      },
      body: JSON.stringify({
        model,
        input: [
          {
            type: 'user_input',
            content: [
              {
                type: 'text',
                text: formatted,
                annotations: [{ type: 'speech_metadata', style: stylePrompt }],
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: { speech_config: [{ voice }] },
      }),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data?.error?.message || '';
      if (res.status === 404 || /not found|not supported/i.test(msg)) {
        lastErr = new Error(msg || `${model} not found`);
        continue;
      }
      throw new Error(msg || `Expressive TTS HTTP ${res.status}`);
    }

    const found = findAudioBlocks(data);
    const audioBlock = found[found.length - 1];
    if (!audioBlock?.data) throw new Error('Expressive voices returned no audio payload.');

    let buf = Buffer.from(audioBlock.data, 'base64');
    const isWav = buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF';
    if (!isWav) {
      const sr = Number(audioBlock.sample_rate || audioBlock.sampleRate) || 24000;
      buf = pcmToWavBuffer(buf, sr);
    }

    const approxSecs = Math.max(0.8, (buf.length - 44) / 48000);
    const cost = (approxSecs * 25 * 9) / 1e6 + ((stylePrompt.length + formatted.length) / 4 * 0.5) / 1e6;
    if (uid) recordSpend(uid, cost, 'voice');

    const payload = { audioBase64: buf.toString('base64'), mimeType: 'audio/wav', engine: 'expressive', model };
    ttsMemCache.set(ck, payload);
    if (ttsMemCache.size > 80) ttsMemCache.delete(ttsMemCache.keys().next().value);
    return payload;
  }
  throw lastErr || new Error('Gemini Expressive TTS model unavailable.');
}

async function synthesizeChirp({ ttsKey, text, voice = 'Algieba', rate = 1 }) {
  const key = String(ttsKey || '').trim();
  if (!key) throw new Error('Add a Google Cloud Text-to-Speech key (or enable it on your YouTube key) in Settings.');
  const name = `en-US-Chirp3-HD-${voice}`;
  const speakingRate = Math.min(1.3, Math.max(0.8, Number(rate) || 1));
  const input = chirpInput(text);
  const ck = `chirp|${name}|${speakingRate}|${input.markup || input.text}`;
  if (ttsMemCache.has(ck)) return ttsMemCache.get(ck);

  const callTts = async (inp) => {
    const res = await fetch(
      `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          input: inp,
          voice: { languageCode: 'en-US', name },
          audioConfig: { audioEncoding: 'MP3', speakingRate },
        }),
      }
    );
    const data = await res.json().catch(() => null);
    return { res, data };
  };

  let { res, data } = await callTts(input);
  if (!res.ok && res.status === 400 && input.markup) {
    ({ res, data } = await callTts({ text: stripTags(text) }));
  }
  if (!res.ok || !data?.audioContent) {
    throw new Error(data?.error?.message || 'Cloud Chirp 3 HD voice synthesis failed.');
  }

  const payload = { audioBase64: data.audioContent, mimeType: 'audio/mpeg', engine: 'chirp' };
  ttsMemCache.set(ck, payload);
  if (ttsMemCache.size > 80) ttsMemCache.delete(ttsMemCache.keys().next().value);
  return payload;
}

/* ---------- API Routes ---------- */

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, station: 'Lune FM v2' });
});

// Key status + daily spend + YouTube quota
app.get('/api/keys/status', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const [secrets, qState, spendSnap] = await Promise.all([
      getUserSecrets(uid),
      getYtQuotaState(uid),
      adminDb.collection('broadcastCache').doc(`${uid}_spend_${localDay()}`).get(),
    ]);
    const spend = spendSnap.exists ? spendSnap.data()?.payload || { total: 0, voice: 0 } : { total: 0, voice: 0 };
    res.json({
      hasGemini: !!String(secrets.geminiKey || '').trim(),
      hasYt: !!String(secrets.ytKey || '').trim(),
      hasYt2: !!String(secrets.ytKey2 || '').trim(),
      hasTts: !!String(secrets.ttsKey || '').trim(),
      masks: {
        geminiKey: maskKey(secrets.geminiKey),
        ytKey: maskKey(secrets.ytKey),
        ytKey2: maskKey(secrets.ytKey2),
        ttsKey: maskKey(secrets.ttsKey),
      },
      ytQuota: ytSummary(secrets, qState),
      spend,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to read key status.' });
  }
});

// Save server-stored API keys
app.post('/api/keys', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const existing = await getUserSecrets(uid);
    const body = req.body || {};
    const clear = new Set(Array.isArray(body.clearFields) ? body.clearFields : []);
    const next = {
      ownerId: uid,
      geminiKey: existing.geminiKey || '',
      ytKey: existing.ytKey || '',
      ytKey2: existing.ytKey2 || '',
      ttsKey: existing.ttsKey || '',
      updatedAt: Date.now(),
    };
    for (const field of ['geminiKey', 'ytKey', 'ytKey2', 'ttsKey']) {
      if (clear.has(field)) next[field] = '';
      else if (typeof body[field] === 'string' && body[field].trim()) next[field] = body[field].trim();
    }
    await adminDb.collection('userSecrets').doc(uid).set(next);
    const qState = await getYtQuotaState(uid);
    // Reset out flags if user pasted a new key
    if (typeof body.ytKey === 'string' && body.ytKey.trim()) qState.out[0] = false;
    if (typeof body.ytKey2 === 'string' && body.ytKey2.trim()) qState.out[1] = false;
    await saveYtQuotaState(uid, qState);

    res.json({
      ok: true,
      hasGemini: !!next.geminiKey,
      hasYt: !!next.ytKey,
      hasYt2: !!next.ytKey2,
      hasTts: !!next.ttsKey,
      masks: {
        geminiKey: maskKey(next.geminiKey),
        ytKey: maskKey(next.ytKey),
        ytKey2: maskKey(next.ytKey2),
        ttsKey: maskKey(next.ttsKey),
      },
      ytQuota: ytSummary(next, qState),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to save API keys.' });
  }
});

// Test configured keys
app.post('/api/keys/test', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const { directorModel = 'gemini-3.8-flash', hostModel = 'gemini-3.5-flash-lite', voiceMode = 'expressive' } = req.body || {};
    const results = [];

    // 1. Gemini Flash (Song Picker & Grounding)
    try {
      const r = await callGeminiText({
        uid,
        apiKey: secrets.geminiKey,
        model: directorModel,
        role: 'director',
        system: 'Reply with JSON {"ok": true}',
        user: 'Return {"ok": true}',
        jsonMode: true,
        maxOutputTokens: 32,
      });
      results.push({ ok: true, label: `Gemini Director (${r.modelUsed})` });
    } catch (e) {
      results.push({ ok: false, label: `Gemini Director: ${e.message}` });
    }

    // 2. Gemini Flash-Lite (Hosts)
    try {
      const r = await callGeminiText({
        uid,
        apiKey: secrets.geminiKey,
        model: hostModel,
        role: 'host',
        system: 'Reply with JSON {"ok": true}',
        user: 'Return {"ok": true}',
        jsonMode: true,
        maxOutputTokens: 32,
      });
      results.push({ ok: true, label: `Gemini Hosts (${r.modelUsed})` });
    } catch (e) {
      results.push({ ok: false, label: `Gemini Hosts: ${e.message}` });
    }

    // 3. YouTube keys (1-unit check)
    const ytKeys = [secrets.ytKey, secrets.ytKey2];
    for (let i = 0; i < 2; i++) {
      const k = String(ytKeys[i] || '').trim();
      const name = i === 0 ? 'Primary YouTube key' : 'Backup YouTube key';
      if (!k) {
        if (i === 0) results.push({ ok: false, label: 'Primary YouTube key: missing' });
        continue;
      }
      try {
        const r = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({
            part: 'id',
            id: 'jNQXAC9IVRw',
            key: k,
          })}`
        );
        const d = await r.json().catch(() => null);
        if (r.ok) results.push({ ok: true, label: name });
        else {
          const ye = ytErrInfo(r.status, d);
          results.push({ ok: ye.quota, label: ye.quota ? `${name} (valid, daily quota used)` : `${name}: ${ye.msg}` });
        }
      } catch {
        results.push({ ok: false, label: `${name}: network error` });
      }
    }

    // 4. Voices
    if (voiceMode === 'expressive') {
      try {
        await synthesizeExpressive({
          uid,
          geminiKey: secrets.geminiKey,
          text: 'Lune FM sound check.',
          voice: 'Algieba',
          style: 'Warm late-night radio host.',
        });
        results.push({ ok: true, label: 'Gemini Expressive Voices' });
      } catch (e) {
        results.push({ ok: false, label: `Gemini Expressive Voices: ${e.message} (station will fall back to browser voices)` });
      }
    } else if (voiceMode === 'chirp') {
      try {
        await synthesizeChirp({
          ttsKey: secrets.ttsKey || secrets.ytKey,
          text: 'Lune FM sound check.',
          voice: 'Algieba',
        });
        results.push({ ok: true, label: 'Cloud Chirp 3 HD Voices' });
      } catch (e) {
        results.push({ ok: false, label: `Cloud Chirp 3 HD Voices: ${e.message}` });
      }
    }

    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Key test failed.' });
  }
});

// Program Director: Plan next set of songs + verify metadata
const DIGS = [
  'an album track that was never a single',
  'something from before 2014',
  'something released in the last 18 months',
  'a standout collaboration or feature verse',
  'an artist with a cult following before they blew up',
  'a cut from a debut album or early EP',
  'a song built on a classic soul or jazz sample',
  'a diaspora scene cut (UK, Lagos, Toronto, or Europe)',
  'a middle-of-the-album gem, not the opener or lead single',
  'a producer-driven collaboration',
];

app.post('/api/radio/plan', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const {
      station,
      block,
      count = 4,
      context = {},
      requestText = '',
      customMood = '',
    } = req.body || {};

    if (!station || !block) return res.status(400).json({ error: 'Missing station or show details.' });

    const qState = await getYtQuotaState(uid);
    const quota = ytSummary(secrets, qState);

    // If YouTube quota is completely exhausted, gather cached tracks from Firestore broadcastCache
    let knownOnly = null;
    if (quota.exhausted) {
      const cachedTracksSnap = await adminDb
        .collection('broadcastCache')
        .where('ownerId', '==', uid)
        .limit(150)
        .get();
      knownOnly = [];
      cachedTracksSnap.forEach((docSnap) => {
        const d = docSnap.data();
        if (d.kind === 'track' && d.payload?.videoIds?.length) {
          knownOnly.push(`${d.payload.artist} - ${d.payload.title}`);
        }
      });
      if (!knownOnly.length) {
        return res.status(429).json({
          error: "Today's YouTube lookups are used up and your cloud crate doesn't have cached songs yet. Add a backup YouTube key in Settings or try again after midnight Pacific.",
          fatal: true,
        });
      }
    }

    // Check today's cached new releases
    const relSnap = await adminDb.collection('broadcastCache').doc(`${uid}_releases_${localDay()}`).get();
    const freshReleases = relSnap.exists ? relSnap.data()?.payload?.items || [] : [];

    const listener = station.listenerName || 'Lune';
    const stnName = station.stationName || 'Lune FM';
    const crew = (station.hosts || []).filter((h) => h.enabled && (block.hosts || []).includes(h.id));
    const activeCrew = crew.length ? crew : (station.hosts || []).slice(0, 2);

    const artistList = String(station.artists || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const sampledArtists = shuffle(artistList).slice(0, 7);

    const system = [
      `You are the program director of ${stnName}, a personal radio station crafted for one listener named ${listener}. You curate songs for the live show on air right now. You never speak on air.`,
      '',
      'Rules:',
      '- Only pick real songs that exist on streaming platforms. Use the exact official song title and primary artist name.',
      '- Only pick standard studio/album tracks with vocals. NEVER pick live recordings, concert/unplugged/session versions, or instrumental/karaoke/beat-only tracks (unless the listener explicitly asks for one in a call-in request).',
      '- Never repeat any song from the recently played list or the already-queued list.',
      '- Variety is essential: never two songs by the same artist in one set, and respect the heavy-rotation exclusions. Use loved songs as a compass for texture, register, and mood rather than replaying the same five names.',
      '- Dig past the surface: mix beloved catalog cuts with second- and third-tier artists that fans of that lane adore.',
      '- Build an intentional musical arc from track to track (tempo, key mood, era, vocal warmth).',
      '- Assign each pick (`picked_by`) to the host on this show whose musical lane fits it best, spreading picks across the booth.',
    ].join('\n');

    const lines = [
      `Current time: ${context.clockText || new Date().toLocaleString('en-US')}.`,
      `Show on air: ${block.name}. ${block.about}`,
      customMood ? `ACTIVE CUSTOM CRATE / VIBE OVERRIDE: "${customMood}". Lean every pick into this exact mood/era/direction while keeping ${listener}'s core taste!` : '',
      '',
      'Hosts in the booth:',
      ...activeCrew.map((h) => `- ${h.name}: ${h.personality}${h.lately ? ` Lately into: ${h.lately}` : ''}`),
      '',
      `Sample of artists ${listener} loves: ${sampledArtists.join(', ')}`,
      `About ${listener}'s taste: ${station.tasteNotes || ''}`,
    ].filter(Boolean);

    if (Array.isArray(context.heavyArtists) && context.heavyArtists.length && !knownOnly) {
      lines.push(`Over their hourly play cap right now — DO NOT pick these artists in this set: ${context.heavyArtists.join(', ')}`);
    }
    if (Array.isArray(context.weekHeavy) && context.weekHeavy.length && !knownOnly) {
      lines.push(`Played heavily all week, so give them a breather: ${context.weekHeavy.join(', ')}`);
    }
    if (freshReleases.length && !knownOnly) {
      lines.push(
        `Verified new releases from recent weeks (via Google Search): ${freshReleases
          .slice(0, 14)
          .map((x) => `${x.artist} - ${x.title}${x.project ? ` (${x.project})` : ''}`)
          .join('; ')}. Weave one in tagged "new" when it fits the show!`
      );
    }
    if (Array.isArray(context.loved) && context.loved.length) {
      lines.push(`Songs ${listener} loved recently: ${context.loved.slice(0, 25).join('; ')}`);
    }
    if (Array.isArray(context.more) && context.more.length) {
      lines.push(`${listener} wants more songs with the feel of: ${context.more.slice(0, 15).join('; ')}`);
    }
    if (Array.isArray(context.skipped) && context.skipped.length) {
      lines.push(`Songs marked "Not for me" (never pick these exact songs again; other songs by those artists are fine): ${context.skipped.slice(0, 30).join('; ')}`);
    }
    if (station.blockedArtists) {
      lines.push(`PERMANENTLY BLOCKED ARTISTS (never pick them, not even as a featured guest): ${station.blockedArtists}`);
    }
    if (Array.isArray(context.recentPlayed) && context.recentPlayed.length && !knownOnly) {
      lines.push(`Played recently (do not repeat): ${context.recentPlayed.slice(0, 60).join('; ')}`);
    }
    if (Array.isArray(context.afterQueue) && context.afterQueue.length) {
      lines.push(`Already queued ahead of this set (continue the flow after the last one): ${context.afterQueue.join('; ')}`);
    }
    if (station.listenerBio) {
      lines.push(`About ${listener} (personal profile): ${String(station.listenerBio).slice(0, 1200)}`);
    }
    if (Array.isArray(station.listenerMemory) && station.listenerMemory.length) {
      lines.push(`Things the station remembers about ${listener}: ${station.listenerMemory.slice(0, 20).join(' | ')}`);
    }
    if (station.avoidTopics) {
      lines.push(`Topics to avoid: ${String(station.avoidTopics).slice(0, 600)}`);
    }
    if (!knownOnly && !requestText && !customMood) {
      lines.push(`Discovery angle to work into at least one slot if it fits: ${shuffle(DIGS).slice(0, 2).join(' OR ')}.`);
    }
    if (knownOnly) {
      lines.push(`YouTube daily quota is used up, so you MUST ONLY pick from this cached crate list: ${knownOnly.slice(0, 100).join('; ')}`);
    }
    if (requestText) {
      lines.push(`CALL-IN REQUEST FROM ${listener}: "${requestText}". The FIRST song MUST directly answer this request (if they named a specific song, make song #1 that exact song).`);
    }

    lines.push(
      '',
      `Pick the next ${Math.min(7, Math.max(2, Number(count) || 4))} songs.`,
      'For each song also assign `mood` from EXACTLY one of: late-night, hype, chill, melancholy, groove, nostalgic, dreamy.',
      'Return ONLY a JSON object in this exact shape:',
      '{"songs": [{"artist": "Primary Artist", "title": "Exact Song Title", "tag": "new | favorite | deep cut | throwback", "mood": "late-night | hype | chill | melancholy | groove | nostalgic | dreamy", "why": "One crisp line under 14 words explaining why this track hits", "picked_by": "Host Name"}], "topic": "One specific, funny conversation angle for the hosts drawn from: ' +
        (station.topics || 'music gear, food takes, late night thoughts') +
        '"}'
    );

    const VALID_MOODS = ['late-night', 'hype', 'chill', 'melancholy', 'groove', 'nostalgic', 'dreamy'];

    const r = await callGeminiText({
      uid,
      apiKey: secrets.geminiKey,
      model: station.directorModel,
      role: 'director',
      system,
      user: lines.join('\n'),
      jsonMode: true,
      maxOutputTokens: 2600,
    });

    const parsed = extractJSON(r.text);
    const rawSongs = Array.isArray(parsed.songs) ? parsed.songs : [];

    // Pre-verify tracks in parallel with free iTunes/Deezer metadata APIs!
    const verifiedTracks = await Promise.all(
      rawSongs.slice(0, 7).map(async (s, idx) => {
        if (!s?.artist || !s?.title) return null;
        const rawArtist = String(s.artist).trim();
        const rawTitle = String(s.title).trim();
        const meta = await verifyTrackMetadata(rawArtist, rawTitle);
        const matchedHost =
          activeCrew.find((h) => norm(h.name) === norm(s.picked_by)) ||
          activeCrew[idx % activeCrew.length];
        const tTag = norm(s.tag);
        const normalizedTag = tTag.startsWith('deep')
          ? 'deep cut'
          : tTag.startsWith('fav')
          ? 'favorite'
          : tTag.startsWith('throw') || tTag.startsWith('classic')
          ? 'throwback'
          : 'new';
        const rawMood = String(s.mood || '').toLowerCase().trim().replace(/\s+/g, '-');
        const mood = VALID_MOODS.includes(rawMood) ? rawMood : 'late-night';

        return {
          artist: meta.verified ? meta.canonicalArtist : rawArtist,
          title: meta.verified ? meta.canonicalTitle : rawTitle,
          album: meta.album || '',
          year: meta.year || '',
          albumArt: meta.albumArt || '',
          durationSec: meta.durationSec || 0,
          explicit: !!meta.explicit,
          metadataVerified: !!meta.verified,
          tag: normalizedTag,
          mood,
          why: cleanHost(s.why || ''),
          pickedBy: matchedHost?.id || activeCrew[0]?.id || 'jules',
          request: requestText && idx === 0 ? requestText : null,
        };
      })
    );

    const seenCore = new Set();
    if (!requestText) {
      for (const s of [...(context.recentPlayed || []), ...(context.afterQueue || [])]) {
        const parts = String(s || '').split(' - ');
        if (parts.length >= 2) {
          seenCore.add(coreTrackKey({ artist: parts[0], title: parts.slice(1).join(' - ') }));
        }
      }
    }
    const dedupedTracks = verifiedTracks.filter((t, idx) => {
      if (!t) return false;
      const ck = coreTrackKey(t);
      if (requestText && idx === 0) {
        seenCore.add(ck);
        return true;
      }
      if (seenCore.has(ck)) return false;
      seenCore.add(ck);
      return true;
    });

    res.json({
      tracks: dedupedTracks,
      topic: cleanHost(parsed.topic || ''),
      cost: r.cost,
      modelUsed: r.modelUsed,
      ytQuota: quota,
    });
  } catch (err) {
    res.status(err.fatal ? 400 : 500).json({ error: err.message || 'Song picker hit a snag.', fatal: !!err.fatal });
  }
});

// Resolve track to ranked YouTube video IDs + metadata
app.post('/api/radio/resolve', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const { artist, title, preferExplicit = true } = req.body || {};
    if (!artist || !title) return res.status(400).json({ error: 'Missing artist or title.' });

    const out = await resolveTrackOnServer({ uid, secrets, artist, title, preferExplicit });
    const qState = await getYtQuotaState(uid);
    res.json({ ...out, ytQuota: ytSummary(secrets, qState) });
  } catch (err) {
    res.status(err.fatal ? 400 : 500).json({ error: err.message || 'YouTube lookup failed.', fatal: !!err.fatal });
  }
});

// Report wrong version & swap
const WRONG_CFG = {
  censored: { extra: 'explicit audio', drop: '' },
  altered: { extra: 'official audio', drop: '' },
  live: { extra: 'official audio', drop: 'live' },
  instrumental: { extra: 'official audio', drop: 'instrumental' },
  song: { extra: 'official audio', drop: '' },
};

app.post('/api/radio/wrong-version', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const { artist, title, badVideoId, rejectedIds = [], kind = 'song', preferExplicit = true } = req.body || {};
    const cfg = WRONG_CFG[kind] || WRONG_CFG.song;
    const out = await resolveTrackOnServer({
      uid,
      secrets,
      artist,
      title,
      preferExplicit,
      extraQuery: cfg.extra,
      badVideoId,
      dropKind: cfg.drop,
      wrongKind: kind,
      rejectedIds,
    });
    const qState = await getYtQuotaState(uid);
    res.json({ ...out, ytQuota: ytSummary(secrets, qState) });
  } catch (err) {
    res.status(500).json({ error: err.message || "Couldn't switch versions." });
  }
});

// Multi-Host Studio Break & Interactive Call-In Generator
const BANNED_CLICHES = [
  'buckle up', 'dive in', 'dive into', 'tapestry', 'journey', 'without further ado',
  'folks', 'stay tuned', 'hidden gem', 'sonic', 'absolute banger', "let's get into it",
  'you know what time it is', 'elevate', 'vibe check', 'ladies and gentlemen',
];

app.post('/api/radio/break', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const {
      station,
      block,
      fromBlock = null,
      kind = 'intro',
      castIds = [],
      turnCount = 2,
      prevTrack = null,
      nextTrack = null,
      topic = '',
      callInText = '',
      briefing = null,
      recentLines = [],
      clockText = '',
      overusedByHost = {},
    } = req.body || {};

    if (!station || !block) return res.status(400).json({ error: 'Missing station or show.' });

    const listener = station.listenerName || 'Lune';
    const stnName = station.stationName || 'Lune FM';
    const allHosts = station.hosts || [];
    const cast = castIds.map((id) => allHosts.find((h) => h.id === id)).filter(Boolean);
    const booth = cast.length ? cast : allHosts.filter((h) => h.enabled).slice(0, 2);
    const nTurns = Math.min(5, Math.max(1, Number(turnCount) || 1));

    const voiceInstruction =
      station.voiceMode === 'expressive'
        ? 'An expressive voice engine speaks your lines. You may place at most 1-2 natural delivery tags in square brackets right where they happen, ONLY from: [laughing] [chuckle] [sigh] [gasp] [uhm] [short pause] [long pause] [whispering]. No emojis, markdown, asterisks, or em dashes.'
        : station.voiceMode === 'chirp'
        ? 'A natural voice engine speaks your lines. You may use [short pause] or [long pause] at most once per line. No emojis, markdown, or em dashes.'
        : 'A speech engine reads your lines aloud. No brackets, emojis, markdown, or em dashes.';

    const lines = [];
    let totalCost = 0;

    // If it's a news break, prepend the news anchor's prepared briefing script
    if (kind === 'news' && briefing?.script) {
      const anchor = allHosts.find((h) => h.id === briefing.host) || booth[0];
      lines.push({
        host: anchor.id,
        say: stripTags(briefing.script),
        speak: keepTags(briefing.script),
        news: true,
        final: false,
        over: false,
      });
    }

    const system = [
      `You write live studio dialogue for ${stnName} (${station.freq || '88.7'} FM), a personal radio station for ${listener}.`,
      `Show on air: ${block.name}. ${block.about}`,
      `House rules: ${station.houseRules || ''}`,
      station.listenerBio ? `About ${listener} (personal profile — weave naturally, never quote verbatim): ${String(station.listenerBio).slice(0, 1200)}` : '',
      Array.isArray(station.listenerMemory) && station.listenerMemory.length
        ? `What the station remembers about ${listener}: ${station.listenerMemory.slice(0, 20).join(' | ')}`
        : '',
      station.avoidTopics ? `Topics to NEVER bring up: ${String(station.avoidTopics).slice(0, 600)}` : '',
      '',
      'Booth hosts on the mic for this break:',
      ...booth.map((h) => {
        const nb = (h.notebook || []).length ? ` Notebook: ${h.notebook.slice(0, 5).join(' | ')}` : '';
        const overused = Array.isArray(overusedByHost[h.id]) && overusedByHost[h.id].length
          ? ` Do NOT use overused phrases: ${overusedByHost[h.id].join(', ')}.`
          : '';
        return `- ${h.name} (id: "${h.id}"): ${h.personality}${h.lately ? ` Lately: ${h.lately}` : ''}${nb}${overused}`;
      }),
      '',
      'How real radio sounds:',
      "- Talk, don't write. Short sentences, natural rhythm, quick reactions, real banter.",
      '- 8 to 26 words per turn. One crisp thought per turn.',
      '- When following another host, react to what they actually said first — agree, push back, tease, or add a sharp detail.',
      '- Never say cheesy handoffs ("over to you", "take it away").',
      `- Never use any of these clichés: ${BANNED_CLICHES.join(', ')}.`,
      `- Only mention songs explicitly given in the prompt. Never invent song titles.`,
      voiceInstruction,
    ].filter(Boolean).join('\n');

    const userLines = [`Local time: ${clockText || new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`];

    if (prevTrack) {
      let react = '';
      if (prevTrack.verdict === 'love') react = ` (${listener} hit Love it!)`;
      else if (prevTrack.verdict === 'more') react = ` (${listener} tapped More like this!)`;
      else if (prevTrack.verdict === 'skip') react = ` (${listener} hit Not for me on that song and skipped it.)`;
      else if (prevTrack.cut) react = ` (${listener} skipped it early.)`;
      const picker = allHosts.find((h) => h.id === prevTrack.pickedBy)?.name || 'the booth';
      userLines.push(`Song that just finished: "${prevTrack.title}" by ${prevTrack.artist} (${picker}'s pick)${react}.`);
    }

    const isRequestBreak = kind === 'request' || Boolean(nextTrack?.request);

    if (kind === 'open') {
      userLines.push(`Situation: Opening ${block.name}. Mention the show name once, greet ${listener} naturally, mention the time of day, and spark chemistry before bringing in the first record.`);
    } else if (kind === 'welcome') {
      userLines.push(`Situation: ${listener} just tuned back into ${block.name}. Keep it warm and quick, then roll into the music.`);
    } else if (kind === 'handoff') {
      userLines.push(`Situation: Show handoff${fromBlock ? ` from ${fromBlock.name}` : ''} into ${block.name}. First turn signs off ${fromBlock ? fromBlock.name : 'the last block'}; remaining turns set the vibe for ${block.name}.`);
    } else if (kind === 'news') {
      userLines.push(`Situation: The news anchor just read this briefing: "${briefing?.script || ''}". Have ${booth[booth.length - 1].name} react to one story with personality, then cue the next track.`);
    } else if (kind === 'topic') {
      userLines.push(`Situation: Quick off-music topic break! Angle: "${topic}". Riff back and forth with genuine hot takes and humor, then land on the next track.`);
    } else if (kind === 'callin') {
      userLines.push(`Situation: LIVE CALL-IN FROM ${listener}! ${listener} just sent this message to the booth: "${callInText}". Directly answer, riff with, or shout out ${listener} on air like a real call-in radio moment!`);
    } else if (kind === 'request') {
      userLines.push(
        `Situation: ${listener} hit the request line asking for "${nextTrack?.request || callInText}". Give ${listener} a shout-out, ALWAYS play the song, AND have the hosts react honestly based on their personalities — they can genuinely love it, playfully tease/roast the pick, or disagree with each other about it! Keep it friendly and funny, never mean.`
      );
    } else if (kind === 'banter') {
      userLines.push(`Situation: React to the record that just played (and ${listener}'s verdict if any), trade a quick back-and-forth, and cue up what's next.`);
    } else {
      userLines.push(`Situation: Tight single-turn DJ intro into the next song.`);
    }

    if (nextTrack) {
      const picker = allHosts.find((h) => h.id === nextTrack.pickedBy)?.name || booth[0].name;
      const metaBit = [nextTrack.album ? `from '${nextTrack.album}'` : '', nextTrack.year ? `(${nextTrack.year})` : '']
        .filter(Boolean)
        .join(' ');
      userLines.push(
        `Next song coming up: "${nextTrack.title}" by ${nextTrack.artist} ${metaBit} — ${picker}'s pick (${nextTrack.tag}${nextTrack.why ? `: ${nextTrack.why}` : ''}).`
      );
      if (isRequestBreak && kind !== 'request') {
        userLines.push(`This is a listener request ("${nextTrack.request}") — hosts may playfully love it, tease it, or split opinions, while still spinning it!`);
      }
      userLines.push(`IMPORTANT: The VERY LAST turn (${nTurns} of ${nTurns}) plays over the intro of the song, must be under 22 words, and MUST name "${nextTrack.title}" and ${nextTrack.artist}. Earlier turns must NOT introduce the song yet.`);
    }

    if (recentLines.length) {
      userLines.push('Recently said on air (do not repeat jokes or phrasing):', ...recentLines.slice(-6).map((l) => `- ${l}`));
    }

    const extraSchemaBits = [];
    if (isRequestBreak) {
      extraSchemaBits.push(
        '"requestTake": {"stance": "loved | teased | split", "summary": "Short 5-9 word badge like Jules loved it, Dez teased the pick", "hostNotes": [{"hostId": "host_id", "note": "Short 6-12 word notebook memory of their take for future callbacks"}]}'
      );
    }
    if (kind === 'callin' || kind === 'request') {
      extraSchemaBits.push(
        '"memoryNote": "Optional 1 short durable fact about the listener (under 14 words) worth remembering long-term, or empty string"'
      );
    }

    userLines.push(
      '',
      `Write exactly ${nTurns} turn${nTurns === 1 ? '' : 's'} using host IDs from [${booth.map((h) => `"${h.id}"`).join(', ')}].`,
      `Return ONLY JSON: {"turns": [{"host": "host_id", "say": "spoken line"}]${extraSchemaBits.length ? `, ${extraSchemaBits.join(', ')}` : ''}}`
    );

    const r = await callGeminiText({
      uid,
      apiKey: secrets.geminiKey,
      model: station.hostModel,
      role: 'host',
      system,
      user: userLines.join('\n'),
      jsonMode: true,
      maxOutputTokens: 1300,
      temperature: 0.92,
    });
    totalCost += r.cost;

    const parsed = extractJSON(r.text);
    const rawTurns = Array.isArray(parsed.turns) ? parsed.turns : [];

    rawTurns.slice(0, nTurns).forEach((turnObj, idx, arr) => {
      const hostMatch =
        booth.find((h) => h.id === turnObj.host || norm(h.name) === norm(turnObj.host)) ||
        booth[idx % booth.length];
      let rawLine = cleanHost(
        String(turnObj.say || '')
          .replace(new RegExp(`^${hostMatch.name}\\s*:\\s*`, 'i'), '')
          .replace(/\*[^*]*\*/g, '')
      );
      if (!rawLine) return;

      const isFinal = idx === arr.length - 1;
      if (isFinal && nextTrack) {
        const plainTitle = norm(String(nextTrack.title).replace(/\s*[\(\[](feat|ft|with)[^\)\]]*[\)\]]/i, ''));
        if (plainTitle && !norm(rawLine).includes(plainTitle)) {
          rawLine += ` Here's ${nextTrack.title} from ${nextTrack.artist}.`;
        }
      }

      const sayClean = stripTags(rawLine);
      lines.push({
        host: hostMatch.id,
        say: sayClean,
        speak: keepTags(rawLine),
        final: isFinal,
        over: isFinal && !!nextTrack && words(sayClean) <= 34,
      });
    });

    if (!lines.length && nextTrack) {
      const fallbackHost = booth[0]?.id || 'jules';
      const say = `Here's ${nextTrack.title} from ${nextTrack.artist}.`;
      lines.push({ host: fallbackHost, say, speak: say, final: true, over: true });
    }

    let requestTake = null;
    if (isRequestBreak && parsed.requestTake && typeof parsed.requestTake === 'object') {
      const rawStance = String(parsed.requestTake.stance || '').toLowerCase();
      const stance = ['loved', 'teased', 'split'].includes(rawStance) ? rawStance : 'split';
      const summary = cleanHost(parsed.requestTake.summary || '').slice(0, 100);
      const hostNotes = (Array.isArray(parsed.requestTake.hostNotes) ? parsed.requestTake.hostNotes : [])
        .map((n) => ({
          hostId: String(n?.hostId || '').trim(),
          note: cleanHost(n?.note || '').slice(0, 120),
        }))
        .filter((n) => n.hostId && n.note && booth.some((h) => h.id === n.hostId))
        .slice(0, 4);
      if (summary) requestTake = { stance, summary, hostNotes };
    }

    const memoryNote =
      typeof parsed.memoryNote === 'string' ? cleanHost(parsed.memoryNote).slice(0, 140) : '';

    res.json({ lines, cost: totalCost, requestTake, memoryNote });
  } catch (err) {
    res.status(err.fatal ? 400 : 500).json({ error: err.message || 'Break generation failed.', fatal: !!err.fatal });
  }
});

// Synthesize Voice Line
app.post('/api/radio/tts', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const { text, voice = 'Algieba', style = '', rate = 1, engine = 'expressive' } = req.body || {};
    if (!text) return res.status(400).json({ error: 'Missing text.' });

    if (engine === 'chirp') {
      const out = await synthesizeChirp({
        ttsKey: secrets.ttsKey || secrets.ytKey,
        text,
        voice,
        rate,
      });
      return res.json(out);
    }

    try {
      const out = await synthesizeExpressive({
        uid,
        geminiKey: secrets.geminiKey,
        text,
        voice,
        style,
        rate,
      });
      return res.json(out);
    } catch (expErr) {
      // Optional automatic fallback to Chirp if user has a separate TTS key configured
      if (secrets.ttsKey) {
        try {
          const out = await synthesizeChirp({ ttsKey: secrets.ttsKey, text, voice, rate });
          return res.json({ ...out, fallbackFromExpressive: expErr.message });
        } catch {}
      }
      return res.status(502).json({ error: expErr.message || 'Expressive TTS unavailable.' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message || 'Voice synthesis failed.' });
  }
});

// Daily Hip-Hop & R&B Briefing (Gemini + Google Search Grounding, persisted in Firestore)
app.post('/api/radio/briefing', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const { station, force = false } = req.body || {};
    const day = localDay();
    const docRef = adminDb.collection('broadcastCache').doc(`${uid}_briefing_${day}`);

    if (!force) {
      const existing = await docRef.get();
      if (existing.exists && existing.data()?.payload?.script) {
        return res.json({ briefing: existing.data().payload, cached: true });
      }
    }

    const listener = station?.listenerName || 'Lune';
    const stnName = station?.stationName || 'Lune FM';
    const hosts = station?.hosts || [];
    const newsDeskHost =
      hosts.find((h) => h.id === station?.newsHost && h.enabled) ||
      hosts.find((h) => h.enabled) ||
      { id: 'ada', name: 'Ada', personality: 'Cool and dry. Runs the news desk.' };

    const dateText = new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });

    const system = [
      `You are ${newsDeskHost.name}, news desk host on ${stnName}, writing today's hip-hop and R&B briefing for ${listener}. Today is ${dateText}.`,
      `Your persona: ${newsDeskHost.personality}`,
      `Editorial focus: ${station?.briefFocus || 'Cover fresh hip-hop, R&B, diaspora music, tours, film/TV, and culture.'}`,
      station?.listenerBio ? `Listener interests: ${String(station.listenerBio).slice(0, 800)}` : '',
      Array.isArray(station?.listenerMemory) && station.listenerMemory.length
        ? `Listener context: ${station.listenerMemory.slice(0, 12).join(' | ')}`
        : '',
      station?.avoidTopics ? `NEVER cover these topics: ${String(station.avoidTopics).slice(0, 600)}` : '',
      'Rules:',
      '- Use Google Search to find real news from the last 2 to 5 days. Never present rumors as confirmed fact.',
      '- A voice engine reads the script aloud: no markdown, bullet lists, emojis, or em dashes.',
      `- Mention ${listener} at most once. Sound natural, concise, and radio-ready.`,
    ].filter(Boolean).join('\n');

    const user = [
      'Search for the freshest hip-hop, R&B, Afrobeats/diaspora music, tour, and culture news from the last few days.',
      'Return ONLY a JSON object with no extra text:',
      '{"script": "90 to 145 word spoken on-air news segment opening naturally into the stories without introducing a song at the end", "items": [{"category": "music | tours | film & tv | culture", "headline": "under 12 words", "detail": "one crisp sentence", "url": "https://..."}]}',
      'Include 3 to 5 items.',
    ].join('\n');

    const r = await callGeminiText({
      uid,
      apiKey: secrets.geminiKey,
      model: station?.directorModel || 'gemini-3.8-flash',
      role: 'director',
      system,
      user,
      useSearch: true,
      jsonMode: false,
      maxOutputTokens: 2500,
    });

    const parsed = extractJSON(r.text);
    const groundedUrls = r.urls.map((u) => u.url);
    const items = (Array.isArray(parsed.items) ? parsed.items : [])
      .filter((i) => i?.headline)
      .slice(0, 6)
      .map((i, idx) => ({
        category: String(i.category || 'music').toLowerCase(),
        headline: cleanHost(i.headline),
        detail: cleanHost(i.detail || ''),
        url: /^https?:\/\//i.test(i.url || '') ? i.url : groundedUrls[idx] || '',
      }));

    const briefing = {
      date: day,
      script: cleanHost(parsed.script || ''),
      items,
      host: newsDeskHost.id,
      aired: false,
      cost: r.cost,
    };

    await docRef.set({
      ownerId: uid,
      kind: 'briefing',
      date: day,
      payload: briefing,
      updatedAt: Date.now(),
    });

    res.json({ briefing, cached: false });
  } catch (err) {
    res.status(err.fatal ? 400 : 500).json({ error: err.message || 'Daily briefing failed.' });
  }
});

// Mark briefing aired
app.post('/api/radio/briefing/aired', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const day = localDay();
    const docRef = adminDb.collection('broadcastCache').doc(`${uid}_briefing_${day}`);
    const snap = await docRef.get();
    if (snap.exists) {
      const payload = { ...(snap.data()?.payload || {}), aired: true };
      await docRef.set({ ownerId: uid, kind: 'briefing', date: day, payload, updatedAt: Date.now() });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Daily New Releases Scan (Gemini + Google Search Grounding)
app.post('/api/radio/releases', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const { station, lovedArtists = [], force = false } = req.body || {};
    const day = localDay();
    const docRef = adminDb.collection('broadcastCache').doc(`${uid}_releases_${day}`);

    if (!force) {
      const existing = await docRef.get();
      if (existing.exists && existing.data()?.payload?.items?.length) {
        return res.json({ releases: existing.data().payload, cached: true });
      }
    }

    const listener = station?.listenerName || 'Lune';
    const dateText = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const system = `You scout new music releases for ${station?.stationName || 'Lune FM'} using Google Search. Today is ${dateText}. Only return real songs and projects released in the last two months.`;
    const user = [
      `Core artists ${listener} loves: ${station?.artists || ''}`,
      lovedArtists.length ? `Recently loved on the station: ${lovedArtists.slice(0, 12).join(', ')}` : '',
      `Taste profile: ${station?.tasteNotes || ''}`,
      '',
      'Search for songs, singles, EPs, and standout album cuts released in the last 8 weeks by these artists and artists in the same R&B, hip-hop, Afro-R&B/alté, neo-soul, and jazz lanes.',
      'Return ONLY JSON: {"releases": [{"artist": "Primary Artist", "title": "Exact Song Title", "project": "Album/EP/Single", "released": "Month Year"}]}',
      'Include 8 to 18 songs.',
    ]
      .filter(Boolean)
      .join('\n');

    const r = await callGeminiText({
      uid,
      apiKey: secrets.geminiKey,
      model: station?.directorModel || 'gemini-3.8-flash',
      role: 'director',
      system,
      user,
      useSearch: true,
      jsonMode: false,
      maxOutputTokens: 2500,
    });

    const parsed = extractJSON(r.text);
    const seen = new Set();
    const items = (Array.isArray(parsed.releases) ? parsed.releases : [])
      .filter((x) => x?.artist && x?.title)
      .map((x) => ({
        artist: cleanHost(x.artist),
        title: cleanHost(x.title),
        project: cleanHost(x.project || ''),
        released: cleanHost(x.released || ''),
      }))
      .filter((x) => {
        const k = trackKey(x);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 18);

    const releases = { date: day, items, cost: r.cost };
    await docRef.set({
      ownerId: uid,
      kind: 'releases',
      date: day,
      payload: releases,
      updatedAt: Date.now(),
    });

    res.json({ releases, cached: false });
  } catch (err) {
    res.status(err.fatal ? 400 : 500).json({ error: err.message || 'New releases scan failed.' });
  }
});

// Update Host Notebooks after a session
app.post('/api/radio/notebooks', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const { station, session } = req.body || {};
    if (!station || !session || !Array.isArray(session.log) || session.log.length < 3) {
      return res.json({ updatedHosts: [] });
    }

    const listener = station.listenerName || 'Lune';
    const spokeIds = [...new Set(session.log.map((l) => l.h))];
    const updatedHosts = [];

    await Promise.all(
      spokeIds.map(async (hostId) => {
        const h = (station.hosts || []).find((x) => x.id === hostId);
        if (!h) return;
        const mine = session.log
          .filter((l) => l.h === hostId)
          .slice(-16)
          .map((l) => `- ${l.t}`)
          .join('\n');
        const reactions = (session.tracks || [])
          .map((t) => `- ${t.title} by ${t.artist}${t.verdict ? ` (${listener} verdict: ${t.verdict})` : ''}`)
          .join('\n');

        const user = [
          `Your shift on ${session.showName || 'the show'} just wrapped.`,
          'Lines you said:',
          mine || '- None',
          'Songs & listener verdicts:',
          reactions || '- None',
          'Current notebook:',
          (h.notebook || []).map((n) => `- ${n}`).join('\n') || '- Empty',
          '',
          `Update your personal studio notebook so future shows feel continuous: running jokes, playful beefs with co-hosts, your current takes, and what ${listener} loved or skipped. Keep at most 7 notes, each under 15 words. Drop stale bits.`,
          'Return ONLY JSON: {"notebook": ["note 1", "note 2"]}',
        ].join('\n');

        try {
          const r = await callGeminiText({
            uid,
            apiKey: secrets.geminiKey,
            model: station.hostModel,
            role: 'host',
            system: `You are ${h.name} on ${station.stationName || 'Lune FM'}. Persona: ${h.personality}`,
            user,
            jsonMode: true,
            maxOutputTokens: 800,
          });
          const d = extractJSON(r.text);
          if (Array.isArray(d.notebook)) {
            updatedHosts.push({
              id: h.id,
              notebook: d.notebook.map((n) => cleanHost(typeof n === 'string' ? n : n?.note || '')).filter(Boolean).slice(0, 7),
            });
          }
        } catch {}
      })
    );

    res.json({ updatedHosts });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Notebook update failed.' });
  }
});

// Weekly Host Taste Growth
app.post('/api/radio/grow-host', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const { station, host, recentPicks = [], recentLoved = [] } = req.body || {};
    if (!station || !host) return res.status(400).json({ error: 'Missing host.' });

    const listener = station.listenerName || 'Lune';
    const user = [
      `Once a week you reflect on how your musical taste is evolving while hosting ${station.stationName || 'Lune FM'} for ${listener}.`,
      `Your previous 'lately' note: ${host.lately || 'None yet.'}`,
      'Your recent picks and how they landed:',
      ...recentPicks.slice(-25).map((p) => `- ${p}`),
      recentLoved.length ? `Songs ${listener} loved across the station lately: ${recentLoved.slice(0, 15).join('; ')}` : '',
      '',
      `Write 2-3 sentences (under 55 words, first-person, in your voice) about sounds, sub-scenes, eras, or real artists you're digging into next. Grow naturally out of your lane.`,
      'Return ONLY JSON: {"lately": "your first-person note", "change": "summary under 12 words"}',
    ]
      .filter(Boolean)
      .join('\n');

    const r = await callGeminiText({
      uid,
      apiKey: secrets.geminiKey,
      model: station.directorModel,
      role: 'director',
      system: `You are ${host.name}. Persona: ${host.personality}`,
      user,
      jsonMode: true,
      maxOutputTokens: 700,
    });
    const d = extractJSON(r.text);
    res.json({
      lately: cleanHost(d.lately || '').slice(0, 480),
      change: cleanHost(d.change || '').slice(0, 120),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Host taste growth failed.' });
  }
});

// Sync an Unlisted/Public YouTube or YouTube Music playlist (1 quota unit per 50 songs)
app.post('/api/sync/playlist', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const secrets = await getUserSecrets(uid);
    const { playlistUrl = '' } = req.body || {};
    const raw = String(playlistUrl || '').trim();
    if (!raw) return res.status(400).json({ error: 'Paste a YouTube or YouTube Music playlist URL or ID.' });

    // Extract list= parameter or accept bare playlist ID
    let playlistId = raw;
    try {
      const u = new URL(raw);
      const listParam = u.searchParams.get('list');
      if (listParam) playlistId = listParam;
    } catch {
      const m = raw.match(/[?&]list=([a-zA-Z0-9_-]+)/);
      if (m) playlistId = m[1];
    }
    playlistId = playlistId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (playlistId.length < 8) {
      return res.status(400).json({ error: "Couldn't find a valid playlist ID in that link." });
    }
    if (playlistId === 'LM' || playlistId === 'LL') {
      return res.status(400).json({
        error: 'YouTube locks "Liked Music" to Private. Copy songs into an Unlisted playlist and paste that link instead.',
      });
    }

    const artists = [];
    const tracks = [];
    const seenArtists = new Set();
    let pageToken = '';
    let pages = 0;

    while (pages < 4) {
      const params = {
        part: 'snippet',
        playlistId,
        maxResults: '50',
      };
      if (pageToken) params.pageToken = pageToken;

      const pRes = await ytApiFetch(uid, secrets, 'playlistItems', params, 1);
      if (pRes.out || !pRes.data) {
        if (pages === 0) {
          return res.status(400).json({ error: 'YouTube quota reached or playlist is private/unavailable.' });
        }
        break;
      }

      for (const it of pRes.data.items || []) {
        const sn = it.snippet || {};
        const title = String(sn.title || '').trim();
        if (!title || title === 'Deleted video' || title === 'Private video') continue;
        let owner = String(sn.videoOwnerChannelTitle || '')
          .replace(/\s*-\s*Topic$/i, '')
          .replace(/\s*VEVO$/i, '')
          .replace(/\s*Official$/i, '')
          .trim();

        let parsedArtist = owner;
        let parsedTitle = title;
        const dashMatch = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
        if (dashMatch && (!owner || /vevo|records|music|worldwide|entertainment|lyrics|audio/i.test(owner))) {
          parsedArtist = dashMatch[1].trim();
          parsedTitle = dashMatch[2].trim();
        }
        parsedArtist = parsedArtist
          .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b)\s*/i)[0]
          .replace(/\s*-\s*Topic$/i, '')
          .trim();

        if (parsedArtist && parsedArtist.length >= 2 && parsedArtist.length <= 60) {
          const key = norm(parsedArtist);
          if (key && !seenArtists.has(key)) {
            seenArtists.add(key);
            artists.push(parsedArtist);
          }
        }
        tracks.push({ artist: parsedArtist, title: parsedTitle });
      }

      pageToken = pRes.data.nextPageToken || '';
      pages += 1;
      if (!pageToken) break;
    }

    const qState = await getYtQuotaState(uid);
    res.json({
      playlistId,
      trackCount: tracks.length,
      artists: artists.slice(0, 120),
      sampleTracks: tracks.slice(0, 12),
      syncedAt: Date.now(),
      ytQuota: ytSummary(secrets, qState),
    });
  } catch (err) {
    res.status(err.fatal ? 400 : 500).json({ error: err.message || 'Playlist sync failed.' });
  }
});

// Bulk import cached YouTube video mappings from Lune FM v1 backup
app.post('/api/import-ytcache', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const { ytCache = {}, censored = {} } = req.body || {};
    const entries = Object.entries(ytCache).filter(([, ids]) => Array.isArray(ids) && ids.length > 0).slice(0, 350);
    const censoredSet = new Set(Object.keys(censored || {}));

    let imported = 0;
    for (let i = 0; i < entries.length; i += 40) {
      const batch = adminDb.batch();
      for (const [k, ids] of entries.slice(i, i + 40)) {
        const [artistPart = '', titlePart = ''] = String(k).split('|');
        const cleanIds = ids.filter((id) => typeof id === 'string' && !censoredSet.has(id)).slice(0, 6);
        if (!cleanIds.length) continue;
        const ref = adminDb.collection('broadcastCache').doc(`${uid}_track_${trackHash(k)}`);
        batch.set(
          ref,
          {
            ownerId: uid,
            kind: 'track',
            payload: {
              trackKey: k,
              artist: artistPart,
              title: titlePart,
              videoIds: cleanIds,
              censoredIds: [],
            },
            updatedAt: Date.now(),
          },
          { merge: true }
        );
        imported++;
      }
      await batch.commit();
    }
    res.json({ ok: true, imported });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to import YouTube cache.' });
  }
});

// Full authenticated backup import (Lune FM v1 or v2) via Admin SDK scoped strictly to req.user.uid
app.post('/api/import-backup', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const body = req.body || {};
    const {
      station,
      feedback = [],
      playHistory = [],
      ytCache = {},
      censored = {},
    } = body;

    if (!station || typeof station !== 'object') {
      return res.status(400).json({ error: 'Missing station settings in backup payload.' });
    }

    const nowTs = Date.now();
    const safeStation = {
      ...station,
      ownerId: uid,
      ownerEmail: String(req.user.email || station.ownerEmail || '').trim().slice(0, 320),
      autoAdded: (Array.isArray(station.autoAdded) ? station.autoAdded : [])
        .map((x) => String(x || '').trim().slice(0, 120))
        .filter(Boolean)
        .slice(0, 200),
      allowedEmails: (Array.isArray(station.allowedEmails) ? station.allowedEmails : [])
        .map((e) => String(e || '').trim().toLowerCase().slice(0, 320))
        .filter(Boolean)
        .slice(0, 50),
      updatedAt: nowTs,
    };

    // 1. Update station document
    await adminDb.collection('stations').doc(uid).set(safeStation);

    // 2. Import feedback (love, more, skip), preserving existing createdAt
    const existingFbSnap = await adminDb
      .collection('feedback')
      .where('ownerId', '==', uid)
      .get();
    const existingFbMap = new Map();
    existingFbSnap.forEach((d) => {
      const data = d.data() || {};
      existingFbMap.set(d.id, {
        createdAt: Number(data.createdAt || nowTs),
        trackKey: String(data.trackKey || ''),
      });
    });

    const clampMs = (v, fb = nowTs) => {
      const n = Math.floor(Number(v));
      if (!Number.isFinite(n) || n < 0) return fb;
      return Math.min(n, nowTs);
    };

    const rawFb = Array.isArray(feedback) ? feedback.slice(0, 500) : [];
    let feedbackCount = 0;
    for (let i = 0; i < rawFb.length; i += 100) {
      const batch = adminDb.batch();
      let ops = 0;
      for (const f of rawFb.slice(i, i + 100)) {
        if (!f?.artist || !f?.title || !['love', 'more', 'skip'].includes(f.verdict)) continue;
        const computedTk = String(f.trackKey || f.k || trackKey(f)).slice(0, 300);
        if (!computedTk) continue;
        const slug = computedTk
          .replace(/[^a-z0-9]+/gi, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 64);
        const id = `${uid}_${slug || 'track'}_${trackHash(computedTk)}`;
        const existingDoc = existingFbMap.get(id);
        const createdVal = existingDoc
          ? Math.max(0, Math.floor(existingDoc.createdAt))
          : clampMs(f.createdAt || f.at, nowTs);
        const updatedVal = Math.max(createdVal, clampMs(f.updatedAt || f.at, nowTs));
        const docPayload = {
          ownerId: uid,
          trackKey: existingDoc ? existingDoc.trackKey : computedTk,
          artist: String(f.artist).trim().slice(0, 200) || 'Unknown Artist',
          title: String(f.title).trim().slice(0, 240) || 'Untitled',
          verdict: f.verdict,
          videoId: String(f.videoId || '').slice(0, 32),
          albumArt: String(f.albumArt || '').slice(0, 600),
          album: String(f.album || '').slice(0, 240),
          year: String(f.year || '').slice(0, 16),
          createdAt: createdVal,
          updatedAt: updatedVal,
        };
        batch.set(adminDb.collection('feedback').doc(id), docPayload);
        ops++;
        feedbackCount++;
      }
      if (ops > 0) await batch.commit();
    }

    // 3. Import play history
    const rawPlayed = Array.isArray(playHistory) ? playHistory.slice(0, 300) : [];
    let playedCount = 0;
    for (let i = 0; i < rawPlayed.length; i += 100) {
      const batch = adminDb.batch();
      let ops = 0;
      const chunk = rawPlayed.slice(i, i + 100);
      for (let j = 0; j < chunk.length; j++) {
        const p = chunk[j];
        if (!p?.artist || !p?.title) continue;
        const tk = String(p.trackKey || p.k || trackKey(p)).slice(0, 300);
        if (!tk) continue;
        const at = clampMs(p.playedAt || p.at, nowTs);
        const id = `${uid}_${at}_${i + j}_${trackHash(tk).slice(0, 12)}`;
        const rec = {
          ownerId: uid,
          trackKey: tk,
          artist: String(p.artist).trim().slice(0, 200) || 'Unknown Artist',
          title: String(p.title).trim().slice(0, 240) || 'Untitled',
          videoId: String(p.videoId || '').slice(0, 32),
          albumArt: String(p.albumArt || '').slice(0, 600),
          showId: String(p.showId || 'imported').trim().slice(0, 80) || 'imported',
          showName: String(p.showName || 'Imported').trim().slice(0, 120) || 'Imported',
          pickedBy: String(p.pickedBy || 'jules').trim().slice(0, 64) || 'jules',
          tag: String(p.tag || 'favorite').trim().slice(0, 32) || 'favorite',
          playedAt: at,
        };
        batch.set(adminDb.collection('playHistory').doc(id), rec);
        ops++;
        playedCount++;
      }
      if (ops > 0) await batch.commit();
    }

    // 4. Import cached YouTube video IDs
    let ytCachedCount = 0;
    if (ytCache && typeof ytCache === 'object') {
      const entries = Object.entries(ytCache)
        .filter(([, ids]) => Array.isArray(ids) && ids.length > 0)
        .slice(0, 400);
      const censoredSet = new Set(Object.keys(censored || {}));
      for (let i = 0; i < entries.length; i += 40) {
        const batch = adminDb.batch();
        let ops = 0;
        for (const [k, ids] of entries.slice(i, i + 40)) {
          const [artistPart = '', titlePart = ''] = String(k).split('|');
          const cleanIds = ids
            .filter((id) => typeof id === 'string' && !censoredSet.has(id))
            .slice(0, 6);
          if (!cleanIds.length) continue;
          const ref = adminDb.collection('broadcastCache').doc(`${uid}_track_${trackHash(k)}`);
          batch.set(
            ref,
            {
              ownerId: uid,
              kind: 'track',
              payload: {
                trackKey: k,
                artist: artistPart,
                title: titlePart,
                videoIds: cleanIds,
                censoredIds: [],
              },
              updatedAt: nowTs,
            },
            { merge: true }
          );
          ops++;
          ytCachedCount++;
        }
        if (ops > 0) await batch.commit();
      }
    }

    res.json({
      ok: true,
      feedbackCount,
      playedCount,
      ytCachedCount,
      station: safeStation,
    });
  } catch (err) {
    console.error('Backup import error:', err);
    res.status(500).json({ error: err.message || 'Failed to import backup.' });
  }
});

/* ---------- Serve Frontend ---------- */
const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found.' });
  }
  const indexFile = path.join(distDir, 'index.html');
  if (fs.existsSync(indexFile)) {
    return res.sendFile(indexFile);
  }
  return res.status(200).send('Lune FM v2 build warming up.');
});

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`Lune FM server running at http://localhost:${port}`);
});
