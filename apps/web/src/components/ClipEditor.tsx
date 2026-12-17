import { exportClip } from '@trip-pack/media-web';
import { useEffect, useRef, useState } from 'react';

import { clipText as copy, clipSelection } from '../app/i18n/ru';
import { selectClip, selectedClip } from '../review/carousel';
import { useApp } from '../app/store';
import { saveCarouselJobs } from '../pipeline/exportWiring';
import { suggestMoment } from '../review/moment';

export function ClipEditor({ file, label }: { file: File; label: string }) {
  const [open, setOpen] = useState(false);
  const selection = selectedClip(file);
  return (
    <>
      <button
        type="button"
        className="aspect-square w-full rounded-ctl bg-sel"
        aria-label={label + ' ' + copy.open}
        onClick={() => setOpen(true)}
      >
        ▶ {copy.open}
        {selection && (
          <span className="block">
            {selection.start}–{selection.end} с
          </span>
        )}
      </button>
      {open && <Editor file={file} close={() => setOpen(false)} />}
    </>
  );
}

function Editor({ file, close }: { file: File; close: () => void }) {
  const session = useApp((s) => s.session);
  const plan = useApp((s) => s.plan);
  const jobs = session && plan ? saveCarouselJobs(session, plan) : [];
  const [target, setTarget] = useState(selectedClip(file)?.target ?? '');
  const [after, setAfter] = useState(selectedClip(file)?.after ?? 0);
  const destination = jobs.find((job) => job.key === target);
  const photos = destination?.slides.filter((s) => !('encodeClip' in s)) ?? [];
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const preview = useRef(false);
  const job = useRef<AbortController | null>(null);
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(String(selectedClip(file)?.start ?? 0));
  const [end, setEnd] = useState('');
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const from = Number(start),
    to = Number(end);
  const valid = start !== '' && from >= 0 && to > from && to <= duration && to - from <= 60;

  useEffect(() => {
    const player = video.current;
    if (!player || !valid) return;
    let frame = 0;
    function checkEnd() {
      if (!player || player.paused || !preview.current) return;
      if (player.currentTime >= to) {
        player.pause();
        player.currentTime = to;
        return;
      }
      frame = requestAnimationFrame(checkEnd);
    }
    function play() {
      cancelAnimationFrame(frame);
      checkEnd();
    }
    player.addEventListener('play', play);
    play();
    return () => {
      player.removeEventListener('play', play);
      cancelAnimationFrame(frame);
    };
  }, [valid, to]);

  useEffect(() => {
    const player = video.current;
    if (!player) return;
    const url = URL.createObjectURL(file);
    player.src = url;
    dialog.current?.showModal();
    return () => {
      job.current?.abort();
      player.pause();
      URL.revokeObjectURL(url);
    };
  }, [file]);

  async function suggest() {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    video.current?.pause();
    setBusy(true);
    setSearching(true);
    setProgress(0);
    setError('');
    try {
      const result = await suggestMoment(file, controller.signal, setProgress);
      if (controller.signal.aborted) return;
      if (!result) {
        setError(copy.noMoment);
        return;
      }
      setStart(String(result.start));
      setEnd(String(result.end));
      if (video.current) video.current.currentTime = result.start;
    } catch {
      if (!controller.signal.aborted) setError(copy.noMoment);
    } finally {
      job.current = null;
      setBusy(false);
      setSearching(false);
    }
  }

  async function save() {
    if (!valid || job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setBusy(true);
    setError('');
    try {
      const blob = await exportClip(file, from, to, controller.signal);
      if (controller.signal.aborted) return;
      const link = document.createElement('a');
      link.download = file.name.replace(/\.[^.]+$/, '') + '-clip.mp4';
      link.href = URL.createObjectURL(blob);
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      link.click();
    } catch {
      if (!controller.signal.aborted) setError(copy.failed);
    } finally {
      job.current = null;
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label={copy.open}
      onClose={close}
      className="m-auto w-full max-w-xl rounded-ctl bg-sel p-5 text-inherit backdrop:bg-black/70"
    >
      <h2 className="truncate">{file.name}</h2>
      <video
        ref={video}
        controls
        playsInline
        onPause={() => {
          preview.current = false;
        }}
        className="my-3 max-h-[50vh] w-full bg-black"
        onError={() => setError(copy.unreadable)}
        onLoadedMetadata={({ currentTarget: p }) => {
          if (!Number.isFinite(p.duration)) {
            setError(copy.unreadable);
            return;
          }
          setDuration(p.duration);
          setEnd(String(selectedClip(file)?.end ?? Math.min(5, p.duration)));
        }}
        onTimeUpdate={({ currentTarget: p }) => {
          if (preview.current && valid && !p.paused && p.currentTime >= to) {
            p.pause();
            p.currentTime = to;
          }
        }}
      />
      <fieldset disabled={busy || !duration} className="flex flex-wrap gap-3">
        {([copy.start, copy.end] as const).map((label, i) => (
          <label key={label}>
            {label}
            <input
              className="ml-2 w-24 rounded border p-1"
              type="number"
              min="0"
              max={duration}
              step="any"
              value={i ? end : start}
              onChange={(e) => {
                const value = e.target.value;
                (i ? setEnd : setStart)(value);
                const p = video.current;
                if (p && value && Number(value) >= 0 && Number(value) <= duration) {
                  p.pause();
                  p.currentTime = Number(value);
                }
              }}
            />
          </label>
        ))}
      </fieldset>
      <label className="block">
        Карусель при экспорте
        <select
          disabled={busy}
          value={destination?.key ?? ''}
          onChange={(event) => {
            setTarget(event.target.value);
            setAfter(0);
          }}
        >
          <option value="">Без добавления</option>
          {jobs.map((job) => (
            <option key={job.key} value={job.key}>
              {job.number} {job.title}
            </option>
          ))}
        </select>
      </label>
      {destination && (
        <label>
          Позиция
          <select
            disabled={busy}
            value={Math.min(after, photos.length)}
            onChange={(event) => setAfter(Number(event.target.value))}
          >
            <option value={0}>Перед первым фото</option>
            {photos.map((_, index) => (
              <option key={index} value={index + 1}>
                После фото № {index + 1}
              </option>
            ))}
          </select>
        </label>
      )}
      <p role="status">
        {searching
          ? copy.searching + ' ' + progress + '%'
          : error || (duration > 0 && !valid ? copy.invalid : '')}
      </p>
      <button type="button" disabled={busy || !duration} onClick={() => void suggest()}>
        {copy.suggest}
      </button>
      <div className="mt-4 flex flex-wrap gap-4">
        <button
          type="button"
          disabled={busy || !valid}
          onClick={() => {
            selectClip(file, { start: from, end: to, target: destination?.key ?? '', after });
            close();
          }}
        >
          {clipSelection.keep}
        </button>
        {selectedClip(file) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              selectClip(file, undefined);
              close();
            }}
          >
            {clipSelection.remove}
          </button>
        )}
        <button
          type="button"
          disabled={!valid}
          onClick={() => {
            const p = video.current;
            if (p) {
              preview.current = true;
              p.currentTime = from;
              void p.play().catch(() => setError(copy.unreadable));
            }
          }}
        >
          {copy.play}
        </button>
        {busy ? (
          <button type="button" onClick={() => job.current?.abort()}>
            {copy.cancel}
          </button>
        ) : (
          <button type="button" disabled={!valid} onClick={() => void save()}>
            {copy.save}
          </button>
        )}
        <button type="button" onClick={close}>
          {copy.close}
        </button>
      </div>
    </dialog>
  );
}
