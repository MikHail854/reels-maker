# Deploy — Cloudflare Pages (task T22)

The app is a static site (`apps/web/dist`). It needs three things from the host:

1. **Cross-origin isolation** — `Cross-Origin-Opener-Policy: same-origin` and
   `Cross-Origin-Embedder-Policy: require-corp` on every response (SharedArrayBuffer → multithreaded
   ONNX Runtime). Without them the app still runs, but embeddings use one thread (≈ 2× slower).
2. **The production CSP** — above all `connect-src 'self'`: it blocks the usage-metrics logger that
   `@mediapipe/tasks-vision` creates (POST to `odml.pa.googleapis.com`). Privacy rule: no request
   leaves the origin.
3. **The model files** (`/models/…`, ≈ 110 MB, git-ignored) in the upload, and no file over
   Cloudflare Pages' **25 MiB per-file limit**.

All three are produced by the build:

| What | Where it comes from |
|---|---|
| `dist/_headers` (COOP/COEP/CORP, CSP, HSTS, `Permissions-Policy`, `nosniff`, `Referrer-Policy`, cache rules) | Generated at build by `staticHostingPlugin()` in `apps/web/build/securityHeaders.ts` — the same `securityHeaders(false)` that `vite preview` sends, so the deployed policy cannot drift from the tested one. Unit test: `apps/web/build/securityHeaders.test.ts`. |
| `dist/models/**` | Copied from `apps/web/public/models/`, installed by `python3 -I tools/ml/install_app_models.py` (pinned URLs, sha256-verified). |
| ≤ 25 MiB per file | The CLIP model (89 MB) is stored as `vision.quantized.onnx.part0..3` (24 MiB parts) by the install script; the loader (`loadModelAsset`, `packages/analysis-web/src/models.ts`) joins the parts into one buffer and verifies the whole-file sha256. The build **fails** if any file in `dist/` exceeds 25 MiB. |

Cache rules (`_headers`): `/assets/*` (content-hashed JS/CSS/wasm, LUTs, geo dataset) — 1 year
`immutable`; `/models/*` — 1 day, then ETag revalidation (no content hash in the paths; the MediaPipe wasm
lives in a versioned folder `/models/mediapipe/wasm-<version>/`, so an npm bump changes its URL; the
large models are also kept in Cache Storage by the loader);
`/` and `/index.html` — `no-cache`.

Cloudflare's own Git build is **not** used: it cannot fetch the git-ignored models. GitHub Actions
builds (models cached between runs) and uploads with `wrangler pages deploy`.

## Pipeline (`.github/workflows/ci.yml`)

| Job | When | What |
|---|---|---|
| `config` | always | Decides whether to deploy: both secrets set and the PR is not from a fork. Otherwise prints a notice and the deploy jobs are skipped (CI stays green). |
| `check` | every PR, push to `main` | `pnpm install --frozen-lockfile`, models (cached, key = hash of `tools/ml/{install_app_models,registry,download_models}.py`), Playwright Chromium, `pnpm lint`, `pnpm typecheck`, `pnpm test` (unit + browser mode), `pnpm build`, `pnpm e2e`. Uploads `dist` as an artifact when deploying. |
| `deploy` | after `check`, gate open | `wrangler pages deploy` of the artifact: branch `main` → production, any other branch → a preview deployment (`https://<hash>.<project>.pages.dev` + branch alias). URL in the job summary. |
| `verify-deploy` | after `deploy` | `DEPLOY_URL=<deployment url> playwright test apps/web/e2e/deployed.spec.ts`: `crossOriginIsolated === true`, CSP/COOP/COEP headers, no request to another origin while loading, model part served ≤ 25 MiB, HTML `no-cache`. |

## One-time setup (repository owner)

1. **Cloudflare account** → *Workers & Pages* → *Create* → *Pages* → **Direct Upload** (not
   "Connect to Git"). Project name: `trip-pack` (or another name — then set the repository variable
   below). Upload anything for the first deployment (e.g. an empty folder with an `index.html`), or
   create it from a terminal: `npx wrangler pages project create trip-pack --production-branch=main`.
2. Project → *Settings* → *Builds & deployments*: production branch **`main`**. Leave *Web Analytics*
   **off** (its beacon is a third-party script; the CSP would block it and the deployed check fails).
3. **API token**: *My Profile* → *API Tokens* → *Create Token* → *Custom token*:
   - Permissions: **Account → Cloudflare Pages → Edit** (nothing else);
   - Account resources: only your account; set a TTL if you want rotation.
4. **Account ID**: *Workers & Pages* overview → right sidebar (*Account ID*).
5. GitHub → repository → *Settings* → *Secrets and variables* → *Actions*:
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`;
   - Variable (optional): `CLOUDFLARE_PAGES_PROJECT` if the project is not called `trip-pack`.
6. Push a branch / open a PR: the `deploy` and `verify-deploy` jobs run and the summary shows the
   preview URL. Merge to `main` for production (`https://trip-pack.pages.dev`).
7. Optional: *Settings* → *Branches* → require the `Lint, typecheck, test, build, e2e` check before
   merging. Optional: protect preview URLs with Cloudflare Access (then `verify-deploy` needs a service
   token — not set up).

## Manual deploy (from a workstation)

```
python -I tools/ml/install_app_models.py     # models into apps/web/public/models (split)
pnpm build                                   # fails if any file > 25 MiB
npx wrangler@4 pages deploy apps/web/dist --project-name=trip-pack --branch=my-preview
```

## Verifying a deployment by hand

- DevTools console on the deployed URL: `crossOriginIsolated` → `true`.
- Network panel, reload: response headers of the document show the CSP, COOP `same-origin`, COEP
  `require-corp`; filter by "-domain:<your host>" (or sort by Domain): no other origin. Run a small trip
  (a few photos) and leave the tab open > 60 s: still nothing else (a blocked MediaPipe logger shows as
  a CSP error in the console at most, never as a sent request).
- Automated: `DEPLOY_URL=https://<deployment>.pages.dev pnpm exec playwright test apps/web/e2e/deployed.spec.ts`.

## Notes

- **libheif (LGPL-3.0):** the HEIC decoder ships today as a hashed Vite chunk
  (`/assets/libheif-bundle-<hash>.js`). Serving it verbatim from an unhashed, versioned URL (to make
  replacement by the user straightforward) is an **open owner decision** — see
  `packages/assets/LICENSES.md`. Nothing in this setup depends on it; if it moves, add a cache rule
  for its path.
- **Model licences:** CLIP ViT-B/32 (MIT, with the model-card caveat recorded in
  `packages/assets/ml/models.md`), MediaPipe face models and wasm (Apache-2.0). CI downloads them
  from the pinned upstream URLs only to build the site; they are never committed.
- **Limits:** Cloudflare Pages allows 20 000 files and 25 MiB per file per deployment; the build has
  ≈ 40 files, the largest ≈ 24 MiB (model parts).
- The `_headers` file is generated — change headers in `apps/web/build/securityHeaders.ts`, never in
  `dist/`.
