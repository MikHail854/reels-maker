/**
 * Tiny HEIC sample for the native-decode probe (prd 3.2.4, reels-media-pipeline §7): 64×64, one
 * hvc1 item, top-left quadrant red. Own work (encoded from synthetic pixels with the Windows WIC HEIF
 * encoder), CC0-1.0, 618 bytes; recorded in packages/assets/LICENSES.md.
 */

const HEIC_SAMPLE_BASE64 =
  'AAAAIGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZk1pSEIAAAF6bWV0YQAAAAAAAAAhaGRscgAAAAAAAAAA' +
  'cGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAADhpaW5mAAAAAAACAAAAFWluZmUCAAAAAAEA' +
  'AGh2YzEAAAAAFWluZmUCAAABAAIAAEV4aWYAAAAALGlsb2MAAAAARAAAAgABAAAAAQAAAeIAAABCAAIA' +
  'AAABAAACJAAAAEYAAADBaXBycAAAAKNpcGNvAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAB3aHZjQwEBQAAA' +
  'ALAAAAAAAAPwAPz9+PgBAAsDoAABABhAAQwB//8BQAAAAwCwAAADAAADAAMqAkChAAEAKkIBAQFAAAAD' +
  'ALAAAAMAAAMAA6AggQXKk7cuTcBDQIEAAAMAZAAAAwBkCKIAAQAHRAHAcYCbIAAAABBwaXhpAAAAAAMI' +
  'CAgAAAAWaXBtYQAAAAAAAAABAAEDAYIDAAAAGmlyZWYAAAAAAAAADmNkc2MAAgABAAEAAABAZnJlZQAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAkG1k' +
  'YXQAAAA+KAGvC8Aapj/zif/+ofZe2v3Ow6wTv/+HR//zjgv90GGyDj9h/1GHP73z3/AHqfjDpMKP5adH' +
  'gYi0O5p/TDAAAAAASUkqAAgAAAADABoBBQABAAAAMgAAABsBBQABAAAAOgAAACgBAwABAAAAAgAAAAAA' +
  'AABIAAAAAQAAAEgAAAABAAAA';

/** Decodes the embedded sample into a fresh Blob (`image/heic`). */
export function heicSampleBlob(): Blob {
  const bin = atob(HEIC_SAMPLE_BASE64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/heic' });
}
