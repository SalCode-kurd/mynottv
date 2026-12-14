/**
 * MyNotTV+ local server.
 *
 * Runs on the viewer's own PC and serves the page on the LAN, so a phone, a tablet or a
 * smart-TV browser can open the same thing. That is the whole reason this exists instead of
 * just publishing a website:
 *
 *   - the provider ties a channel session to the address that asked for the list. Asking
 *     from this PC makes the links work from this PC. A hosted copy cannot do that.
 *   - every stream is plain http:// with no CORS, so an https page cannot load it - the
 *     proxy is unavoidable either way, and here it costs nothing.
 *   - the provider blocks bare IP hosts from an edge runtime (403 code 1003) and needs an
 *     sslip.io rewrite. Node has no such rule, so the rewrite disappears.
 *
 * Routes
 *   /                 site/  (index.html, /data/*.json, hls.min.js)
 *   /hls?s=           HLS: open the sealed id, fetch with the app UA, re-seal children
 *   /mp4?s=&e=&sig=   video: stream through, forward Range so seeking works
 *   /sub?s=&e=&sig=   subtitles: SubRip -> WebVTT
 *   /img?s=           posters and logos, memory-cached
 *   /sign?p=          mint a short-lived signed link
 *   /data/channels.json  self-healing channel list, falls back to the shipped file
 *   /refresh          force a channel refresh (open it in a browser to repair a dead list)
 */
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { createReadStream } from "node:fs";
import { stat, readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { exec } from "node:child_process";
import { seal, unseal, signPath, checkSig } from "./lib/cipher.js";
import { rowsFor, refresh, remapToken, looksRejected, useStore } from "./lib/live.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(HERE, "site");
const CACHE = path.join(HERE, "cache");
const CACHE_FILE = path.join(CACHE, "channels.json");

/** same string the app sends. Upstream rejects every other User-Agent - protocol, not brand */
const UA = "And$MyTV";
const START_PORT = Number(process.env.PORT || 8788);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Range, Content-Type",
  "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".m3u": "audio/x-mpegurl",
};

/* ------------------------------------------------------------- target guard */

/* A valid tag proves we sealed it, not that the target is safe. Keep it to a plain http
 * host: no credentials, no localhost, no private or link-local range. Same rules as the
 * hosted build, minus the sslip.io rewrite Node does not need. */
function isPublicUrl(u) {
  if (!/^https?:\/\/[^\s]+$/i.test(u)) return false;
  let h;
  try {
    h = new URL(u);
  } catch {
    return false;
  }
  if (h.username || h.password) return false;
  if (h.hostname.startsWith("[")) return false; // no IPv6 literals
  const host = h.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const p = host.split(".").map(Number);
    if (p.some((n) => n > 255)) return false;
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return false;
    if (p[0] === 169 && p[1] === 254) return false;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
    if (p[0] === 192 && p[1] === 168) return false;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;
    return true;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) return false;
  return true;
}

/**
 * One request, with the lenient HTTP parser.
 *
 * `fetch` (undici) rejects these origins: they answer with BOTH Content-Length and
 * Transfer-Encoding: chunked, which is invalid HTTP/1.1 but every browser accepts. Node's
 * own client takes it with insecureHTTPParser, so the proxy uses that instead of fetch.
 */
function requestOnce(url, headers) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return resolve({ error: "bad url" });
    }
    const mod = u.protocol === "https:" ? https : http;
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const req = mod.request(
      u,
      { method: "GET", headers, insecureHTTPParser: true, agent: false },
      (res) => {
        const h = Object.create(null);
        const raw = res.rawHeaders;
        for (let i = 0; i < raw.length; i += 2) h[raw[i].toLowerCase()] = raw[i + 1];
        finish({ status: res.statusCode | 0, headers: h, stream: res });
      }
    );
    req.setTimeout(20000, () => req.destroy(new Error("timeout")));
    req.on("error", () => finish({ error: "unreachable" }));
    req.end();
  });
}

