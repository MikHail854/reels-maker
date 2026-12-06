import type { ExcludedItem, ExcludeReason, MediaItem } from '@trip-pack/core';
import { useCallback, useMemo, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { ExcludedThumb } from '../components/ExcludedThumb';
import { PhotoViewer, type ViewerAction } from '../components/PhotoViewer';
import {
  type ExcludedGroup,
  groupExcluded,
  isOpenable,
  openableIds,
  reasonKey,
  restoreOverrides,
} from '../excluded/groups';
import { NAV_BUTTON } from './navButton';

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
  /** Opens one photo alone, without actions (prd 3.11.5). */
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
  size?: 'sm';
  open?: () => void;
}) {
  const { ctx, itemId } = props;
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
    return <p className="text-xs text-neutral-600">{t('excluded.copyOf', { name: winner })}</p>;
  }
  return (
    <div className="flex items-center gap-2 text-xs text-neutral-600" data-testid="excluded-winner">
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
      className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-2"
      data-testid="excluded-item"
      data-item-id={entry.itemId}
    >
      <div className="flex items-start gap-2">
        <Thumb
          ctx={ctx}
          itemId={entry.itemId}
          decode={decodable}
          label={t('excluded.thumbLabel', { name, reason: t(reasonKey(group.reason)) })}
          {...(openable.has(entry.itemId) ? { open: () => ctx.onOpen(group, entry.itemId) } : {})}
        />
        <p className="min-w-0 flex-1 text-sm break-all">{name}</p>
      </div>
      <DuplicateCaption ctx={ctx} entry={entry} />
      {group.restorable && (
        <button
          type="button"
          onClick={() => ctx.onRestore(entry)}
          aria-label={t('excluded.restoreLabel', { name })}
          className="self-start rounded-md border border-neutral-900 px-3 py-1 text-sm font-medium hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          data-testid="excluded-restore"
        >
          {t('excluded.restore')}
        </button>
      )}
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
      className="flex flex-col gap-2"
      data-testid="excluded-group"
      data-reason={group.reason}
      data-count={group.items.length}
    >
      <h2 id={headingId} className="text-lg font-semibold">
        {t(reasonKey(group.reason))} · {group.items.length}
      </h2>
      <p className="text-sm text-neutral-600">
        {t(group.restorable ? 'excluded.restoreHint' : 'excluded.readonlyHint')}
      </p>
      <ul className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
        {group.items.slice(0, shown).map((entry) => (
          <ItemCard key={entry.itemId} ctx={ctx} group={group} entry={entry} openable={openable} />
        ))}
      </ul>
      {rest > 0 && (
        <button
          type="button"
          className={NAV_BUTTON}
          onClick={() => {
            setShown((n) => n + EXCLUDED_PAGE_SIZE);
          }}
          data-testid="excluded-show-more"
        >
          {t('excluded.showMore', { n: rest })}
        </button>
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
      <h2 className="text-lg font-semibold">{t(reasonKey(group.reason))}</h2>
      <p className="text-sm text-neutral-600" data-testid="excluded-out-of-range">
        {t('excluded.outOfRange', { n: group.items.length })}
      </p>
    </section>
  );
}

const NO_EXCLUDED: ReadonlyArray<ExcludedItem> = [];
const NO_ITEMS: ReadonlyArray<MediaItem> = [];
const NO_FILES: ReadonlyMap<string, File> = new Map();

/**
 * "Excluded" bin (prd 3.11.3): `plan.excluded` grouped by reason; restorable reasons have
 * «Вернуть» (→ `overrides.restored`, or un-confirming a `document` suspect); ingest exclusions are
 * read-only, `out_of_range` is a count. Files are never touched (prd 3.12.5).
 */
export function Excluded() {
  const excluded = useApp((s) => s.plan?.excluded ?? NO_EXCLUDED);
  const sessionItems = useApp((s) => s.session?.items ?? NO_ITEMS);
  const files = useApp((s) => s.session?.ingest.files ?? NO_FILES);
  const setOverrides = useApp((s) => s.setOverrides);
  const back = useApp((s) => s.back);
  const [announce, setAnnounce] = useState('');
  const [viewer, setViewer] = useState<Viewer | null>(null);

  const items = useMemo(() => new Map(sessionItems.map((i) => [i.id, i])), [sessionItems]);
  const groups = useMemo(() => groupExcluded(excluded), [excluded]);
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
  const viewerActions = (itemId: string): ViewerAction[] => {
    const entry = viewGroup?.items.find((e) => e.itemId === itemId);
    if (entry === undefined || viewGroup?.restorable !== true) return [];
    // prd 3.11.3: «Вернуть» from the preview, same overrides edit as the tile button
    return [
      {
        id: 'restore',
        label: t('excluded.restore'),
        closeAfter: true,
        onSelect: () => {
          onRestore(entry);
        },
      },
    ];
  };

  return (
    <section className="flex flex-col gap-4" data-testid="screen-excluded">
      <button type="button" className={NAV_BUTTON} onClick={back} data-testid="nav-back">
        {t('app.nav.back')}
      </button>
      <h1 className="text-2xl font-semibold">{t('excluded.title')}</h1>
      <p className="text-sm text-neutral-700">{t('excluded.intro')}</p>
      <p className="sr-only" aria-live="polite" data-testid="excluded-announce">
        {announce}
      </p>
      {groups.length === 0 ? (
        <p data-testid="excluded-empty">{t('excluded.empty')}</p>
      ) : (
        <p
          className="text-sm font-medium"
          data-testid="excluded-total"
          data-count={excluded.length}
        >
          {t('excluded.total', { n: excluded.length })}
        </p>
      )}
      {groups.map((group) =>
        group.reason === 'out_of_range' ? (
          <OutOfRange key={group.reason} group={group} />
        ) : (
          <GroupSection key={group.reason} ctx={ctx} group={group} />
        ),
      )}
      {viewer !== null && (
        <PhotoViewer
          itemIds={viewIds}
          startIndex={Math.max(0, viewIds.indexOf(viewer.itemId))}
          actionsFor={viewerActions}
          onClose={() => {
            setViewer(null);
          }}
        />
      )}
    </section>
  );
}
