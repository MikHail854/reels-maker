import type { ExcludedItem, ExcludeReason, MediaItem } from '@trip-pack/core';
import { useCallback, useMemo, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { ExcludedThumb } from '../components/ExcludedThumb';
import { ClipEditor } from '../components/ClipEditor';
import { PhotoViewer } from '../components/PhotoViewer';
import { Button } from '../components/ui/Button';
import { FOCUS_RING } from '../components/ui/styles';
import {
  type ExcludedGroup,
  groupExcluded,
  isOpenable,
  openableIds,
  reasonKey,
  restoreOverrides,
} from '../excluded/groups';

/** Tiles rendered per group before «Показать ещё» (DOM size with up to 3000 items, prd 3.1.3). */
export const EXCLUDED_PAGE_SIZE = 60;

/** Opens the full-screen preview of `itemId` within its group (prd 3.11.5). */
type OpenPreview = (group: ExcludedGroup, itemId: string) => void;

/**
 * The open full-screen preview: a browsed group (its live list) and the item clicked, or a single
 * read-only photo (a near-duplicate's winner, prd 3.11.5).
 */
type Viewer =
  | { readonly kind: 'group'; readonly reason: ExcludeReason; readonly itemId: string }
  | { readonly kind: 'single'; readonly itemId: string };

/** Lookups shared by every tile of the bin. */
type BinContext = {
  readonly items: ReadonlyMap<string, MediaItem>;
  readonly files: ReadonlyMap<string, File>;
  readonly onRestore: (entry: ExcludedItem) => void;
  readonly onOpen: OpenPreview;
  /** Opens one photo alone (prd 3.11.5). */
  readonly onOpenSingle: (itemId: string) => void;
};

function nameOf(ctx: BinContext, itemId: string): string {
  return ctx.items.get(itemId)?.fileName ?? t('excluded.unknownFile');
}

/** Thumbnail of `itemId`; unreadable reasons never try a decode. */
function Thumb(props: {
  ctx: BinContext;
  itemId: string;
  decode: boolean;
  label: string;
  size?: 'sm' | 'fill';
  open?: () => void;
}) {
  const { ctx, itemId } = props;
  const file = ctx.files.get(itemId);
  if (file && ctx.items.get(itemId)?.kind === 'video' && props.size !== 'sm') {
    return <ClipEditor key={itemId} file={file} label={props.label} />;
  }
  return (
    <ExcludedThumb
      item={ctx.items.get(itemId)}
      decode={props.decode && ctx.files.has(itemId)}
      label={props.label}
      {...(props.size === undefined ? {} : { size: props.size })}
      {...(props.open === undefined ? {} : { onOpen: props.open })}
    />
  );
}

/** Caption of a duplicate: its winner (prd 3.11.3 "дубль кадра"; ingest copies). */
function DuplicateCaption({ ctx, entry }: { ctx: BinContext; entry: ExcludedItem }) {
  if (!('duplicateOf' in entry)) return null;
  const winner = nameOf(ctx, entry.duplicateOf);
  const winnerId = entry.duplicateOf;
  const openable = ctx.items.get(winnerId)?.kind === 'photo' && ctx.files.has(winnerId);
  if (entry.reason === 'exact_duplicate') {
    return <p className="text-xs text-soft">{t('excluded.copyOf', { name: winner })}</p>;
  }
  return (
    <div className="flex items-center gap-2 text-xs text-soft" data-testid="excluded-winner">
      <Thumb
        ctx={ctx}
        itemId={winnerId}
        decode
        label={winner}
        size="sm"
        {...(openable ? { open: () => ctx.onOpenSingle(winnerId) } : {})}
      />
      <span>
        {t('excluded.duplicateOf')}, {t('excluded.winner', { name: winner })}
      </span>
    </div>
  );
}

/**
 * «Вернуть» at the bottom centre of the tile (prd 3.22.9): shown on hover / keyboard focus for fine
 * pointers, always on touch screens (`pointer: coarse`); the hit area is 44 px on phones (Button
 * `sm`). The layer lets clicks through to the tile.
 */
const RESTORE_OVERLAY =
  'pointer-events-none absolute inset-x-0 bottom-2 flex justify-center opacity-0 transition-opacity group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 pointer-coarse:opacity-100';

function ItemCard(props: {
  ctx: BinContext;
  group: ExcludedGroup;
  entry: ExcludedItem;
  openable: ReadonlySet<string>;
}) {
  const { ctx, group, entry, openable } = props;
  const name = nameOf(ctx, entry.itemId);
  const decodable = isOpenable(group.reason); // unsupported / decode_failed never decode
  return (
    <li
      className="group/tile flex min-w-0 flex-col gap-1.5"
      data-testid="excluded-item"
      data-item-id={entry.itemId}
    >
      <div className="relative">
        <Thumb
          ctx={ctx}
          itemId={entry.itemId}
          decode={decodable}
          size="fill"
          label={t('excluded.thumbLabel', { name, reason: t(reasonKey(group.reason)) })}
          {...(openable.has(entry.itemId) ? { open: () => ctx.onOpen(group, entry.itemId) } : {})}
        />
        {group.restorable && (
          <div className={RESTORE_OVERLAY}>
            <Button
              size="sm"
              onClick={() => ctx.onRestore(entry)}
              aria-label={t('excluded.restoreLabel', { name })}
              className="pointer-events-auto shadow-seg"
              data-testid="excluded-restore"
            >
              {t('excluded.restore')}
            </Button>
          </div>
        )}
      </div>
      <p className="truncate text-xs text-soft" title={name}>
        {name}
      </p>
      <DuplicateCaption ctx={ctx} entry={entry} />
    </li>
  );
}

function GroupSection({ ctx, group }: { ctx: BinContext; group: ExcludedGroup }) {
  const [shown, setShown] = useState(EXCLUDED_PAGE_SIZE);
  const openable = useMemo(() => new Set(openableIds(group, ctx.items)), [group, ctx.items]);
  const headingId = `excluded-${group.reason}`;
  const rest = group.items.length - shown;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4"
      data-testid="excluded-group"
      data-reason={group.reason}
      data-count={group.items.length}
    >
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-xl font-semibold tracking-[-0.01em]">
          {t(reasonKey(group.reason))}
        </h2>
        <p className="text-sm text-soft">
          {t(group.restorable ? 'excluded.restoreHint' : 'excluded.readonlyHint')}
        </p>
      </div>
      <ul className="grid grid-cols-2 gap-x-3 gap-y-4 min-[480px]:grid-cols-3 sm:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-7">
        {group.items.slice(0, shown).map((entry) => (
          <ItemCard key={entry.itemId} ctx={ctx} group={group} entry={entry} openable={openable} />
        ))}
      </ul>
      {rest > 0 && (
        <Button
          className="self-start"
          onClick={() => {
            setShown((n) => n + EXCLUDED_PAGE_SIZE);
          }}
          data-testid="excluded-show-more"
        >
          {t('excluded.showMore', { n: rest })}
        </Button>
      )}
    </section>
  );
}

