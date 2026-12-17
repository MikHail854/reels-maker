# Security

What can attack Trip Pack, what stops it, and what must be set up outside the code.
Requirements: `.claude/tasks/prd.md` §3.26.

## The model

The site is static and everything runs in the user's browser. There is no server of ours to break
into, no accounts and no uploads: **a malicious "photo" can only reach the tab of the person who
picked it**. So the real risks are: a file that freezes or crashes the tab, injected code that sends
the user's photos out, a compromised dependency or deploy, and a flood of requests to the site.

## Malicious files

| Attack | Protection | Where |
|---|---|---|
| Script, HTML, SVG or `.exe` renamed to `.jpg` | The format is decided by content, never by name. Without a JPEG/PNG/WebP/HEIF signature the file is excluded and never decoded. File content is never inserted as HTML or run | `media-web/src/ingest.ts`, `imageSize.ts` |
| Valid photo with a script appended or hidden in metadata | The script is inert data here. Exported slides are drawn anew from pixels, so nothing hidden in the original survives | `render-web`, `export-web` |
| Decompression bomb: a few KB that declare gigapixels | Size is read from the header before decoding; over 250 MP is excluded. Also for the embedded thumbnail (4 MP) HEIC grids and tiles. Photos over 64 MP are decoded one at a time per thread. A HEIC whose inner video frame is larger than declared is contained by the libheif worker (wasm memory limit, killed after 60 s) | `pixelLimit.ts`, `imageDecode.ts`, `libheif.ts` |
| Crafted HEIC that loops a parser forever | Our own bounds-checked HEIF parser; the looping HEIF/AVIF parsers of `exifr` are removed | `exifr.ts`, `photoMeta.ts`, `heifMeta.ts` |
| File that makes a decoder hang | Time limits: photo 60 s, libheif 60 s (its worker is killed), HEVC 20 s, video metadata 60 s. The trip continues without that file, poster or fast path | `decodeConstants.ts` |
| Memory corruption in a decoder | Browser codecs run in the browser sandbox; libheif is wasm in a separate worker | — |
| Huge folders and files | 50 MiB per photo, 8 GiB per video (read in slices), 3000 files; metadata reads at most 1 MiB of a photo | `core/src/constants.ts` |
| Trip or file name with path or direction tricks | Names are sanitized: no separators, control or bidi characters, no reserved names | `export-web/src/naming.ts` |

Known limits: a time limit cannot interrupt code that blocks its own thread (metadata is parsed on the
main thread), export decoding has no time limit (the user can cancel it), and a browser cannot cancel a decode it has started, only ignore its result. This is
not an antivirus: originals are never changed, so an infected file stays infected on the user's disk.

## Code injection and data leaks

Response headers (`apps/web/build/securityHeaders.ts`, checked by unit tests and `deployed.spec.ts`):

- **CSP**: scripts only from our origin and no inline scripts, so injected code does not run;
  `connect-src 'self'` also blocks fetch, XHR, WebSocket and beacons to other sites. CSP cannot block
  navigation, so it is a second line, not a reason to trust injected code. `frame-ancestors 'none'` blocks clickjacking.
- **COOP / COEP / CORP**: other sites cannot get a handle on our window or load our files.
- **HSTS**: HTTPS only. **Permissions-Policy**: camera, microphone, location, payment, USB… are off.

## Supply chain

Lockfile with frozen installs; pnpm does not run dependencies' install scripts by default; GitHub
Actions pinned by commit; models verified by SHA-256; fork PRs get no secrets. CI fails on a
high-severity advisory in shipped dependencies (`pnpm audit --prod`), and new versions are
installed only 3 days after publication (`minimumReleaseAge`).

Known gap: the deploy job installs a pinned `wrangler` with npm, but without a lockfile for its own
dependencies, and that job holds the Cloudflare token. Keep the token limited to Pages → Edit.

## DDoS

Static files are served by Cloudflare's network, which absorbs network-level floods itself; there is
no origin server or database to overload. To set up by hand (owner, in the Cloudflare dashboard):

1. 2FA on the Cloudflare and GitHub accounts. This matters most: whoever can deploy can replace the
   site for every user.
2. With a custom domain: *Security → WAF → Rate limiting rules*, e.g. block an IP above ~300
   requests per 10 s (one visit loads under 100 files). During an attack: *Under Attack Mode*.
3. *Notifications* → HTTP DDoS attack alert, if the plan has it.
4. GitHub: protect `main` (pull request + green CI), enable secret scanning and Dependabot alerts.

## Before any server code goes live

`/api/music` (`apps/web/build/tiktok.ts`) exists only in the local dev/preview server and is not part
of the deployed site. It has no rate limit and buffers up to 24 MB per request — **do not expose it as is**.
The Phase 6 backend needs at least:

- rate limits per IP and per account, request body and time limits, a queue with a cap for heavy work;
- uploads: size cap while streaming, type by content, re-encoding in an isolated process with memory
  and CPU limits, random names, storage on a separate domain, `Content-Disposition: attachment`;
- no fetching of user-supplied URLs without an allow-list; secrets only in the environment;
- authorization checked on every object, not only on login.

## Checking parsers

When `exifr`, `mediabunny` or `libheif-js` is updated, run the hostile-file tests
(`pnpm --filter @trip-pack/media-web test`). The first three-minute mutation fuzz of the metadata
parsers (2026-12-17) is what found the endless loop in `exifr`, so repeat one after major updates.
