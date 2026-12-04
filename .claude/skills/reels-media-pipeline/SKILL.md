---
name: reels-media-pipeline
description: Domain knowledge and pitfalls for in-browser media processing in reels-maker (Trip Pack) — large photo sets, EXIF/GPS/time, embedded thumbnails, HEIC, orientation, JPEG encode, ZIP and directory export, IndexedDB cache, embeddings/zero-shot preprocessing; WebCodecs decode/encode, mediabunny demux/mux, VideoFrame lifecycle and backpressure, rotation, VFR, HDR (PQ/HLG) tone mapping, WebGL2 compositing and 3D LUTs, audio mixing and AAC encoding, ML in workers (MediaPipe, ONNX Runtime Web), browser capability quirks. Load before writing or reviewing code in media-web, analysis-web, render-web, export-web, audio-web or the spikes.
---

# Trip Pack / Reels — Media Pipeline Knowledge

Use with `reels-conventions`. When a fact below conflicts with what you observe in a real browser, trust the
browser, record it in `docs/spikes/*.md`, and update this skill.
§0 covers photos, large sets and export (MVP-1). §1–§5 cover video and audio (video posters in MVP-1, everything else in MVP-2).
§6–§8 apply to both.

## 0. Photos, large sets, export (MVP-1)

- **Never hold many decoded images.** 3000 photos × 12 MP RGBA ≈ 144 GB. Decode one at a time per worker, downscale immediately,
  `bitmap.close()`, and keep only features (≈ 3–5 KB per item incl. embedding).
- **Tier-1 input = embedded thumbnail** when possible: `exifr.thumbnail(file)` gives the EXIF JPEG thumbnail (often 160×120,
  sometimes larger). HEIC also stores a thumbnail item. Check the size (≥ 160 px long side), decode it with `createImageBitmap(blob)`.
  Thumbnail orientation follows the main image's EXIF `Orientation`, so apply it yourself if the thumbnail is not pre-rotated (verify in T2).
- **Downscaled decode:** `createImageBitmap(file, { resizeWidth, resizeQuality: 'medium', imageOrientation: 'from-image' })`.
  The browser may still decode at full size internally, so measure it. Pass only one of resizeWidth/resizeHeight to keep the aspect ratio.
- **Orientation:** EXIF `Orientation` 1–8. `imageOrientation: 'from-image'` applies it, so never rotate again afterwards.
  Width/height in `MediaItem` are after orientation.
- **HEIC/HEIF:** Safari decodes it natively (`createImageBitmap` works). Chrome/Firefox usually do not: use libheif-js in a worker,
  loaded lazily from our origin. Detect support by trying to decode a tiny embedded HEIC sample once at startup, not by sniffing the UA.
- **HDR photos:** iPhone HEIC and Ultra HDR JPEG carry gain maps. We use the SDR base image and ignore the gain map.
- **EXIF time:** `DateTimeOriginal` is local wall time without a zone. `OffsetTimeOriginal` (if present) gives the offset.
  Store UTC epoch + `tzOffsetMin`. Day boundaries use local wall time. Cameras with wrong clocks are a known risk; per-device offset correction is out of scope for MVP-1.
- **GPS:** exifr `gps` gives `{ latitude, longitude }`. Videos: QuickTime `©xyz` / `com.apple.quicktime.location.ISO6709` and Android `location` atoms. Read them via mediabunny metadata, and if it does not expose them, parse the ISO 6709 string.
- **Partial hash for exact duplicates:** `file.slice(0, 65536)` and `file.slice(size − 65536)` → `crypto.subtle.digest('SHA-256')`.
- **Folder picking:** `<input type="file" webkitdirectory multiple>` gives `webkitRelativePath`. For drag&drop, use `DataTransferItem.webkitGetAsEntry()`
  and walk directories recursively with `readEntries()`, which returns results in batches, so call it until it returns an empty array.
- **JPEG encode:** `OffscreenCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })`. Canvas output has no EXIF, which is what we want (no GPS leaks).
  Draw in sRGB and keep the WebGL context `colorSpace` as `srgb`.
- **Blur background (fit mode):** separable Gaussian in 2 passes at half resolution, then upscale. σ = 40 px at 1080 width; darken by 30%.
- **ZIP:** `client-zip` `downloadZip(asyncIterableOfFiles)` returns a streaming `Response`. Collect it into a Blob for download, or pipe it into a
  `FileSystemWritableFileStream`. JPEGs are already compressed, so store them without compression.
- **Directory export:** `showDirectoryPicker({ mode: 'readwrite' })` exists only in Chromium. Copy originals with `file.stream().pipeTo(writable)`.
  Handle `NotAllowedError` (permission) and `AbortError` (the user cancelled the dialog → `E_CANCELLED`).
- **IndexedDB:** store `Float32Array` and `bigint` directly (structured clone supports both). Wrap writes in batches (≈ 100 items per transaction).
  Catch `QuotaExceededError` → `E_STORAGE_QUOTA`. Call `navigator.storage.persist()` once to reduce eviction.
