# MyNotTV+

**فیلم و زنجیرە و تەلەفیزیۆنی ڕاستەوخۆ — بۆ گەلی کورد، بەخۆڕایی.**
Free movies, series and live TV. Built for the Kurdish people. No account, no install, no ads.

<p align="center">
  <b>بۆ کوردستان</b> · <b>For Kurdistan</b> · <b>من أجل كردستان</b>
</p>

![MyNotTV+ playing a movie](docs/screen.png)

---

## کوردی (سۆرانی)

ئەم پڕۆژەیە بۆ گەلی کورد دروست کراوە. هەموو شتێک لەسەر کۆمپیوتەری خۆت ڕادەکات،
هیچ هەژمارێک و هیچ دۆخێکی تایبەت پێویست نییە. تەنها ئینتەرنێت پێویستە.

**دەستپێکردن**

1. فایلە ZIPەکە دابگرە و **هەمووی** بکەرەوە (extract to a folder).
2. دوو جار کلیک لە **`Start.bat`** بکە. وێبگەڕ خۆی دەکرێتەوە.
3. پەنجەرە ڕەشەکە مەداخە — کاتێک دایخەیت، پڕۆژەکە دەوەستێت.

**لەسەر تەلەفیزیۆن**

تەلەفیزیۆنەکە و کۆمپیوتەرەکە لە **هەمان وایفای** بن.

1. یەکەم جار **`Allow-Firewall.bat`** بکە (ڕاست کلیک → Run as administrator).
2. **`Start-TV.bat`** بکە؛ ناونیشانێک وەک `http://192.168.1.5:8788/` دەردەکەوێت.
3. لە وێبگەڕی تەلەفیزیۆنەکە ئەو ناونیشانە بنووسە.

**لەسەر مۆبایل** — هەمان ناونیشان لە وێبگەڕی مۆبایل بنووسە، بە هەمان وایفای.

---

## English

Free movies, series and live channels, served from your own PC and opened in whatever
browser the device already has. Nothing to install, no account, no ads, no tracking.

**Quick start (Windows)**

1. Download the ZIP and **extract all of it** to a folder (not inside the ZIP viewer).
2. Double-click **`Start.bat`**. Your browser opens by itself.
3. Leave the black window open — closing it stops the server.

**On a TV**

The TV and the PC must be on the **same Wi-Fi**.

1. Once: run **`Allow-Firewall.bat`** (right-click → Run as administrator).
2. Run **`Start-TV.bat`**; it prints an address like `http://192.168.1.5:8788/`.
3. Type that address into the TV browser.

Smart-TV browsers are old and slow; if the TV struggles, the movie still plays — but a
phone or a PC is the smoother path.

**Why a local server instead of a website?**

- The provider ties a channel session to the IP that asked for the list. Asking from *your*
  PC is what makes the links play from *your* PC; a hosted copy can only ship a stale list.
- Every stream is plain `http://` without CORS, so an https page cannot load it directly.
  The proxy is unavoidable either way — here it costs nothing.

### How it works

```
Start.bat -> node\node.exe server.js -> http://127.0.0.1:8788/ (+ your LAN address)
             |
             +-- site/            the page, /data/*.json, hls.min.js
             +-- /hls  /mp4  /sub  proxy: opens the sealed id, fetches with the app UA
             +-- /img              poster proxy, memory-cached
             +-- /sign             short-lived HMAC ticket (6 h) so shared links expire
             +-- /data/channels.json  self-healing live list, refreshed in the background
```

Every link in `site/data/*.json` is sealed with **AES-256-GCM** (`nonce || ciphertext ||
tag`, base64url). Nothing in those files names a provider host, and a hand-edited token fails
the tag check instead of quietly decrypting into something else.

**Be clear about what sealing does and does not do.** The key is in `urlkey.js`, in this
repo, because a build that decrypts on your own PC has to carry it. So it hides the provider
from the page, from View Source and from a skim of the data files — it is *not* secrecy
against someone who reads the code. Anyone can decrypt the whole catalogue with the key
below, and `lib/live.js` additionally names the provider's API hosts and app constants
(`APP_KEY`/`APP_IV`, and the userId the app issued to the device that pulled the list —
an identifier, not a login: no username, password or payment exists in this project).

```
URL key (public):  5f7aa720705094b10de432429999a13c245c5e6fefe378be86e3add5b9e2f404
provider app key:  9z_z%C*F-JaNdWgU   IV: t2w!W%u&F(J@McWf
```

**Dead channels?** Open <http://127.0.0.1:8788/refresh> in the browser, or just restart —
the list refreshes itself every 20 minutes. If a channel dies mid-match the server
redirects to the fresh link instead of showing an error.

**Movies list a bit old?** The catalogue is a snapshot. Live TV heals itself; the film list
only changes when someone republishes `site/data/movies.json`.

### Tests

With the server running, `node\node.exe test\e2e.mjs` checks the page, the poster proxy, HLS
child rewriting, Range seeking, the signature (unsigned and tampered links must fail) and
that nothing can be read from outside `site/`. All 18 checks pass on a clean extract.

### Privacy and legal

- No analytics, no cookies, no accounts. The PC only talks to the provider and to
  `nodejs.org`-free local files.
- **No video is hosted here.** Each entry is a link the provider publishes; the project only
  decrypts it and proxies the bytes. If a source disappears, its entry dies with it.
- Bundled runtime: Node.js (`node/node.exe`, MIT, licence in `node/LICENSE`).

### Licence

MIT — see `LICENSE`. Do what you like with the code, keep the notice.

---

## العربية

فيلم ومسلسلات وبث مباشر، مجاناً، من جهازك إلى أي متصفح. بلا حساب ولا إعلانات.

١. نزّل ملف ZIP وافتحه كاملاً (استخراج).
٢. انقر مرتين على `Start.bat`.
٣. اترك النافذة السوداء مفتوحة.

للتفزيون: نفس شبكة الواي فاي، شغّل `Allow-Firewall.bat` مرة واحدة كمسؤول، ثم
`Start-TV.bat`، واكتب العنوان الظاهر في متصفح التلفاز.

لا يوجد أي فيديو مستضاف هنا — فقط روابط تُفكّ وتُمرَّر. الترخيص MIT.

---

<p align="center">دروستکراوە بۆ کورد · Made for the Kurdish people</p>