/** request that cannot be walked somewhere private by a redirect */
async function fetchPublic(target, headers, maxHops = 4) {
  let url = target;
  for (let hop = 0; hop <= maxHops; hop++) {
    if (!isPublicUrl(url)) return { error: "blocked" };
    const got = await requestOnce(url, headers);
    if (got.error) return got;
    if (got.status >= 300 && got.status < 400) {
      const loc = got.headers.location;
      got.stream.resume();
      if (!loc) return { error: "bad redirect" };
      try {
        url = new URL(loc, url).href;
      } catch {
        return { error: "bad redirect" };
      }
      continue;
    }
    return { ...got, url };
  }
  return { error: "too many redirects" };
}

/** whole body of an upstream response as a Buffer */
async function bodyOf(upstream) {
  const chunks = [];
  for await (const c of upstream.stream) chunks.push(c);
  return Buffer.concat(chunks);
}

/** the proxies accept only a sealed, and for video/subtitles also signed, ?s= */
function targetOf(url, requireSig = true) {
  const s = url.searchParams.get("s");
  if (!s) return null;
  if (requireSig && !checkSig(url)) return null;
  const t = unseal(s);
  return t && isPublicUrl(t) ? t : null;
}

/* ------------------------------------------------------------------ helpers */

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, { ...CORS, "Content-Length": buf.length, ...headers });
  res.end(buf);
}

function srtToVtt(text) {
  let t = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  t = t.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  t = t.replace(/^[ \t]*\d+[ \t]*\n(?=\d{2}:\d{2}:\d{2}\.)/gm, "");
  t = t.trim();
  return t.startsWith("WEBVTT") ? t : "WEBVTT\n\n" + t + "\n";
}

/* posters repeat constantly; a small LRU keeps the grid from refetching 900 upstream images */
const IMG_MAX = 400;
const IMG = new Map();
function imgGet(k) {
  const v = IMG.get(k);
  if (v) {
    IMG.delete(k);
    IMG.set(k, v);
  }
  return v;
}
function imgPut(k, v) {
  IMG.set(k, v);
  if (IMG.size > IMG_MAX) IMG.delete(IMG.keys().next().value);
}

/* ------------------------------------------------------------------- routes */

async function proxyHls(req, res) {
  const url = new URL(req.url, "http://x");
  const target = targetOf(url, false); // live links stay unsigned: they run for days
  if (!target) return send(res, 400, "bad target");

  const headers = { "User-Agent": UA, Accept: "*/*" };
  if (req.headers.range) headers.Range = req.headers.range;

  const got = await fetchPublic(target, headers);
  if (got.error) return send(res, 502, "upstream " + got.error);

  const upstream = got;
  const finalUrl = got.url;
  const ct = (upstream.headers["content-type"] || "").toLowerCase();
  const isPlaylist =
    finalUrl.toLowerCase().includes(".m3u8") || ct.includes("mpegurl") || ct.includes("m3u8");

  if (!isPlaylist) {
    const out = { ...CORS, "Content-Type": upstream.headers["content-type"] || "application/octet-stream", "Cache-Control": "no-store" };
    for (const [h, name] of [["content-length", "Content-Length"], ["content-range", "Content-Range"], ["accept-ranges", "Accept-Ranges"]]) {
      const v = upstream.headers[h];
      if (v) out[name] = v;
    }
    res.writeHead(upstream.status, out);
    for await (const chunk of upstream.stream) res.write(chunk);
    return res.end();
  }

  const text = (await bodyOf(upstream)).toString("utf8");

  if (!text.trimStart().startsWith("#EXTM3U")) {
    /* a stale session comes back as 200 with "Rejected SessionID: 406" in the body, so the
     * status cannot be trusted. Pull a fresh list and, if it knows the replacement, send
     * the viewer there so playback continues instead of dying. */
    if (looksRejected(text)) {
      const tok = url.searchParams.get("s");
      if (url.searchParams.get("r") !== "1") {
        const fresh = await remapToken(tok, seal);
        if (fresh && fresh !== tok) {
          res.writeHead(307, { ...CORS, Location: "/hls?s=" + encodeURIComponent(fresh) + "&r=1" });
          return res.end();
        }
      }
      return send(res, 503, "upstream rejected this stream", { "Retry-After": "30" });
    }
    return send(res, upstream.status, text, { "Content-Type": "text/plain; charset=utf-8" });
  }

  /* children are re-sealed against the URL the playlist ACTUALLY came from, so a redirect
   * on the master playlist cannot point them at the wrong host */
  const base = new URL(finalUrl);
  const out = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) {
      out.push(line);
      continue;
    }
    if (t.startsWith("#")) {
      let replaced = line;
      const re = /URI="([^"]+)"/g;
      let m;
      while ((m = re.exec(line))) {
        replaced = replaced.replace(m[0], `URI="/hls?s=${seal(new URL(m[1], base).href)}"`);
      }
      out.push(replaced);
      continue;
    }
    out.push("/hls?s=" + seal(new URL(t, base).href));
  }
  send(res, 200, out.join("\n") + "\n", {
    "Content-Type": "application/vnd.apple.mpegurl",
    "Cache-Control": "no-store",
  });
}

