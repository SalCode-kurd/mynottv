/**
 * Live channel self-healing.
 *
 * The provider's channel links carry a session id that goes stale. When it does, the
 * endpoint does not return a clean error - it answers HTTP 200 with "Rejected SessionID:
 * 406" in the body, which is why a status check is not enough anywhere in here.
 *
 * Pulling the list again fixes it. And because the provider ties the session to the address
 * that asked, pulling it from THIS PC is exactly right: the link then plays from the same
 * address. (From an edge host it does not - the edge asks from one address and the viewer
 * plays from another - which is why a hosted copy ships a fixed list instead.)
 *
 *   - the channels API is called directly; the reply is obfuscated with the app's own
 *     AES-128-CBC scheme, which is reproduced below
 *   - the result is cached in cache/channels.json so a restart does not pay for it
 *   - every refreshed row is re-sealed with the same AES-256-GCM key, so the shape of
 *     /data/channels.json never changes
 *   - an old -> new token map lets a viewer whose stream dies mid-match be redirected to
 *     the fresh token instead of seeing an error
 */
import { createDecipheriv } from "node:crypto";

const HOSTS = [
  "https://api.appmytv.com",
  "https://androidapi.appmytv.com",
  "https://api.mtvapp.net",
];
const PATHS = [
  "/android/v2/channels/getChannelsDetail_local.php",
  "/android/dev/channels/getChannelsDetail_local.php",
];

// Do NOT rebrand: upstream rejects every User-Agent except this exact one.
const UA = "And$MyTV";
const APPVER = "3.15.1";
// 16-byte app constants, both exactly 16 bytes: AES-128-CBC, PKCS#7.
const APP_KEY = "9z_z%C*F-JaNdWgU";
const APP_IV = "t2w!W%u&F(J@McWf";

// Identity the app minted. Reused so the list matches what was published.
const IDENTITY = {
  uuid: "550e8400-e29b-41d4-a716-446655440000",
  userId: "2508823",
};

export const TTL_MS = 20 * 60 * 1000; // background refresh after this
const HARD_MS = 3 * 60 * 60 * 1000; // never serve older than this

let MEM = null; // { t, rows, map }
let INFLIGHT = null;
let store = null; // { read, write }, injected by the server

/** the server hands over a small file-backed store so the cache survives a restart */
export function useStore(s) {
  store = s;
}

/* ---------------------------------------------------------------- app crypto */

/** the app rotates its AES key by the digit sitting at len//2 of the payload */
function rotateKey(n) {
  return APP_KEY.slice(16 - n) + APP_KEY.slice(0, 16 - n);
}

async function deobfuscate(text) {
  let s = String(text || "").trim();
  if (s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1);
  const mid = Math.floor(s.length / 2);
  const marker = s[mid];
  if (!/^[0-9]$/.test(marker)) throw new Error("no marker digit");
  const n = parseInt(marker, 10);
  const body = (s.slice(0, mid) + s.slice(mid + 1)).replace(/\s+/g, "");

  const raw = Buffer.from(body, "base64");
  const key = Buffer.from(rotateKey(n), "utf8");
  const iv = Buffer.from(APP_IV, "utf8");
  const d = createDecipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([d.update(raw), d.final()]).toString("utf8");
}

/* ------------------------------------------------------------------ upstream */

