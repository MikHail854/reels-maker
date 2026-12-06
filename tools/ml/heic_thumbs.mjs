// Offline helper (never shipped): decodes the HEIC files of a folder with libheif-js (already a
// dependency of media-web) and writes small upright RGB thumbnails as binary PPM for the Python
// eval tools, which have no HEIC decoder. Originals are only read.
//
//   node tools/ml/heic_thumbs.mjs <photo dir> <out dir> [longSide=512]
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, extname, basename, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(repo, 'packages', 'media-web', 'package.json'));
const libheif = require('libheif-js/wasm-bundle');

const [srcDir, outDir, longArg] = process.argv.slice(2);
if (!srcDir || !outDir) {
  console.error('usage: node heic_thumbs.mjs <photo dir> <out dir> [longSide]');
  process.exit(2);
}
const LONG = Number(longArg ?? 512);
mkdirSync(outDir, { recursive: true });

/** Box-filter downscale of RGBA to RGB with the long side = LONG (never upscales). */
function downscale(rgba, w, h) {
  const s = Math.min(1, LONG / Math.max(w, h));
  const nw = Math.max(1, Math.round(w * s));
  const nh = Math.max(1, Math.round(h * s));
  const out = Buffer.alloc(nw * nh * 3);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor((y * h) / nh);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / nh));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor((x * w) / nw);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / nw));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * w + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) {
          r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++;
        }
      }
      const o = (y * nw + x) * 3;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
    }
  }
  return { data: out, w: nw, h: nh };
}

function decodeOne(buf) {
  const decoder = new libheif.HeifDecoder();
  const images = decoder.decode(buf);
  if (!images || images.length === 0) throw new Error('no image');
  const img = images[0];
  const w = img.get_width();
  const h = img.get_height();
  return new Promise((ok, fail) => {
    img.display({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }, (d) => {
      for (const im of images) im.free?.();
      if (!d) fail(new Error('display failed'));
      else ok(downscale(d.data, w, h));
    });
  });
}

const files = readdirSync(srcDir).filter((f) => extname(f).toLowerCase() === '.heic').sort();
let done = 0, skipped = 0, failed = 0;
for (const f of files) {
  const out = join(outDir, basename(f) + '.ppm');
  if (existsSync(out)) { skipped++; continue; }
  try {
    const t = await decodeOne(readFileSync(join(srcDir, f)));
    writeFileSync(out, Buffer.concat([Buffer.from(`P6\n${t.w} ${t.h}\n255\n`), t.data]));
    done++;
  } catch (e) {
    failed++;
    console.error(`FAIL ${f}: ${e.message}`);
  }
  if ((done + failed) % 50 === 0) console.log(`${done + failed + skipped}/${files.length}`);
}
console.log(`done ${done}, cached ${skipped}, failed ${failed}, of ${files.length}`);
