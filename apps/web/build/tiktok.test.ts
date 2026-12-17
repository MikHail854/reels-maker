import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { musicHandler } from './tiktok';

it('keeps credentials and CDN links private and only serves listed songs', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: 'secret-token', expires_in: 7200 }))
    .mockResolvedValueOnce(
      Response.json({
        data: {
          list: [
            {
              commercial_music_id: '42',
              commercial_music_name: 'Song',
              artist: 'Artist',
              duration: 90,
              preview_url: 'https://cdn.example/preview',
            },
          ],
        },
      }),
    )
    .mockResolvedValueOnce(new Response('audio'));
  const server = createServer(musicHandler('key', 'secret', request));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No listener');
    const url = 'http://127.0.0.1:' + address.port + '/api/music';
    expect(await (await fetch(url)).json()).toEqual([{ id: '42', name: 'Artist — Song' }]);
    expect((await fetch(url + '?id=1')).status).toBe(404);
    expect(await (await fetch(url + '?id=42')).text()).toBe('audio');
    expect(request).toHaveBeenCalledTimes(3);
  } finally {
    server.close();
  }
});