/** `out_of_range` is shown as a collapsed count (prd 3.11.3), never as tiles. */
function OutOfRange({ group }: { group: ExcludedGroup }) {
  return (
    <section
      className="flex flex-col gap-1"
      data-testid="excluded-group"
      data-reason={group.reason}
      data-count={group.items.length}
    >
      <h2 className="text-xl font-semibold tracking-[-0.01em]">{t(reasonKey(group.reason))}</h2>
      <p className="text-sm text-soft" data-testid="excluded-out-of-range">
        {t('excluded.outOfRange', { n: group.items.length })}
      </p>
    </section>
  );
}

/**
 * Reasons with counts (prd 3.22.9): a sidebar list from 1024 px (selected = `sel` background),
 * horizontal chips below it (selected = filled), 44 px high on phones.
 */
function ReasonList(props: {
  groups: ReadonlyArray<ExcludedGroup>;
  selected: ExcludeReason | null;
  onSelect: (reason: ExcludeReason) => void;
}) {
  return (
    <nav aria-label={t('excluded.reasons')} className="-mx-4 overflow-x-auto px-4 lg:mx-0 lg:px-0">
      <ul className="flex gap-2 pb-1 lg:flex-col lg:gap-0.5 lg:pb-0">
        {props.groups.map((group) => {
          const on = group.reason === props.selected;
          const look = on
            ? 'border-primary bg-primary text-primary-fg lg:border-transparent lg:bg-sel lg:font-medium lg:text-ink'
            : 'border-btn-line bg-btn text-btn-fg hover:bg-sel lg:border-transparent lg:bg-transparent lg:text-nav-fg';
          return (
            <li key={group.reason} className="shrink-0">
              <button
                type="button"
                aria-current={on ? 'true' : undefined}
                onClick={() => {
                  props.onSelect(group.reason);
                }}
                className={`flex h-11 w-full items-center gap-2 rounded-full border px-4 text-sm whitespace-nowrap transition-colors lg:h-auto lg:min-h-11 lg:justify-between lg:rounded-btn lg:px-3 lg:py-2 lg:whitespace-normal lg:text-left ${look} ${FOCUS_RING}`}
                data-testid="excluded-reason"
                data-reason={group.reason}
                data-count={group.items.length}
              >
                <span>{t(reasonKey(group.reason))}</span>
                <span className={`tabular-nums ${on ? '' : 'text-muted'}`}>
                  {group.items.length}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

const NO_EXCLUDED: ReadonlyArray<ExcludedItem> = [];
const NO_ITEMS: ReadonlyArray<MediaItem> = [];
const NO_FILES: ReadonlyMap<string, File> = new Map();

/**
 * "Excluded" bin (prd 3.11.3, layout prd 3.22.9): `plan.excluded` grouped by reason, one reason
 * shown at a time (picked in the sidebar / chips, default the first); restorable reasons have
 * «Вернуть» (→ `overrides.restored`, or un-confirming a `document` suspect); ingest exclusions are
 * read-only, `out_of_range` is a count. Files are never touched (prd 3.12.5).
 */
export function Excluded() {
  const excluded = useApp((s) => s.plan?.excluded ?? NO_EXCLUDED);
  const sessionItems = useApp((s) => s.session?.items ?? NO_ITEMS);
  const files = useApp((s) => s.session?.ingest.files ?? NO_FILES);
  const setOverrides = useApp((s) => s.setOverrides);
  const [pickedReason, setPickedReason] = useState<ExcludeReason | null>(null);
  const [announce, setAnnounce] = useState('');
  const [viewer, setViewer] = useState<Viewer | null>(null);

  const items = useMemo(() => new Map(sessionItems.map((i) => [i.id, i])), [sessionItems]);
  const groups = useMemo(() => groupExcluded(excluded), [excluded]);
  // The picked reason, else the first group (also when the picked one was emptied by restores).
  const selected = groups.find((g) => g.reason === pickedReason) ?? groups[0] ?? null;
  const onRestore = useCallback(
    (entry: ExcludedItem) => {
      setOverrides((o) => restoreOverrides(o, entry));
      const name = items.get(entry.itemId)?.fileName ?? t('excluded.unknownFile');
      setAnnounce(t('excluded.restored', { name }));
    },
    [items, setOverrides],
  );
  const ctx: BinContext = useMemo(
    () => ({
      items,
      files,
      onOpen: (group, itemId) => {
        setViewer({ kind: 'group', reason: group.reason, itemId });
      },
      onOpenSingle: (itemId) => {
        setViewer({ kind: 'single', itemId });
      },
      onRestore,
    }),
    [items, files, onRestore],
  );
  // Re-derived from the plan: a restored item leaves its group (the viewer follows the live list).
  const viewGroup =
    viewer?.kind === 'group' ? groups.find((g) => g.reason === viewer.reason) : undefined;
  const singleId = viewer?.kind === 'single' ? viewer.itemId : null;
  const viewIds = useMemo(() => {
    if (singleId !== null) return [singleId];
    return viewGroup === undefined ? [] : openableIds(viewGroup, items);
  }, [singleId, viewGroup, items]);
  return (
    <section
      className="flex flex-col gap-6 px-4 pt-4 pb-7 lg:flex-row lg:gap-0 lg:p-0"
      data-testid="screen-excluded"
    >
      {/* From 1024 px the same left column as on Review (prd 3.22.6.2). */}
      <aside className="flex flex-col gap-4 lg:sticky lg:top-16 lg:h-[calc(100dvh-4rem)] lg:w-[260px] lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-line lg:pt-7 lg:pr-4 lg:pb-7 lg:pl-7">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-2xl font-semibold tracking-[-0.02em]">{t('excluded.title')}</h1>
          <p
            className="text-sm text-soft"
            data-testid="excluded-total"
            data-count={excluded.length}
          >
            {t('excluded.intro', { n: excluded.length })}
          </p>
        </div>
        {groups.length > 0 && (
          <ReasonList
            groups={groups}
            selected={selected?.reason ?? null}
            onSelect={setPickedReason}
          />
        )}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col gap-4 lg:px-9 lg:py-7">
        <p className="sr-only" aria-live="polite" data-testid="excluded-announce">
          {announce}
        </p>
        {selected === null ? (
          <p className="text-soft" data-testid="excluded-empty">
            {t('excluded.empty')}
          </p>
        ) : selected.reason === 'out_of_range' ? (
          <OutOfRange group={selected} />
        ) : (
          <GroupSection key={selected.reason} ctx={ctx} group={selected} />
        )}
      </div>
      {viewer !== null && (
        <PhotoViewer
          itemIds={viewIds}
          startIndex={Math.max(0, viewIds.indexOf(viewer.itemId))}
          onClose={() => {
            setViewer(null);
          }}
        />
      )}
    </section>
  );
}
