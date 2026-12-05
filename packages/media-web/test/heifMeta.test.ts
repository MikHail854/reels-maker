import { AppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import {
  heifItem,
  itemHvcC,
  MAX_EXTENTS_PER_ITEM,
  MAX_ITEMS,
  MAX_META_BYTES,
  parseGrid,
  readHeifMeta,
  readItemData,
  thumbnailItems,
} from '../src/heifMeta';
import { readHeifSize } from '../src/heifSize';
import {
  base64Bytes,
  buildHeif,
  FIRST_TILE_ID,
  GAIN_MAP_ID,
  HEVC_STREAMS,
  quadGrid,
} from './fixtures/heif';
import { box, concat, fullBox, str, u16, u32, u8 } from './fixtures/isobmff';

/** Asserts `E_DECODE_FAILED` with a message matching `message`. */
async function expectDecodeFailed(p: Promise<unknown>, message: RegExp): Promise<void> {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe('E_DECODE_FAILED');
  expect((error as AppError).message).toMatch(message);
}

const FTYP = box('ftyp', str('heic'), u32(0), str('mif1'), str('heic'));

/** `meta` with pitm(1) + the given children. */
function meta(...children: Uint8Array[]): Uint8Array<ArrayBuffer> {
  return fullBox('meta', 0, 0, fullBox('pitm', 0, 0, u16(1)), ...children);
}

/** iloc v0 (offset/length 4 bytes) with one item of `n` extents. */
function ilocWithExtents(n: number): Uint8Array<ArrayBuffer> {
  const extents = Array.from({ length: n }, (_, i) => concat(u32(i), u32(1)));
  return fullBox('iloc', 0, 0, u16(0x4400), u16(1), u16(1), u16(0), u16(n), ...extents);
}

/** iinf with `n` hvc1 entries. */
function iinfWith(n: number): Uint8Array<ArrayBuffer> {
  const entries = Array.from({ length: n }, (_, i) =>
    fullBox('infe', 2, 0, u16(i + 1), u16(0), str('hvc1'), u8(0)),
  );
  return fullBox('iinf', 0, 0, u16(n), ...entries);
}

/** ipma with `n` entries for distinct ids and no associations. */
function ipmaWith(n: number, sameId = false): Uint8Array<ArrayBuffer> {
  const entries = Array.from({ length: n }, (_, i) =>
    sameId ? concat(u16(1), u8(1), u8(0x81)) : concat(u16(i + 1), u8(0)),
  );
  return box('iprp', fullBox('ipma', 0, 0, u32(n), ...entries));
}

describe('readHeifMeta', () => {
  it('reads the grid, its tiles, the thumbnail and hvcC when the file is a real HEIC', async () => {
    // prd 3.2.1 (thumbnail item), prd 3.2.4 (grid tiles for WebCodecs)
    const file = quadGrid([], { thumbnail: HEVC_STREAMS.quad128x96 });

    const m = await readHeifMeta(file);

    expect(heifItem(m, m.primaryId).type).toBe('grid');
    expect(m.refs.get('dimg')?.get(1)).toEqual([0, 1, 2, 3].map((i) => FIRST_TILE_ID + i));
    expect(thumbnailItems(m).map((i) => i.id)).toEqual([100]);
    expect(itemHvcC(heifItem(m, FIRST_TILE_ID))?.length).toBeGreaterThan(20);
    expect(parseGrid(await readItemData(file, m, 1))).toEqual({
      rows: 2,
      columns: 2,
      widthPx: 128,
      heightPx: 128,
    });
  });

  it('never lists the HDR gain map as a thumbnail', async () => {
    // prd 3.2.5: gain maps (auxl) are ignored
    const file = quadGrid([], { thumbnail: HEVC_STREAMS.quad128x96, gainMap: HEVC_STREAMS.red64 });

    const m = await readHeifMeta(file);

    expect(m.refs.get('auxl')?.get(GAIN_MAP_ID)).toEqual([1]);
    expect(thumbnailItems(m).map((i) => i.id)).toEqual([100]);
  });

  it('finds meta when mdat precedes it', async () => {
    const file = buildHeif({
      primary: { kind: 'item', stream: HEVC_STREAMS.quad64 },
      mdatFirst: true,
    });

    const m = await readHeifMeta(file);
    const data = await readItemData(file, m, 1);

    expect([...data]).toEqual([...base64Bytes(HEVC_STREAMS.quad64.data)]);
  });

  it('raises E_DECODE_FAILED when the meta box is truncated', async () => {
    const head = quadGrid().slice(0, FTYP.length + 100);

    await expectDecodeFailed(readHeifMeta(head), /box meta truncated/);
  });

  it('raises E_DECODE_FAILED when a box uses a largesize below 16', async () => {
    const bad = concat(u32(1), str('free'), u32(0), u32(8));

    await expectDecodeFailed(readHeifMeta(new Blob([FTYP, bad, meta()])), /largesize < 16/);
  });

  it('raises E_DECODE_FAILED when a nested box declares a largesize below 16', async () => {
    const nested = concat(u32(1), str('iinf'), u32(0), u32(4));

    await expectDecodeFailed(readHeifMeta(new Blob([FTYP, meta(nested)])), /largesize < 16/);
  });

  it('rejects zero-size iloc fields that claim many extents instead of looping', async () => {
    // offset/length/base sizes 0 → each extent has 0 bytes; 65535 extents must not be accepted
    const iloc = fullBox('iloc', 0, 0, u16(0x0000), u16(1), u16(1), u16(0), u16(0xffff));

    await expectDecodeFailed(readHeifMeta(new Blob([FTYP, meta(iloc)])), /iloc zero-size extents/);
  });

  it('rejects an iloc item count larger than the box can hold', async () => {
    const iloc = fullBox('iloc', 0, 0, u16(0x4400), u16(5000));

    await expectDecodeFailed(
      readHeifMeta(new Blob([FTYP, meta(iloc)])),
      /iloc item count exceeds its box/,
    );
  });

  it('rejects an ipma entry count larger than the box can hold', async () => {
    const ipma = fullBox('ipma', 0, 0, u32(5000));

    await expectDecodeFailed(
      readHeifMeta(new Blob([FTYP, meta(box('iprp', ipma))])),
      /ipma entry count exceeds its box/,
    );
  });

  it('rejects item data that lives in an external file', async () => {
    const iloc = fullBox('iloc', 0, 0, u16(0x4400), u16(1), u16(1), u16(1), u16(1), u32(0), u32(4));
    const file = new Blob([FTYP, meta(iloc)]);
    const m = await readHeifMeta(file);

    await expectDecodeFailed(readItemData(file, m, 1), /external data reference/);
  });

  it('reads to the end of the file when the extent length is 0', async () => {
    const tail = new Uint8Array([1, 2, 3, 4, 5]);
    const ilocFor = (off: number): Uint8Array =>
      fullBox('iloc', 0, 0, u16(0x4400), u16(1), u16(1), u16(0), u16(1), u32(off), u32(0));
    const metaLen = meta(ilocFor(0)).length;
    const file = new Blob([FTYP, meta(ilocFor(FTYP.length + metaLen + 8)), box('mdat', tail)]);
    const m = await readHeifMeta(file);

    expect([...(await readItemData(file, m, 1))]).toEqual([1, 2, 3, 4, 5]);
  });

  it('raises E_DECODE_FAILED when the item data is truncated', async () => {
    const iloc = fullBox(
      'iloc',
      0,
      0,
      u16(0x4400),
      u16(1),
      u16(1),
      u16(0),
      u16(1),
      u32(0),
      u32(1_000_000),
    );
    const file = new Blob([FTYP, meta(iloc)]);
    const m = await readHeifMeta(file);

    await expectDecodeFailed(readItemData(file, m, 1), /item extent past the end of the data/);
  });

  it('raises E_DECODE_FAILED for construction method 2', async () => {
    const iloc = fullBox(
      'iloc',
      1,
      0,
      u16(0x4400),
      u16(1),
      u16(1),
      u16(2),
      u16(0),
      u16(1),
      u32(0),
      u32(4),
    );
    const file = new Blob([FTYP, meta(iloc)]);
    const m = await readHeifMeta(file);

    await expectDecodeFailed(readItemData(file, m, 1), /construction method 2/);
  });

  it('raises E_DECODE_FAILED when there is no primary item', async () => {
    const noPitm = fullBox('meta', 0, 0, fullBox('iinf', 0, 0, u16(0)));

    await expectDecodeFailed(readHeifMeta(new Blob([FTYP, noPitm])), /no primary item/);
  });

  it('raises E_DECODE_FAILED when an iref lists more ids than it holds', async () => {
    const iref = fullBox('iref', 0, 0, box('thmb', u16(2), u16(500), u16(1)));

    await expectDecodeFailed(
      readHeifMeta(new Blob([FTYP, meta(iref)])),
      /iref count exceeds its box/,
    );
  });

  it('keeps an unknown property as "other" when ipma references it', async () => {
    const ipco = box('ipco', box('colr', str('nclx'), u8(0)));
    const ipma = fullBox('ipma', 0, 0, u32(1), u16(1), u8(1), u8(0x81));

    const m = await readHeifMeta(new Blob([FTYP, meta(box('iprp', ipco, ipma))]));

    expect(heifItem(m, 1).properties).toEqual([{ type: 'other', fourcc: 'colr' }]);
  });
});

describe('readHeifMeta — hardening limits (T8 review)', () => {
  it('rejects an ipma with very many entries for one id', async () => {
    await expectDecodeFailed(
      readHeifMeta(new Blob([FTYP, meta(ipmaWith(20_000, true))])),
      /too many ipma entries/,
    );
  });

  it('rejects very many iref boxes for one item', async () => {
    const refs = Array.from({ length: 20_000 }, () => box('thmb', u16(2), u16(1), u16(1)));

    await expectDecodeFailed(
      readHeifMeta(new Blob([FTYP, meta(fullBox('iref', 0, 0, ...refs))])),
      /too many references/,
    );
  });

  it(`accepts ${String(MAX_EXTENTS_PER_ITEM)} extents per item`, async () => {
    const m = await readHeifMeta(new Blob([FTYP, meta(ilocWithExtents(MAX_EXTENTS_PER_ITEM))]));

    expect(heifItem(m, 1).location?.extents).toHaveLength(MAX_EXTENTS_PER_ITEM);
  });

  it(`rejects ${String(MAX_EXTENTS_PER_ITEM + 1)} extents per item`, async () => {
    await expectDecodeFailed(
      readHeifMeta(new Blob([FTYP, meta(ilocWithExtents(MAX_EXTENTS_PER_ITEM + 1))])),
      /too many iloc extents/,
    );
  });

  it(`accepts ${String(MAX_ITEMS)} iinf entries`, async () => {
    const m = await readHeifMeta(new Blob([FTYP, meta(iinfWith(MAX_ITEMS))]));

    expect(m.items.size).toBe(MAX_ITEMS);
  });

  it(`rejects ${String(MAX_ITEMS + 1)} iinf entries`, async () => {
    await expectDecodeFailed(
      readHeifMeta(new Blob([FTYP, meta(iinfWith(MAX_ITEMS + 1))])),
      /too many iinf entries/,
    );
  });

  it(`accepts ${String(MAX_ITEMS)} ipma entries`, async () => {
    const m = await readHeifMeta(new Blob([FTYP, meta(ipmaWith(MAX_ITEMS))]));

    expect(m.items.size).toBe(MAX_ITEMS);
  });

  it(`rejects ${String(MAX_ITEMS + 1)} ipma entries`, async () => {
    await expectDecodeFailed(
      readHeifMeta(new Blob([FTYP, meta(ipmaWith(MAX_ITEMS + 1))])),
      /too many ipma entries/,
    );
  });

  /** A valid meta box of exactly `sizeBytes` (pitm + zero-filled `free`). */
  function metaOfSize(sizeBytes: number): Blob {
    const pitm = fullBox('pitm', 0, 0, u16(1));
    const freeSize = sizeBytes - 12 - pitm.length;
    return new Blob([
      FTYP,
      concat(u32(sizeBytes), str('meta'), u32(0), pitm, u32(freeSize), str('free')),
      new Uint8Array(freeSize - 8),
    ]);
  }

  it('accepts a meta box of exactly 4 MiB', async () => {
    const m = await readHeifMeta(metaOfSize(MAX_META_BYTES));

    expect(m.primaryId).toBe(1);
  });

  it('rejects a meta box one byte over 4 MiB', async () => {
    await expectDecodeFailed(readHeifMeta(metaOfSize(MAX_META_BYTES + 1)), /meta box too large/);
  });

  it('accepts a single zero-size extent that ends the iloc box', async () => {
    // offset/length sizes 0: one extent = the whole file, legal (ISO/IEC 14496-12 §8.11.3)
    const iloc = fullBox('iloc', 0, 0, u16(0x0000), u16(1), u16(1), u16(0), u16(1));

    const m = await readHeifMeta(new Blob([FTYP, meta(iloc)]));

    expect(heifItem(m, 1).location?.extents).toEqual([{ offset: 0, length: 0 }]);
  });
});

describe('readHeifSize', () => {
  it('returns the size after irot when a grid is rotated and mirrored', async () => {
    // prd 2.2: dims from ispe + irot (+ imir, which keeps the size); EXIF never applied on top
    const file = buildHeif({
      primary: {
        kind: 'grid',
        rows: 1,
        columns: 2,
        widthPx: 128,
        heightPx: 64,
        tiles: [HEVC_STREAMS.red64, HEVC_STREAMS.blue64],
      },
      transforms: [
        { type: 'irot', ccwDeg: 90 },
        { type: 'imir', axis: 0 },
      ],
    });

    expect(await readHeifSize(file)).toEqual({ widthPx: 64, heightPx: 128, rotationDeg: 90 });
  });

  it('returns the clean-aperture size when clap is present', async () => {
    // prd 2.2: size after the HEIF transforms
    const file = quadGrid([{ type: 'clap', widthPx: 100, heightPx: 50, horizOff: 0, vertOff: 0 }]);

    expect(await readHeifSize(file)).toEqual({ widthPx: 100, heightPx: 50, rotationDeg: 0 });
  });
});