- **Embeddings:** L2-normalize, so cosine = dot product. A 512-d float32 is 2 KB. Zero-shot = `softmax(100 · E_img · E_textᵀ)`
  with the text matrix from `prompts.json`. Use the same preprocessing as the model (resize/center-crop 224, mean/std): a mismatch silently ruins quality,
  so verify against the Python reference.

## 1. Decoding (media-web/frameSource, render-web/sourceReader)

- Demux with **mediabunny** (`Input` + `BlobSource` over the `File`) — streaming, no full read into memory.
  Get the track's `decoderConfig`, rotation, duration, color space (`primaries`, `transfer`, `matrix`) from it.
- Always check `VideoDecoder.isConfigSupported(config)` before decoding; unsupported → `E_UNSUPPORTED_CODEC` for that file.
  Typical: HEVC (`hvc1`/`hev1`) depends on the OS and hardware (Chrome on Windows without the HEVC extension / Firefox → often no).
- Seeking: decode starts from the **keyframe ≤ target time**; drop frames with `timestamp < target`. Timestamps are in **microseconds**.
- Backpressure: `if (decoder.decodeQueueSize > 4) await new Promise(r => decoder.addEventListener('dequeue', r, { once: true }))`.
- **Close every `VideoFrame`** as soon as it is consumed (`frame.close()` in `finally`). Leaked frames stall the decoder
  (the GPU frame pool runs out) — symptom: decoding silently stops after N frames.
- `flush()` at the end of a range; `reset()` before seeking to a new range; `close()` when done or on abort.
- Analysis resolution: draw the frame to an `OffscreenCanvas` at short side 256 px (`drawImage(frame, ...)`, then `getImageData`).
  `VideoFrame.copyTo` gives native YUV — use it only if you need luma without RGB conversion.
- **Rotation:** phone videos store rotation (90/180/270) in metadata, not in pixels. Apply it when drawing (canvas transform / UV rotation in the shader);
  report `width/height` after rotation. Photos: EXIF orientation (modern `createImageBitmap` applies it with `imageOrientation: 'from-image'`).
- **VFR:** phone video has a variable frame rate. Never assume `frameIndex = t * fps`; always use timestamps. The output is CFR 30 fps:
  for output time t take the latest source frame with `timestamp <= t`.
- Photos: `createImageBitmap(file, { imageOrientation: 'from-image' })`; HEIC/HEIF via libheif-js in a worker → `ImageBitmap`.

## 2. Color and HDR

- iPhone HDR video = HEVC 10-bit, transfer **HLG** (`arib-std-b67`) or **PQ** (`smpte2084`, Dolby Vision profile 8.4 base layer is HLG-compatible), primaries BT.2020.
- Whether a browser tone-maps an HDR `VideoFrame` to SDR when drawing into a WebGL texture is browser-dependent — spike T2 decides.
  If not: in the shader, (1) linearize (HLG inverse OETF / PQ EOTF), (2) BT.2020 → BT.709 primaries matrix, (3) BT.2390 EETF tone curve to ~100–203 nits SDR, (4) BT.709 OETF. Flag per shot: `color.hdrToneMap`.
- Order of color ops in the compositor: **tone map → white balance gain → exposure gain → 3D LUT (mixed by intensity)**. Gains are applied in linear light or consistently in gamma space — pick one, document it, keep preview == export.
- 3D LUT: parse `.cube` (`LUT_3D_SIZE 33`, optional `DOMAIN_MIN/MAX`), upload as `TEXTURE_3D` `RGB16F`/`RGBA8`, `LINEAR` filtering,
  sample at `(c * (N-1) + 0.5) / N` to avoid edge bias.
- Output: BT.709 SDR, limited range is handled by the encoder; set `colorSpace` in the encoder config to bt709 if supported.

## 3. WebGL2 compositor (render-web/gl)

- One compositor for preview (540×960) and export (1080×1920). The only difference is the viewport size. Never fork logic.
- Upload frames with `gl.texImage2D(..., videoFrame)` (works for `VideoFrame`, `ImageBitmap`); reuse textures (`texSubImage2D` when size matches).
- Crop/Ken Burns = UV rect transform in the vertex shader; rotation is part of the same transform.
- Transitions are rendered by drawing both shots into FBOs and mixing in a transition shader with progress `p ∈ [0,1]`.
- Handle `webglcontextlost`: recreate resources; in export, fail with `E_EXPORT_FAILED` if the context is lost twice.
- Read back for encoding: `new VideoFrame(canvas, { timestamp })` from an `OffscreenCanvas` — no `readPixels`.

## 4. Encoding and muxing (render-web/exporter)

- Video: `VideoEncoder` with `{ codec: 'avc1.640028', width: 1080, height: 1920, framerate: 30, bitrate: 10_000_000, bitrateMode: 'variable', latencyMode: 'quality', avc: { format: 'avc' } }`. Check `isConfigSupported`; fallback codec string `avc1.4d0028` (Main).
  Keyframe every 2 s: `encoder.encode(frame, { keyFrame: i % 60 === 0 })`.
