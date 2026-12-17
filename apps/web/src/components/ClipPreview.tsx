import { useEffect, useRef, useState } from 'react';

import type { ClipRange } from '../review/carousel';

export function ClipPreview({
  file,
  range,
  autoplay = true,
}: {
  file: File;
  range: ClipRange;
  autoplay?: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState<File | null>(null);
  useEffect(() => {
    const player = video.current;
    if (!player) return;
    const url = URL.createObjectURL(file);
    let frame = 0;
    const check = () => {
      if (player.paused) return;
      if (player.currentTime >= range.end) {
        player.pause();
        player.currentTime = range.start;
      } else frame = requestAnimationFrame(check);
    };
    const play = () => {
      cancelAnimationFrame(frame);
      if (player.currentTime < range.start || player.currentTime >= range.end) {
        player.currentTime = range.start;
      }
      frame = requestAnimationFrame(check);
    };
    player.addEventListener('play', play);
    player.src = url + '#t=' + range.start + ',' + range.end;
    return () => {
      player.removeEventListener('play', play);
      cancelAnimationFrame(frame);
      player.pause();
      URL.revokeObjectURL(url);
    };
  }, [file, range]);
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <video
        ref={video}
        className="min-h-0 max-w-full"
        playsInline
        controls
        muted
        autoPlay={autoplay}
        onLoadedMetadata={({ currentTarget }) => {
          currentTarget.currentTime = range.start;
        }}
        onSeeking={({ currentTarget }) => {
          if (currentTarget.currentTime < range.start || currentTarget.currentTime >= range.end) {
            currentTarget.currentTime = range.start;
          }
        }}
        onError={() => setFailed(file)}
      />
      <span className="text-sm text-white">
        {failed === file ? 'Не удалось открыть видео' : `Фрагмент ${range.start}–${range.end} с`}
      </span>
    </div>
  );
}
