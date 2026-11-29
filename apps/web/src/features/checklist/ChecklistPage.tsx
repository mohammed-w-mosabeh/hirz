import { useQuery } from '@tanstack/react-query';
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
                <ItemRow key={i.key} item={i} onSet={(st) => void set(i, st)} />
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

function ItemRow({ item: i, onSet }: { item: ChecklistItem; onSet: (s: ChecklistState) => void }) {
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
        </p>
      </div>
      {i.applicable && !i.autoDone && (
        <Button variant="ghost" size="sm" onClick={() => onSet(i.state === 'na' ? 'todo' : 'na')}>
          {t(i.state === 'na' ? 'checklist.applies' : 'checklist.notApplicable')}
        </Button>
      )}
    </li>
  );
}