async function proxyMedia(req, res) {
  const url = new URL(req.url, "http://x");
  const target = targetOf(url);
  if (!target) return send(res, 400, "bad target");

  const headers = { "User-Agent": UA, Accept: "*/*" };
  if (req.headers.range) headers.Range = req.headers.range;

  const got = await fetchPublic(target, headers);
  if (got.error) return send(res, 502, "upstream " + got.error);

  const upstream = got;
  const out = { ...CORS, "Content-Type": upstream.headers["content-type"] || "video/mp4", "Cache-Control": "no-store" };
  for (const [h, name] of [["content-length", "Content-Length"], ["content-range", "Content-Range"], ["accept-ranges", "Accept-Ranges"]]) {
    const v = upstream.headers[h];
    if (v) out[name] = v;
  }
  res.writeHead(upstream.status, out);
  for await (const chunk of upstream.stream) res.write(chunk);
  res.end();
}

async function proxySub(req, res) {
  const url = new URL(req.url, "http://x");
  const target = targetOf(url);
  if (!target) return send(res, 400, "bad target");
  const got = await fetchPublic(target, { "User-Agent": UA });
  if (!got.stream || got.status < 200 || got.status >= 300) return send(res, 502, "upstream error");
  send(res, 200, srtToVtt((await bodyOf(got)).toString("utf8")), {
    "Content-Type": "text/vtt; charset=utf-8",
    "Cache-Control": "no-store",
  });
}

