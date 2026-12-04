import { orientation as exifrOrientation } from 'exifr';

/** EXIF orientation (1..8), 1 when absent or unreadable. */
export async function exifrOrientationSafe(file: Blob): Promise<number> {
  const o = await exifrOrientation(file).catch(() => undefined);
  return typeof o === 'number' ? o : 1;
}
