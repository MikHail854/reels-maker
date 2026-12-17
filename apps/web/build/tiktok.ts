import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

type Song = {
  commercial_music_id: string;
  commercial_music_name: string;
  artist: string;
  duration: number;
  preview_url: string;
};

export function musicHandler(key?: string, secret?: string, request = fetch) {
  let token = '',
    expires = 0,
    refresh = 0;
  let songs: Song[] = [];
  let pending: Promise<void> | undefined;
  async function load() {
    if (Date.now() >= expires) {
      const response = await request('https://open.tiktokapis.com/v2/oauth/token/', {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({
          client_key: key ?? '',
          client_secret: secret ?? '',
          grant_type: 'client_credentials',
        }),
      });
      const body = (await response.json()) as { access_token?: string; expires_in: number };
      if (!response.ok || !body.access_token) throw new Error('Authorization failed');
      token = body.access_token;
      expires = Date.now() + (body.expires_in - 60) * 1000;
    }
    const response = await request(
      'https://open.tiktokapis.com/v2/discovery/cml/trending_list/?country_code=ALL&date_range=7DAY&genre=ALL',
      {
        headers: { Authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(10000),
      },
    );
    const body = (await response.json()) as { data?: { list?: Song[] } };
    if (!response.ok || !Array.isArray(body.data?.list)) {
      expires = 0;
      throw new Error('Catalog unavailable');
    }
    songs = body.data.list
      .filter(
        (s) =>
          /^\d+$/.test(s.commercial_music_id) &&
          s.duration >= 30 &&
          /^https:\/\//.test(s.preview_url),
      )
      .slice(0, 20);
    refresh = Date.now() + 900000;
  }
  const respond = async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') return res.writeHead(405).end();
    if (!key || !secret) return res.writeHead(503).end();
    try {
      if (Date.now() >= refresh) {
        pending ??= load().finally(() => {
          pending = undefined;
        });
        await pending;
      }
      const id = new URL(req.url ?? '/', 'http://localhost').searchParams.get('id');
      if (id === null) {
        res.setHeader('Content-Type', 'application/json');
        return res.end(
          JSON.stringify(
            songs.map((s) => ({
              id: s.commercial_music_id,
              name: s.artist + ' — ' + s.commercial_music_name,
            })),
          ),
        );
      }
      const song = songs.find((s) => s.commercial_music_id === id);
      if (!song) return res.writeHead(404).end();
      const audio = await request(song.preview_url, {
        signal: AbortSignal.timeout(20000),
        redirect: 'error',
      });
      if (!audio.ok || !audio.body) throw new Error('Missing preview');
      const reader = audio.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 24000000) {
          await reader.cancel();
          throw new Error('Preview too large');
        }
        chunks.push(chunk.value);
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.end(Buffer.concat(chunks));
    } catch {
      return res.writeHead(502).end();
    }
  };
  return (req: IncomingMessage, res: ServerResponse) => {
    void respond(req, res).catch(() => res.destroy());
  };
}

export function tiktokPlugin(): Plugin {
  const handler = musicHandler(process.env.TIKTOK_CLIENT_KEY, process.env.TIKTOK_CLIENT_SECRET);
  return {
    name: 'tiktok-cml',
    configureServer(server) {
      server.middlewares.use('/api/music', handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/music', handler);
    },
  };
}