async function proxyImage(req, res) {
  const url = new URL(req.url, "http://x");
  const target = targetOf(url, false);
  if (!target) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"><rect width="2" height="3" fill="#151a24"/></svg>';
    return send(res, 200, svg, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" });
  }
  const hit = imgGet(target);
  if (hit) {
    return send(res, 200, hit.body, {
      "Content-Type": hit.type,
      "Cache-Control": "public, max-age=31536000, immutable",
    });
  }
  const got = await fetchPublic(target, { "User-Agent": UA, Accept: "image/*,*/*" });
  if (!got.stream || got.status < 200 || got.status >= 300) return send(res, 502, "");
  const type = got.headers["content-type"] || "image/png";
  const body = await bodyOf(got);
  imgPut(target, { type, body });
  send(res, 200, body, { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable" });
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.join(SITE, path.normalize(rel).replace(/^([/\\])+/, ""));
  if (!file.startsWith(SITE)) return send(res, 403, "forbidden");
  if (path.basename(file).startsWith(".")) return send(res, 404, "not found");

  let st;
  try {
    st = await stat(file);
  } catch {
    return send(res, 404, "not found");
  }
  if (st.isDirectory()) {
    res.writeHead(302, { Location: rel.replace(/\/?$/, "/") });
    return res.end();
  }

  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  const isData = rel.startsWith("/data/");
  const cache = ext === ".html" ? "no-store" : isData ? (rel.startsWith("/data/eps/") ? "public, max-age=86400" : "public, max-age=3600") : "public, max-age=86400";

  res.writeHead(200, {
    ...CORS,
    "Content-Type": type,
    "Content-Length": st.size,
    "Cache-Control": cache,
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}

/* -------------------------------------------------------------------- main */

async function route(req, res) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    return res.end();
  }

  const url = new URL(req.url, "http://x");
  const p = url.pathname;

  if (p === "/data/channels.json") {
    const rows = await rowsFor(seal);
    if (rows && rows.length) {
      return send(res, 200, JSON.stringify(rows), {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=300",
      });
    }
    return serveStatic(req, res, p); // cold cache and upstream down: shipped file wins
  }

  if (p === "/refresh") {
    try {
      const out = await refresh(seal);
      return send(res, 200, JSON.stringify({ ok: true, channels: out.rows.length, remapped: Object.keys(out.map).length }), {
        "Content-Type": "application/json",
      });
    } catch (e) {
      return send(res, 502, JSON.stringify({ ok: false, error: String(e.message || e) }), {
        "Content-Type": "application/json",
      });
    }
  }

  if (p === "/sign") {
    const target = url.searchParams.get("p") || "";
    if (!/^\/(mp4|sub)\?s=[A-Za-z0-9_\-=]+$/.test(target)) return send(res, 400, "bad path");
    return send(res, 200, signPath(target), {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });
  }

  if (p === "/hls") return proxyHls(req, res);
  if (p === "/mp4") return proxyMedia(req, res);
  if (p === "/sub") return proxySub(req, res);
  if (p === "/img") return proxyImage(req, res);

  return serveStatic(req, res, p);
}

/* ------------------------------------------------------------------- boot */

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === "IPv4" && !a.internal) out.push({ name, address: a.address });
    }
  }
  return out;
}

async function main() {
  await mkdir(CACHE, { recursive: true }).catch(() => {});
  useStore({
    read: async () => JSON.parse(await readFile(CACHE_FILE, "utf8")),
    write: async (payload) => writeFile(CACHE_FILE, JSON.stringify(payload)),
  });

  const server = http.createServer((req, res) => {
    route(req, res).catch((e) => {
      if (!res.headersSent) send(res, 500, "server error");
      else res.end();
      if (process.env.DEBUG) console.error(e);
    });
  });

  let port = START_PORT;
  for (let i = 0; i < 20; i++, port++) {
    try {
      await new Promise((ok, no) => {
        server.once("error", no);
        server.listen(port, "0.0.0.0", ok);
      });
      break;
    } catch (e) {
      if (e.code !== "EADDRINUSE") throw e;
    }
  }

  const local = `http://127.0.0.1:${port}/`;
  console.log("");
  console.log("  MyNotTV+ is running - Ø¨Û† Ú©ÙˆØ±Ø¯Ø³ØªØ§Ù†");
  console.log("  " + "-".repeat(46));
  console.log("  This PC :  " + local);
  const lan = lanAddresses();
  for (const a of lan) console.log("  TV / phone on the same Wi-Fi:  http://" + a.address + ":" + port + "/");
  if (!lan.length) console.log("  (no LAN address found - connect to Wi-Fi for TV use)");
  console.log("  " + "-".repeat(46));
  console.log("  Keep this window open. Close it to stop.");
  console.log("  If Windows asks about the firewall, allow private networks.");
  console.log("");

  // warm the channel list in the background, without delaying the first page
  setTimeout(() => refresh(seal).catch(() => null), 1500);

  if (process.argv.includes("--open")) {
    const cmd = process.platform === "win32" ? `start "" "${local}"` : `open "${local}"`;
    exec(cmd, () => {});
  }
}

main();

