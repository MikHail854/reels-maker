import { exportSourcesFrom } from '@trip-pack/export-web';
import { reelFrames, reelPhotoSize, renderReel, type ReelShot } from '@trip-pack/media-web';
import { useEffect, useRef, useState } from 'react';

import { heicNativeOnce } from '../export/heicNative';
import { createExportDecoder } from '../pipeline/exportWiring';
import type { TripSession } from '../pipeline/session';
import { selectedClip } from '../review/carousel';
import { rankTracks, readTrack, type Track } from '../review/beat';
import { PhotoViewer } from './PhotoViewer';
import { Button } from './ui/Button';
import { SongIdeas } from './SongIdeas';
import { splitReels, tripShots } from '../review/tripReel';
import freepd from '../review/musicCatalog.json';
import fma from '../review/fmaCatalog.json';

const showMusic = false;
const catalog = [...freepd, ...fma].map((track) => ({
  ...track,
  artist: track.author === 'HoliznaCC0' ? track.author : 'FreePD',
  title:
    track.title
      .replace(/\.mp3$/i, '')
      .replaceAll('_', '')
      .split(' (')[0] ?? track.title,
}));

export function ReelMaker({
  ids,
  session,
  chapterIds,
}: {
  chapterIds?: readonly string[];
  ids?: string[];
  session: TripSession;
}) {
  const job = useRef<AbortController | null>(null);
  const chapters = session.applied.plan.chapters.filter(
    (c) => !chapterIds || chapterIds.includes(c.id),
  );
  const included = ids
    ? new Set(ids)
    : chapterIds
      ? new Set(chapters.flatMap((c) => [...c.itemIds, ...c.videoIds]))
      : null;
  const material = session.items.filter((item) => !included || included.has(item.id));
  const [tempo, setTempo] = useState(0);
  const target =
    tempo ||
    100 +
      (36 * material.filter((item) => item.kind === 'video').length) / Math.max(1, material.length);
  const suggestions = [...catalog].sort(
    (a, b) => Math.abs(a.bpm - target) - Math.abs(b.bpm - target),
  );
  const [music, setMusic] = useState<{
    name: string;
    url: string;
    bpm: number;
    start: number;
  } | null>(null);
  const [reading, setReading] = useState(false);
  const [chart, setChart] = useState<{ id: string; name: string }[]>([]);
  const [catalogMessage, setCatalogMessage] = useState('');
  async function trends(song?: { id: string; name: string }) {
    setReading(true);
    setCatalogMessage(song ? 'Анализируем ритм…' : 'Загружаем чарт…');
    try {
      const response = await fetch(
        '/api/music' + (song ? '?id=' + encodeURIComponent(song.id) : ''),
      );
      if (response.status === 503 || response.headers.get('content-type')?.includes('text/html')) {
        setCatalogMessage(
          'На этом сервере не настроен доступ к TikTok. Откройте публичный чарт или выберите музыку из открытого каталога.',
        );
        return;
      }
      if (!response.ok) throw new Error('Unavailable');
      if (song) {
        const track = await readTrack(new File([await response.blob()], song.name));
        setTracks([]);
        choose(track);
        report('');
        setCatalogMessage('Таймкод рассчитан по полной версии трека TikTok.');
      } else {
        const list = (await response.json()) as { id: string; name: string }[];
        if (!Array.isArray(list)) throw new Error('Missing chart');
        setChart(list);
        setCatalogMessage(list.length ? 'TikTok CML · Весь мир · 7 дней' : 'Нет доступных треков.');
      }
    } catch {
      setCatalogMessage(
        song ? 'Не удалось разобрать трек. Выберите другой.' : 'Чарт TikTok временно недоступен.',
      );
    } finally {
      setReading(false);
    }
  }
  const audio = useRef<HTMLAudioElement>(null);
  const active = useRef<HTMLVideoElement | null>(null);
  useEffect(
    () => () => {
      if (music?.url.startsWith('blob:')) URL.revokeObjectURL(music.url);
    },
    [music],
  );
  const [tracks, setTracks] = useState<Track[]>([]);
  const [preview, setPreview] = useState(false);
  function choose(track: Track) {
    setMusic({
      name: track.file.name,
      url: URL.createObjectURL(track.file),
      bpm: track.bpm,
      start: track.start,
    });
  }
  async function analyze(files: File[]) {
    setReading(true);
    report('');
    try {
      const valid: Track[] = [];
      for (const file of files) {
        try {
          valid.push(await readTrack(file));
        } catch {
          continue;
        }
      }
      const items = material;
      const ranked = rankTracks(
        valid,
        items.filter((item) => item.kind === 'video').length,
        items.length,
      );
      if (!ranked[0]) throw new Error('No usable music');
      setTracks(ranked);
      choose(ranked[0]);
      if (valid.length < files.length)
        report(
          `Пропущено треков без определяемого ритма или короче 30 с — ${files.length - valid.length}.`,
        );
    } catch {
      report('Не удалось оценить ритм. Выберите трек с чётким битом длиной от 30 секунд.');
    } finally {
      setReading(false);
    }
  }
  const [progress, update] = useState<number | null>(null);
  const [message, report] = useState('');
  const [results, show] = useState<{ url: string; key: string; seconds: number }[]>([]);
  const urls = useRef<string[]>([]);
  const clear = () => {
    active.current?.pause();
    active.current = null;
    audio.current?.pause();
    for (const url of urls.current) URL.revokeObjectURL(url);
    urls.current = [];
  };
  const key = JSON.stringify([music?.url, ids ?? session.items.map((item) => item.id)]);
  useEffect(
    () => () => {
      job.current?.abort();
      clear();
    },
    [key],
  );

  async function make() {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    const { signal } = controller;
    update(0);
    report('');
    clear();
    show([]);
    try {
      const sources = exportSourcesFrom(session.items, session.ingest.files);
      const decoder = createExportDecoder(sources, session.items, await heicNativeOnce());
      try {
        const byId = new Map(session.items.map((item) => [item.id, item]));
        const photo = (id: string) =>
          decoder.decodeSource(id, reelPhotoSize(byId.get(id) ?? { width: 1, height: 1 }), signal);
        const trip = ids
          ? null
          : await tripShots(
              material,
              session.ingest.files,
              session.applied.plan.excluded,
              photo,
              signal,
              (p) => {
                report('Ищем лучшие моменты в видео…');
                update(Math.floor(p / 2));
              },
              chapters,
            );
        const shots =
          trip?.shots ??
          (ids ?? []).map((id): ReelShot => {
            const file = session.ingest.files.get(id);
            const range = file && selectedClip(file);
            if (file && range) return { file, start: range.start, end: range.end };
            return { photo: () => photo(id), faces: byId.get(id)?.features?.faces ?? null };
          });
        if (!shots.length) {
          report('Нет подходящих кадров. Попробуйте выбрать фрагмент видео вручную.');
          return;
        }
        const clips = shots.filter((shot) => 'file' in shot).length;
        const reels = splitReels(shots, music?.bpm, trip?.events);
        for (const [i, reel] of reels.entries()) {
          report(`Собираем ролик ${i + 1} из ${reels.length}…`);
          const blob = await renderReel(reel, signal, (p) => {
            const percent = (100 * i + p) / reels.length;
            update(Math.floor(trip ? 50 + percent / 2 : percent));
          });
          signal.throwIfAborted();
          const url = URL.createObjectURL(blob);
          urls.current.push(url);
          const seconds = reel.reduce((sum, shot) => sum + reelFrames(shot), 0) / 30;
          show((list) => [...list, { url, key, seconds }]);
        }
        report(
          `Фото — ${shots.length - clips}, видео — ${clips}. Без звука.` +
            (trip?.skipped ? ` Не удалось выбрать момент в ${trip.skipped} видео.` : ''),
        );
      } finally {
        decoder.dispose();
      }
    } catch (error) {
      if (!signal.aborted)
        report(
          error instanceof RangeError
            ? 'Не удалось уложить ролик в 30 секунд.'
            : 'Не удалось собрать рилс. Проверьте файлы и поддержку H.264 в браузере.',
        );
    } finally {
      if (signal.aborted) report('Монтаж остановлен.');
      job.current = null;
      update(null);
    }
  }
  return (
    <div className="my-3 flex flex-wrap items-center gap-3">
      {showMusic && (
        <>
          {' '}
          <SongIdeas target={target} count={material.length} />
          <div className="flex w-full flex-wrap items-center gap-3 text-sm">
            <button
              type="button"
              className="rounded-ctl bg-sel px-3 py-2"
              disabled={reading || progress !== null}
              onClick={() => void trends()}
            >
              Тренды TikTok
            </button>
            <a
              href="https://ads.tiktok.com/business/creativecenter/inspiration/popular/music/pc/en"
              target="_blank"
              rel="noreferrer"
            >
              Публичный чарт ↗
            </a>
            <span role="status">{catalogMessage}</span>
            {chart.length > 0 && (
              <select
                aria-label="Популярные треки TikTok"
                value=""
                disabled={reading || progress !== null}
                onChange={(event) => {
                  const song = chart.find((s) => s.id === event.target.value);
                  if (song) void trends(song);
                }}
              >
                <option value="" disabled>
                  Выберите трек TikTok
                </option>
                {chart.map((song) => (
                  <option key={song.id} value={song.id}>
                    {song.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <label className="text-sm">
            Настроение
            <select
              className="block rounded-ctl bg-sel p-2"
              value={tempo}
              onChange={(event) => setTempo(Number(event.target.value))}
            >
              <option value={0}>По составу кадров</option>
              <option value={81}>Спокойное</option>
              <option value={118}>Бодрое</option>
              <option value={144}>Динамичное</option>
            </select>
          </label>
          <label className="text-sm">
            Free Music Archive и FreePD · CC0
            <select
              className="block max-w-full rounded-ctl bg-sel p-2"
              value={catalog.find((track) => music?.url.endsWith('/' + track.file))?.id ?? ''}
              disabled={reading || progress !== null}
              onChange={(event) => {
                const track = catalog.find((entry) => entry.id === event.target.value);
                if (!track) return;
                setTracks([]);
                report('');
                setMusic({
                  name: track.title + ' · ' + track.artist,
                  url: import.meta.env.BASE_URL + 'music/' + track.file,
                  bpm: track.bpm,
                  start: track.start,
                });
              }}
            >
              <option disabled value="">
                Рекомендуем · {suggestions[0]?.title}
              </option>
              {suggestions.map((track, i) => (
                <option key={track.id} value={track.id}>
                  {i === 0 ? '★ ' : ''}
                  {track.title} · {track.artist} · {Math.round(track.bpm)} BPM
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            {reading
              ? 'Определяем ритм…'
              : 'Выберите один или несколько треков для подбора по темпу'}
            <input
              type="file"
              className="block max-w-full"
              accept="audio/*"
              multiple
              disabled={reading || progress !== null}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                if (files.length) void analyze(files);
                event.target.value = '';
              }}
            />
          </label>
          {music && (
            <>
              <audio
                ref={audio}
                src={music.url}
                preload="metadata"
                onError={() => report('Не удалось открыть трек. Выберите другой.')}
              />
              <button
                type="button"
                onClick={() => {
                  const player = audio.current;
                  if (!player) return;
                  active.current?.pause();
                  active.current = null;
                  player.currentTime = music.start;
                  void player.play().catch(() => report('Не удалось включить музыку.'));
                }}
              >
                Слушать с таймкода
              </button>
              <button
                type="button"
                onClick={() => {
                  active.current?.pause();
                  audio.current?.pause();
                }}
              >
                Пауза
              </button>
              {tracks.length > 1 && (
                <select
                  aria-label="Выбор музыки"
                  key={music.url}
                  value={tracks.findIndex(
                    (t) =>
                      t.file.name === music.name && t.start === music.start && t.bpm === music.bpm,
                  )}
                  disabled={reading || progress !== null}
                  onChange={(event) => {
                    const track = tracks[Number(event.target.value)];
                    if (track) choose(track);
                  }}
                >
                  {tracks.map((track, i) => (
                    <option key={i} value={i}>
                      {i === 0 ? 'Рекомендуем · ' : ''}
                      {track.file.name} · {Math.round(track.bpm)} BPM
                    </option>
                  ))}
                </select>
              )}
              {ids && (
                <button
                  type="button"
                  disabled={reading || progress !== null}
                  onClick={() => {
                    active.current?.pause();
                    audio.current?.pause();
                    setPreview(true);
                  }}
                >
                  Посмотреть карусель с музыкой
                </button>
              )}
              {preview && ids && (
                <PhotoViewer
                  itemIds={ids}
                  startIndex={0}
                  clipFiles={session.ingest.files}
                  soundtrack={music}
                  onClose={() => setPreview(false)}
                />
              )}
              <span>
                {music.name} · {Math.round(music.bpm)} BPM · Начните с{' '}
                {Math.floor(music.start / 60)}:{(music.start % 60).toFixed(2).padStart(5, '0')}.
                Музыка только в предпросмотре.
              </span>
              <button
                type="button"
                disabled={progress !== null || reading}
                onClick={() => {
                  setMusic(null);
                  setTracks([]);
                  report('');
                }}
              >
                Убрать трек
              </button>
            </>
          )}
        </>
      )}{' '}
      {progress === null ? (
        <button
          type="button"
          disabled={reading}
          className="rounded-ctl bg-sel px-4 py-2"
          onClick={() => void make()}
        >
          {ids ? 'Создать рилсы · 9:16' : 'Рилсы из поездки · 9:16'}
        </button>
      ) : (
        <Button onClick={() => job.current?.abort()}>
          <span aria-hidden="true" className="text-lg">
            ×
          </span>
          Отменить монтаж
        </Button>
      )}
      <span role="status" className="text-sm">
        {progress !== null && <strong className="mr-2 tabular-nums">{progress}%</strong>}
        {message || 'Каждый ролик до 30 с. Скачивание без музыки.'}
      </span>
      {results.map(
        (result, i) =>
          result.key === key && (
            <div key={result.url} className="w-48 space-y-2">
              <video
                className="aspect-[9/16] w-full rounded-ctl"
                controls
                playsInline
                loop
                preload="metadata"
                src={result.url}
                onPlaying={({ currentTarget: video }) => {
                  if (active.current !== video) active.current?.pause();
                  active.current = video;
                  const player = audio.current;
                  if (!music || !player) return;
                  player.currentTime = music.start + video.currentTime;
                  void player.play().catch(() => {
                    if (!video.paused) report('Не удалось запустить музыку.');
                  });
                }}
                onWaiting={({ currentTarget }) => {
                  if (active.current === currentTarget) audio.current?.pause();
                }}
                onPause={({ currentTarget }) => {
                  if (active.current === currentTarget) audio.current?.pause();
                }}
                onTimeUpdate={({ currentTarget: video }) => {
                  const player = audio.current;
                  if (active.current !== video || !music || !player) return;
                  const time = music.start + video.currentTime;
                  if (Math.abs(time - player.currentTime) > 0.12) player.currentTime = time;
                }}
              />
              <a download={`trip-reel-${i + 1}.mp4`} href={result.url}>
                Скачать № {i + 1} · {Number(result.seconds.toFixed(1))} с
              </a>
            </div>
          ),
      )}
    </div>
  );
}
