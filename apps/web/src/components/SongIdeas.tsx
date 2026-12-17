import { useState } from 'react';

import us from '../review/chartUS.json';

type Song = { artist: string; title: string; genre: string | null; url: string };
const extra = import.meta.glob<Song[]>('../review/chart.json', { eager: true, import: 'default' });
const songs = Array.from(
  new Map(
    [...us, ...Object.values(extra).flat()].map(
      (song) => [song.artist + ' — ' + song.title, song] as const,
    ),
  ).values(),
);

export function SongIdeas({ target, count }: { target: number; count: number }) {
  const [query, search] = useState('');
  const [page, change] = useState(0);
  const [copied, mark] = useState('');
  const style =
    target >= 125
      ? /dance|electronic|hip.hop|rock|latin|k-pop/i
      : target < 105
        ? /soul|alternative|jazz|singer|folk|classical|country/i
        : /pop|indie|afro/i;
  const score = (song: Song) =>
    style.test(song.genre ?? '') ? 2 : song.genre === 'Holiday' ? -1 : 0;
  const matches = songs
    .filter((song) =>
      (song.artist + ' ' + song.title + ' ' + (song.genre ?? ''))
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => score(b) - score(a));
  const start = target >= 125 ? 8 : target < 105 ? 0 : 4;
  const link = 'https://music.apple.com/us/search?term=' + encodeURIComponent(query.trim());
  return (
    <section className="w-full space-y-2 rounded-ctl bg-sel p-3 text-sm">
      <strong>Песни для публикации · Apple Music</strong>
      <p>
        Подбор по жанру и динамике кадров. Вариант старта для {count} кадров — 00:0{start}. Это
        ориентир для монтажа, точный момент можно определить по аудиофайлу.
      </p>
      <input
        className="w-full rounded border p-2"
        aria-label="Поиск песни"
        placeholder="Название, исполнитель или жанр"
        value={query}
        onChange={(e) => {
          search(e.target.value);
          change(0);
        }}
      />
      {matches.slice(page * 3, page * 3 + 3).map((song) => {
        const name = song.artist + ' — ' + song.title;
        return (
          <div key={song.url} className="flex flex-wrap justify-between gap-2">
            <a href={song.url} target="_blank" rel="noreferrer">
              {name} ↗
            </a>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(name).then(
                  () => mark(name),
                  () => mark('error'),
                );
              }}
            >
              {copied === name ? 'Скопировано' : 'Копировать название'}
            </button>
          </div>
        );
      })}
      {copied === 'error' && <p>Скопируйте название вручную.</p>}
      {matches.length > 3 && (
        <button type="button" onClick={() => change((page + 1) % Math.ceil(matches.length / 3))}>
          Другие песни · {matches.length}
        </button>
      )}
      {query.trim() && (
        <a className="block" href={link} target="_blank" rel="noreferrer">
          Искать во всём Apple Music ↗
        </a>
      )}
      <p>
        Слушайте по ссылке. При публикации найдите песню в библиотеке площадки. Доступность зависит
        от региона и аккаунта.
      </p>
    </section>
  );
}