- Timestamps: `i * 1_000_000 / 30` µs exactly (integer rounding consistent), duration `1_000_000 / 30`.
- Backpressure on the encoder too: `encodeQueueSize > 8` → wait for `dequeue`.
- Audio: `AudioEncoder` `{ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192_000 }`. Support varies by browser — spike T2 records it.
  Feed `AudioData` chunks of 1024 frames from the rendered `AudioBuffer` (planar f32).
- Mux with mediabunny `Output` + `Mp4OutputFormat({ fastStart: 'in-memory' })` + `BufferTarget` (or `StreamTarget` for large outputs); add the video and audio tracks, add encoded chunks with their metadata (`decoderConfig` from the first chunk's metadata).
- Exact duration: number of output frames = `round(edl.durationSec * 30)`; the audio is cut to the same length.

## 5. Audio (audio-web)

- Own track: `AudioContext.decodeAudioData(arrayBuffer)` — OK for audio files (small). Large/unsupported → `E_AUDIO_DECODE_FAILED`.
- Beat detection: `web-audio-beat-detector` `guess(audioBuffer)` → `{ bpm, offset }`; grid `offset + k * 60 / bpm`. Validate bpm in [60, 200]; fold out-of-range by ×2/÷2.
- RMS envelope: 1 s windows over the mono mix (done in a worker or in chunks to keep the UI responsive).
- Mix: `OfflineAudioContext(2, sampleRate * durationSec, 48000)`; `source.start(0, offsetSec)`; gain automation for fades (`linearRampToValueAtTime`). Resampling is done by the context.
- Preview: the `AudioContext.currentTime` is the master clock; video frames follow it.

## 6. ML in the browser (analysis-web)

- MediaPipe Tasks Vision (`FaceLandmarker`, `outputFaceBlendshapes: true`, `runningMode: 'IMAGE'` for sampled frames) in a **worker**,
  WASM files and `.task` model served from our origin (`/models/`, cached). GPU delegate if available, CPU fallback.
- Feed it `ImageBitmap`/`ImageData` at the analysis resolution (it resizes internally anyway).
- Blendshape names: `mouthSmileLeft`, `mouthSmileRight`, `eyeBlinkLeft`, `eyeBlinkRight`.
- ONNX Runtime Web (Phase 0 spike, Phase 2): `executionProviders: ['webgpu', 'wasm']`; multi-threaded WASM needs cross-origin isolation (COOP/COEP) — already configured in the dev server and `_headers`.
- Cross-origin isolation means every cross-origin resource needs CORP/CORS — serve models/wasm from our origin.

## 7. Capabilities and browser quirks

- Startup check (`media-web/capabilities.ts`): `VideoDecoder`, `VideoEncoder`, `AudioEncoder`, `OffscreenCanvas`, WebGL2 (+ `EXT_color_buffer_float` if needed), `crossOriginIsolated`.
- Missing essentials → `E_UNSUPPORTED_BROWSER` screen. Missing optional (AudioEncoder AAC) → follow the decision recorded in planning.md §3.
- iOS Safari: a tab is killed at ~1–2 GB — keep the frame pool small, process files sequentially on iOS (pool size 1).
- Firefox: WebCodecs exists on desktop but codec coverage differs (no HEVC, AAC encode varies). Never sniff the UA; always ask `isConfigSupported`.
- `File.lastModified` on mobile uploads is often the upload time, not the capture time — that is why EXIF/`creation_time` come first.

## 8. Pitfall checklist (reviewers use this)

Photos / large sets:
- [ ] One decoded image at a time per worker; bitmaps closed; only features kept
- [ ] Orientation applied exactly once (thumbnails included)
- [ ] `capturedAt` chain and timezone handling per prd 3.1.6; day boundaries in local wall time
- [ ] No metadata in exported JPEGs; no coordinates/thumbnails sent over the network
- [ ] IndexedDB writes batched; quota errors degrade to `E_STORAGE_QUOTA`
- [ ] Embedding preprocessing identical to the reference; vectors L2-normalized
- [ ] Directory API feature-detected; ZIP fallback works

Video / audio:

- [ ] Every VideoFrame/ImageBitmap/AudioData closed on all paths (success, error, abort)
- [ ] Decoder/encoder queues have backpressure; decoders reset before seek, closed at the end
- [ ] Timestamps in µs, no frame-index arithmetic on VFR sources
- [ ] Rotation applied once (not twice: metadata + already-rotated bitmap)
- [ ] HDR sources flagged and tone-mapped; preview and export use the same color path
- [ ] No full-file `arrayBuffer()` for video
- [ ] Heavy work off the main thread; transferables used
- [ ] `isConfigSupported` checked before configure; errors mapped to ErrorCode
- [ ] Output frame count and audio length exactly match `edl.durationSec`
- [ ] Models/wasm served same-origin (COEP)