function clean(u) {
  return String(u || "").replace(/\\\//g, "/").trim();
}

async function postJSON(host, path, body) {
  const res = await fetch(host + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": UA, Accept: "*/*" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const text = await res.text();
  if (!text || text.trimStart().startsWith("<")) return null; // HTML error page
  return text;
}

async function fetchIdentity() {
  const text = await postJSON(HOSTS[0], "/android/v2/users/getUserUUID.php", {
    uuid: "357242052145",
    add_id: "38400000-8cf0-11bd-b23e-10b96e40000d",
    android_id: "9774d56d682e549c",
  });
  if (!text) return null;
  try {
    const j = JSON.parse(text);
    return j && j.uuid && j.userId ? { uuid: j.uuid, userId: String(j.userId) } : null;
  } catch {
    return null;
  }
}

/** -> raw upstream rows, or null. Tries every host/path pair, then a fresh identity. */
async function fetchRawChannels() {
  const ident = IDENTITY;
  for (const host of HOSTS) {
    for (const path of PATHS) {
      let text;
      try {
        text = await postJSON(host, path, {
          appVersion: APPVER,
          deviceType: "Android",
          uuid: ident.uuid,
          userId: ident.userId,
          country: "IQ",
        });
      } catch {
        continue;
      }
      if (!text) continue;
      try {
        const arr = JSON.parse(await deobfuscate(text));
        if (Array.isArray(arr) && arr.length) return arr;
      } catch {
        /* wrong key rotation or not for us - try the next pair */
      }
    }
  }

  const fresh = await fetchIdentity();
  if (fresh && (fresh.uuid !== ident.uuid || fresh.userId !== ident.userId)) {
    IDENTITY.uuid = fresh.uuid;
    IDENTITY.userId = fresh.userId;
    for (const host of HOSTS) {
      let text;
      try {
        text = await postJSON(host, PATHS[0], {
          appVersion: APPVER,
          deviceType: "Android",
          uuid: fresh.uuid,
          userId: fresh.userId,
          country: "IQ",
        });
      } catch {
        continue;
      }
      if (!text) continue;
      try {
        const arr = JSON.parse(await deobfuscate(text));
        if (Array.isArray(arr) && arr.length) return arr;
      } catch {
        /* keep trying */
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------- cache */

async function cacheGet() {
  if (MEM) return MEM;
  if (!store) return null;
  try {
    const j = await store.read();
    if (j && Array.isArray(j.rows)) {
      MEM = j;
      return j;
    }
  } catch {
    /* no cache yet */
  }
  return null;
}

async function cachePut(payload) {
  MEM = payload;
  if (!store) return;
  try {
    await store.write(payload);
  } catch {
    /* a cache write failure only costs a refetch */
  }
}

/* ------------------------------------------------------------------ public */

/**
 * Refresh from upstream.
 *
 * The map cannot be keyed by URL: the provider mints a fresh session id on every request,
 * so the same channel has a different link each time. It is keyed by name + package, which
 * survives a refresh.
 */
export async function refresh(seal) {
  if (INFLIGHT) return INFLIGHT;

  INFLIGHT = (async () => {
    const raw = await fetchRawChannels();
    if (!raw) throw new Error("upstream refused every host");

    const prev = await cacheGet();
    const oldByKey = new Map();
    if (prev && Array.isArray(prev.rows)) {
      for (const r of prev.rows) if (r && r.n && r.s) oldByKey.set(r.n + "\u0000" + (r.p || ""), r.s);
    }

    const rows = [];
    const map = {};
    for (const c of raw) {
      const link = clean(c.link);
      if (!link.startsWith("http")) continue;
      const logo = clean(c.logoV2 || c.fullLogoV2 || "");
      const n = String(c.name || "").trim();
      const p = String(c.package || "").trim();
      const s = seal(link);
      const was = oldByKey.get(n + "\u0000" + p);
      if (was && was !== s) map[was] = s;
      rows.push({ n, p, l: logo.startsWith("http") ? seal(logo) : "", s });
    }
    if (!rows.length) throw new Error("upstream returned no usable rows");

    const payload = { t: Date.now(), rows, map };
    await cachePut(payload);
    return payload;
  })();

  try {
    return await INFLIGHT;
  } finally {
    INFLIGHT = null;
  }
}

/** rows for /data/channels.json: answer at once, heal in the background */
export async function rowsFor(seal) {
  const now = Date.now();
  const fresh = await cacheGet();
  if (fresh && Array.isArray(fresh.rows) && fresh.rows.length) {
    const age = now - (fresh.t || 0);
    if (age > HARD_MS) {
      try {
        return (await refresh(seal)).rows;
      } catch {
        return fresh.rows; // stale beats broken
      }
    }
    if (age > TTL_MS) refresh(seal).catch(() => null);
    return fresh.rows;
  }
  try {
    return (await refresh(seal)).rows;
  } catch {
    return null; // caller falls back to the shipped file
  }
}

/** a viewer hit a token upstream just rejected - hand back its replacement if known */
export async function remapToken(token, seal) {
  const cached = await cacheGet();
  if (cached && cached.map && cached.map[token]) return cached.map[token];
  try {
    const p = await refresh(seal);
    return p.map[token] || null;
  } catch {
    return null;
  }
}

/** does this upstream body look like a rejection rather than a playlist? */
export function looksRejected(text) {
  if (!text) return true;
  const head = text.trimStart().slice(0, 40).toLowerCase();
  if (head.startsWith("#extm3u")) return false;
  if (head.startsWith("<")) return true;
  return (
    head.includes("rejected") ||
    head.includes("sessionid") ||
    head.includes("not allowed") ||
    head.includes("expired") ||
    head.includes("error")
  );
}
