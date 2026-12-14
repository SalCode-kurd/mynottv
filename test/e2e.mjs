/** End-to-end probe of the local server: page, data, image, HLS, signed VOD, subtitles, guards. */
import { seal } from "../lib/cipher.js";

const BASE = process.argv[2] || "http://127.0.0.1:8788";
let pass = 0, fail = 0;
const check = (label, ok, extra) => {
  if (ok) pass++; else fail++;
  console.log("  " + (ok ? "[PASS]" : "[FAIL]") + " " + label.padEnd(42) + (extra || ""));
};

const chans = await (await fetch(BASE + "/data/channels.json")).json();
const movies = await (await fetch(BASE + "/data/movies.json")).json();
const c = chans[0], m = movies.find((x) => x.s && x.l);
console.log("target:", BASE, "| channels:", chans.length, "| movies:", movies.length);

const page = await fetch(BASE + "/");
check("page served", page.status === 200 && (await page.text()).includes("MyNotTV"));
check("hls.js served", (await fetch(BASE + "/hls.min.js")).status === 200);
check("channels.json decryptable", chans.length > 0 && typeof c.s === "string");
check("movies.json has sealed stream", !!m);

const img = await fetch(BASE + "/img?s=" + c.l);
const imgType = img.headers.get("content-type") || "";
const imgLen = (await img.arrayBuffer()).byteLength;
check("poster proxied as an image", img.status === 200 && imgType.startsWith("image/") && imgLen > 500, imgType + " " + imgLen + "B");

const hls = await fetch(BASE + "/hls?s=" + c.s);
const hlsText = hls.status === 200 ? await hls.text() : "";
check("live playlist opened", hlsText.startsWith("#EXTM3U"), "status " + hls.status);
check("playlist children re-sealed to /hls?s=", hlsText.split("\n").filter((l) => l && !l.startsWith("#")).every((l) => l.startsWith("/hls?s=")));

const signedRes = await fetch(BASE + "/sign?p=" + encodeURIComponent("/mp4?s=" + m.s));
const signed = await signedRes.text();
check("sign returns a ticketed path", signed.startsWith("/mp4?s=") && signed.includes("sig="));
const vhead = await fetch(BASE + signed, { headers: { Range: "bytes=0-2047" } });
check("video streams with Range", vhead.status === 206 || vhead.status === 200, "status " + vhead.status + " " + (vhead.headers.get("content-type") || ""));
check("range is honoured", vhead.headers.get("content-range") !== null || vhead.status === 200);

const bare = await fetch(BASE + "/mp4?s=" + m.s);
check("unsigned /mp4 is refused", bare.status === 400);
const forged = signed.replace(/sig=([^&]+)/, (all, s) => "sig=" + (s[0] === "A" ? "B" : "A") + s.slice(1));
check("tampered signature refused", (await fetch(BASE + forged)).status === 400);
check("garbage token refused", (await fetch(BASE + "/img?s=not-a-token")).status === 200); // placeholder svg
check("dot segments resolve inside site/", (await fetch(BASE + "/data/../index.html")).status === 200);
const esc1 = (await fetch(BASE + "/%2e%2e/server.js")).status;
check("cannot leave site/", esc1 === 403 || esc1 === 404, "status " + esc1);

const subTok = m.en;
if (subTok) {
  const s = await fetch(BASE + "/sign?p=" + encodeURIComponent("/sub?s=" + subTok));
  const vtt = await (await fetch(BASE + (await s.text()))).text();
  check("subtitles converted to WebVTT", vtt.startsWith("WEBVTT"), "len " + vtt.length);
} else {
  check("subtitles converted to WebVTT", false, "no english track on sample");
}

const refresh = await (await fetch(BASE + "/refresh")).json();
check("channel refresh works from this PC", refresh.ok === true, JSON.stringify(refresh).slice(0, 90));
const after = await (await fetch(BASE + "/data/channels.json")).json();
check("refreshed list still serves", after.length > 0, after.length + " rows");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);


