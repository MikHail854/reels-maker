import { AppError, LUT_SIZE } from '@trip-pack/core';

/**
 * Parsed 3D LUT: `size³` RGB triplets (normalized 0..1, gamma-encoded sRGB), **red index changing
 * fastest**, then green, then blue — the `.cube` order, which is also the `texImage3D` order
 * (x = red, y = green, z = blue).
 */
export type CubeLut = {
  readonly size: number;
  /** `size³ · 3` floats. */
  readonly data: Float32Array;
};

const NUMBER_ROW = /^[-+.\deE]/;

function parseError(reason: string, line: number): AppError {
  return new AppError('E_INTERNAL', `Invalid .cube LUT: ${reason}`, {
    details: { contract: 'cube', reason, line },
  });
}

function parseFloats(parts: ReadonlyArray<string>, count: number, line: number): number[] {
  if (parts.length !== count) throw parseError(`expected ${count} numbers`, line);
  return parts.map((p) => {
    const v = Number(p);
    if (!Number.isFinite(v)) throw parseError(`not a number: ${p}`, line);
    return v;
  });
}

function checkDomain(values: ReadonlyArray<number>, expected: number, line: number): void {
  if (values.some((v) => v !== expected)) {
    throw parseError(`unsupported domain ${values.join(' ')} (only 0..1)`, line);
  }
}

type Header = { size: number | null };

function parseKeyword(keyword: string, args: string[], header: Header, line: number): void {
  switch (keyword) {
    case 'LUT_3D_SIZE': {
      const [size] = parseFloats(args, 1, line);
      if (size === undefined || !Number.isInteger(size) || size < 2) {
        throw parseError('bad LUT_3D_SIZE', line);
      }
      header.size = size;
      return;
    }
    case 'DOMAIN_MIN':
      checkDomain(parseFloats(args, 3, line), 0, line);
      return;
    case 'DOMAIN_MAX':
      checkDomain(parseFloats(args, 3, line), 1, line);
      return;
    case 'LUT_1D_SIZE':
    case 'LUT_1D_INPUT_RANGE':
    case 'LUT_3D_INPUT_RANGE':
      throw parseError(`unsupported keyword ${keyword}`, line);
    default:
      return; // TITLE and vendor keywords carry no data we need
  }
}

/**
 * Parses an Adobe/Resolve `.cube` 3D LUT (prd 3.8.7). Accepts `TITLE`, `LUT_3D_SIZE`,
 * `DOMAIN_MIN 0 0 0` / `DOMAIN_MAX 1 1 1`, comments (`#`) and blank lines; 1D LUTs and other
 * domains are rejected.
 *
 * @param expectedSize required `LUT_3D_SIZE`; defaults to core `LUT_SIZE` (33)
 * @throws AppError `E_INTERNAL` (with `details.reason`, `details.line`) when the file is malformed,
 *   the size differs from `expectedSize`, or the row count is not `size³`
 */
export function parseCube(text: string, expectedSize: number = LUT_SIZE): CubeLut {
  const header: Header = { size: null };
  const values: number[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const parts = line.split(/\s+/);
    if (NUMBER_ROW.test(line)) {
      if (header.size === null) throw parseError('data before LUT_3D_SIZE', i + 1);
      values.push(...parseFloats(parts, 3, i + 1));
      return;
    }
    const [keyword = '', ...args] = parts;
    parseKeyword(keyword, args, header, i + 1);
  });
  const { size } = header;
  if (size === null) throw parseError('missing LUT_3D_SIZE', lines.length);
  if (size !== expectedSize) {
    throw parseError(`LUT_3D_SIZE ${size} != expected ${expectedSize}`, lines.length);
  }
  if (values.length !== size ** 3 * 3) {
    throw parseError(`expected ${size ** 3} rows, got ${values.length / 3}`, lines.length);
  }
  return { size, data: Float32Array.from(values) };
}
