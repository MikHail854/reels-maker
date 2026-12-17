import { t, tPlural } from '../app/i18n/ru';
import type { PickSource } from '../app/pickSources';
import { IconButton } from './ui/IconButton';
import { CloseIcon } from './ui/icons';

/** Sources of the selection, each with its file count and a remove button (prd 3.27.2). */
export function PickSourceList({
  sources,
  onRemove,
}: {
  readonly sources: ReadonlyArray<PickSource>;
  readonly onRemove: (id: number) => void;
}) {
  return (
    <ul aria-label={t('pick.sources')} className="flex flex-col" data-testid="pick-sources">
      {sources.map(({ id, folder, files }) => {
        const name = folder ?? t('pick.looseFiles');
        const count = tPlural('pick.sourceCount', files.length);
        return (
          <li
            key={id}
            className="flex items-center gap-3 border-b border-line py-1 text-sm"
            data-testid="pick-source"
            data-count={files.length}
          >
            <span className="min-w-0 flex-1 truncate" title={name}>
              {name}
            </span>
            <span className="shrink-0 text-soft">{count}</span>
            <IconButton
              label={t('pick.removeSource', { name, count })}
              icon={<CloseIcon />}
              onClick={() => {
                onRemove(id);
              }}
              data-testid="pick-source-remove"
            />
          </li>
        );
      })}
    </ul>
  );
}
