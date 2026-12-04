/** Local item id: SHA-256(relative path | size | lastModified), first 16 hex chars. Never exported raw. */
export async function itemId(file: File, relPath: string): Promise<string> {
  const bytes = new TextEncoder().encode(
    `${relPath}|${String(file.size)}|${String(file.lastModified)}`,
  );
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}
