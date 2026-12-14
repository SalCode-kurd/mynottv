/**
 * Sealing, opening and signing.
 *
 * Every link in site/data/*.json is AES-256-GCM: nonce(12) || ciphertext || tag(16),
 * base64url. The key lives in urlkey.js. Publishing the key is unavoidable for a build
 * that people run themselves - what it still buys is that nobody can read a provider host
 * out of the JSON with their eyes, and a hand-edited token fails the tag check instead of
 * quietly decrypting into a different URL.
 *
 * Playable links are also wrapped in a short-lived HMAC ticket, so a copied /mp4 address
 * dies after TTL_SECONDS instead of working for ever. Posters stay unsigned so the browser
 * can cache them.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { URL_KEY_HEX } from "../urlkey.js";

const KEY = Buffer.from(URL_KEY_HEX, "hex");
const TAG = 16;
const IV = 12;
export const TTL_SECONDS = 6 * 3600;

function b64url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s) {
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

/** plain text -> token */
export function seal(text) {
  const iv = randomBytes(IV);
  const c = createCipheriv("aes-256-gcm", KEY, iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return b64url(Buffer.concat([iv, body, c.getAuthTag()]));
}

/** token -> plain text, or null if the tag fails / it is not ours */
export function unseal(token) {
  if (!token || !/^[A-Za-z0-9_\-=]{8,}$/.test(token)) return null;
  let raw;
  try {
    raw = unb64url(token);
  } catch {
    return null;
  }
  if (raw.length < IV + TAG + 1) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", KEY, raw.subarray(0, IV));
    d.setAuthTag(raw.subarray(-TAG));
    return Buffer.concat([d.update(raw.subarray(IV, -TAG)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function mac(text) {
  return b64url(createHmac("sha256", KEY).update(text).digest()).slice(0, 22);
}

/** "/mp4?s=..." -> same path plus &e=<expiry>&sig=<hmac> */
export function signPath(p, ttl = TTL_SECONDS) {
  const e = Math.floor(Date.now() / 1000) + ttl;
  return `${p}${p.includes("?") ? "&" : "?"}e=${e}&sig=${mac(p + "." + e)}`;
}

/** true when the request carries a valid, unexpired signature */
export function checkSig(url) {
  const e = url.searchParams.get("e");
  const sig = url.searchParams.get("sig");
  if (!e || !sig) return false;
  const exp = parseInt(e, 10);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const want = mac(url.pathname + "?s=" + (url.searchParams.get("s") || "") + "." + e);
  if (want.length !== sig.length) return false;
  return timingSafeEqual(Buffer.from(want), Buffer.from(sig));
}
