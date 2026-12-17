# analysis-web test media

| File | Content | Origin / licence |
|---|---|---|
| `quad64.heic` | 64×64 HEVC still, quadrants red/green/blue/white, no thumbnail | Built with `buildHeif` from `packages/media-web/test/fixtures/heif.ts` (`HEVC_STREAMS.quad64`); own work, CC0-1.0 |
| `grid-thumb.heic` | 256×192 primary (3×4 grid of red 64 px tiles) + 192×144 quad thumbnail item | Same builder (`red64` tiles, `quad192x144` thumbnail); own work, CC0-1.0 |

Used by `decodeWorker.browser.test.ts` (prd 3.25.5). The HEVC streams are the T8 synthetic
pictures (see `packages/assets/LICENSES.md`).
