import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CHECKLIST_SECTIONS, type Checklist, type ChecklistItem, type ChecklistState } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardTitle } from '../../components/ui/card.tsx';
import { useRefreshProgress } from '../findings/FindingText.tsx';
import { ProfilePicker } from './ProfilePicker.tsx';

/** Personal security checklist (PLAN §2.5, ADR 0015). */
export function ChecklistPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const refresh = useRefreshProgress();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [showAll, setShowAll] = useState(false);
  const q = useQuery({
    queryKey: keys.checklist,
    staleTime: 0,
    queryFn: () => api.get<Checklist>('/checklist'),
  });
  const set = async (item: ChecklistItem, state: ChecklistState) => {
    setError(null);
    try {
      await api.put(`/checklist/${item.key}`, { state });
      await Promise.all([q.refetch(), refresh()]);
    } catch (e) {
      setError(e);
    }
  };
  const adjust = async (
    item: ChecklistItem,
    body: { weight?: number | null; applicable?: boolean | null },
  ) => {
    setError(null);
    try {
      await api.put(`/checklist/${item.key}/override`, body);
      await Promise.all([q.refetch(), refresh(), qc.invalidateQueries({ queryKey: keys.profile })]);
    } catch (e) {
      setError(e);
    }
  };
  const data = q.data;
  const items = (data?.items ?? []).filter((i) => showAll || i.applicable);
  const hidden = (data?.items.length ?? 0) - (data?.items.filter((i) => i.applicable).length ?? 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('checklist.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('checklist.intro')}</p>
      </div>
      <Card>
        <ProfilePicker />
      </Card>
      <ErrorMessage error={error ?? q.error} />
      {data && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="flex-1 text-sm" data-testid="checklist-progress">
            {t('checklist.progress', {
              done: fmt.number(data.progress.done),
              total: fmt.number(data.progress.applicable),
            })}
          </p>
          {hidden > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setShowAll(!showAll)}>
              {t(showAll ? 'checklist.hideOther' : 'checklist.showOther', { count: hidden })}
            </Button>
          )}
        </div>
      )}
      {CHECKLIST_SECTIONS.map((s) => {
        const list = items.filter((i) => i.section === s);
        if (list.length === 0) return null;
        return (
          <Card key={s} className="space-y-3">
            <CardTitle>{t(`checklist.section.${s}`)}</CardTitle>
            <ul className="divide-y divide-border">
              {list.map((i) => (
                <ItemRow
                  key={i.key}
                  item={i}
                  onSet={(st) => void set(i, st)}
                  onAdjust={(b) => void adjust(i, b)}
                />
              ))}
            </ul>
          </Card>
        );
      })}
      <p className="text-xs text-fg-muted">
        {t('checklist.attribution')}{' '}
        <a
          className="underline"
          href="https://github.com/Lissy93/personal-security-checklist"
          target="_blank"
          rel="noreferrer noopener"
        >
          Personal Security Checklist
        </a>{' '}
        © Alicia Sykes ·{' '}
        <a
          className="underline"
          href="https://creativecommons.org/licenses/by/4.0/"
          target="_blank"
          rel="noreferrer noopener"
        >
          CC BY 4.0
        </a>{' '}
        / MIT. {t('checklist.adapted')}
      </p>
    </div>
  );
}

function ItemRow({
  item: i,
  onSet,
  onAdjust,
}: {
  item: ChecklistItem;
  onSet: (s: ChecklistState) => void;
  onAdjust: (b: { weight?: number | null; applicable?: boolean | null }) => void;
}) {
  const { t } = useTranslation();
  return (
    <li className="flex flex-wrap items-start gap-3 py-3" data-item={i.key} data-state={i.state}>
      <input
        type="checkbox"
        className="mt-1 size-4 accent-brand-700"
        checked={i.state === 'done'}
        disabled={i.autoDone || !i.applicable}
        aria-label={t(`checklist.items.${i.key}.title`)}
        onChange={(e) => onSet(e.target.checked ? 'done' : 'todo')}
      />
      <div className="min-w-0 flex-1 space-y-1">
        <p className={`font-medium ${i.state === 'na' ? 'text-fg-muted line-through' : ''}`}>
          {t(`checklist.items.${i.key}.title`)}
        </p>
        <p className="text-sm text-fg-muted">{t(`checklist.items.${i.key}.details`)}</p>
        <p className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <span>{t(`checklist.priority.${i.priority}`)}</span>
          {i.autoDone && (
            <span className="flex items-center gap-1 text-ok">
              <Sparkles aria-hidden className="size-3.5" />
              {t('checklist.autoDone')}
            </span>
          )}
          {!i.applicable && <span>{t('checklist.notForProfile')}</span>}
          {i.overridden && <span data-overridden>{t('checklist.adjusted')}</span>}
        </p>
        <ItemAdjust item={i} onAdjust={onAdjust} />
      </div>
      {i.applicable && !i.autoDone && (
        <Button variant="ghost" size="sm" onClick={() => onSet(i.state === 'na' ? 'todo' : 'na')}>
          {t(i.state === 'na' ? 'checklist.applies' : 'checklist.notApplicable')}
        </Button>
      )}
    </li>
  );
}

/** Per-item override (custom profile, ADR 0037): weight and whether it's part of the profile. */
function ItemAdjust({
  item: i,
  onAdjust,
}: {
  item: ChecklistItem;
  onAdjust: (b: { weight?: number | null; applicable?: boolean | null }) => void;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const title = t(`checklist.items.${i.key}.title`);
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-fg-muted">{t('checklist.adjust')}</summary>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1">
          {t('checklist.weight')}
          <select
            className="rounded-md border border-border bg-bg px-1 py-0.5"
            aria-label={t('checklist.weightFor', { item: title })}
            value={String(i.weight)}
            onChange={(e) => {
              const n = Number(e.target.value);
              onAdjust({ weight: n === i.defaultWeight ? null : n });
            }}
          >
            {[1, 2, 3, 4, 5].map((w) => (
              <option key={w} value={String(w)}>
                {fmt.number(w)}
                {w === i.defaultWeight ? ` (${t('profiles.custom.default')})` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            className="size-3.5 accent-brand-700"
            checked={i.applicable}
            aria-label={t('checklist.inProfileFor', { item: title })}
            onChange={(e) =>
              onAdjust({ applicable: e.target.checked === i.defaultApplicable ? null : e.target.checked })
            }
          />
          {t('checklist.inProfile')}
        </label>
      </div>
    </details>
  );
}
