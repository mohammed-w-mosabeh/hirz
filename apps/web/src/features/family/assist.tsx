import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HandHelping } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AssistList, AssistSession, AssistView } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { FindingTitle } from '../findings/FindingText.tsx';

/** Household assist sessions (ADR 0041). */
export const assistQuery = {
  queryKey: keys.assist,
  queryFn: () => api.get<AssistList>('/household/assist'),
  refetchInterval: 30_000,
};

/** Member side, on every page: allow or decline a request, or end an active session. */
export function AssistBanner() {
  const { t } = useTranslation();
  const f = useFormat();
  const qc = useQueryClient();
  const q = useQuery(assistQuery);
  const [error, setError] = useState<unknown>(null);
  const mine = (q.data?.sessions ?? []).filter((s) => s.as === 'member');
  if (mine.length === 0) return null;
  const act = (s: AssistSession, what: 'accept' | 'end') => async () => {
    setError(null);
    try {
      qc.setQueryData(keys.assist, await api.post<AssistList>(`/household/assist/${s.id}/${what}`));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="space-y-2 p-4 pb-0" data-testid="assist-banner">
      <ErrorMessage error={error} />
      {mine.map((s) =>
        s.status === 'requested' ? (
          <Alert key={s.id} tone="warn">
            <strong className="block">{t('assist.request.title', { name: s.adminName })}</strong>
            <span className="block">{t('assist.request.body', { name: s.adminName })}</span>
            <span className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => void act(s, 'accept')()}>
                {t('assist.request.allow')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void act(s, 'end')()}>
                {t('assist.request.decline')}
              </Button>
            </span>
          </Alert>
        ) : (
          <Alert key={s.id} tone="info">
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span>{t('assist.active', { name: s.adminName, time: f.dateTime(s.expiresAt) })}</span>
              <Button size="sm" variant="secondary" onClick={() => void act(s, 'end')()}>
                {t('assist.end')}
              </Button>
            </span>
          </Alert>
        ),
      )}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>) => Promise<void>;

/** Admin side, under a member on the Family page. */
export function AssistControls({ memberId, name, run }: { memberId: string; name: string; run: Run }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery(assistQuery);
  const s = (q.data?.sessions ?? []).find((x) => x.as === 'admin' && x.memberId === memberId);
  const refresh = (l: AssistList) => qc.setQueryData(keys.assist, l);

  if (!s)
    return (
      <Button
        size="sm"
        variant="secondary"
        onClick={() =>
          void run(async () => refresh(await api.post<AssistList>(`/household/members/${memberId}/assist`)))
        }
      >
        <HandHelping aria-hidden className="size-4" />
        {t('assist.offer')}
      </Button>
    );
  const end = (
    <Button
      size="sm"
      variant="ghost"
      onClick={() =>
        void run(async () => refresh(await api.post<AssistList>(`/household/assist/${s.id}/end`)))
      }
    >
      {t(s.status === 'requested' ? 'assist.cancel' : 'assist.end')}
    </Button>
  );
  if (s.status === 'requested')
    return (
      <div
        className="flex w-full flex-wrap items-center gap-2 text-sm text-fg-muted"
        data-testid="assist-waiting"
      >
        {t('assist.waiting', { name })}
        {end}
      </div>
    );
  return <AssistPanel session={s} end={end} />;
}

function AssistPanel({ session, end }: { session: AssistSession; end: React.ReactNode }) {
  const { t } = useTranslation();
  const f = useFormat();
  const qc = useQueryClient();
  const key = [...keys.assist, session.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<AssistView>(`/household/assist/${session.id}`),
  });
  const [error, setError] = useState<unknown>(null);
  const change = async (fn: () => Promise<AssistView>) => {
    setError(null);
    try {
      qc.setQueryData(key, await fn());
    } catch (e) {
      setError(e);
      await qc.invalidateQueries({ queryKey: keys.assist });
    }
  };
  const v = q.data;
  return (
    <div className="mt-3 w-full space-y-4 rounded-xl border border-border p-4" data-testid="assist-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          {t('assist.helping', { name: session.memberName, time: f.dateTime(session.expiresAt) })}
        </p>
        {end}
      </div>
      <ErrorMessage error={error ?? q.error} />
      {v && (
        <>
          <section>
            <h4 className="font-medium">{t('assist.tasks')}</h4>
            {v.tasks.length === 0 ? (
              <p className="text-sm text-fg-muted">{t('assist.noTasks')}</p>
            ) : (
              <ul className="mt-1 divide-y divide-border">
                {v.tasks.map((task) => (
                  <li
                    key={task.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                  >
                    <span className={task.status === 'open' ? '' : 'text-fg-muted line-through'}>
                      <FindingTitle f={task.finding} />
                    </span>
                    {task.status === 'open' ? (
                      <span className="flex gap-2">
                        <Button
                          size="sm"
                          onClick={() =>
                            void change(() =>
                              api.patch<AssistView>(`/household/assist/${session.id}/tasks/${task.id}`, {
                                status: 'done',
                              }),
                            )
                          }
                        >
                          {t('assist.done')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void change(() =>
                              api.patch<AssistView>(`/household/assist/${session.id}/tasks/${task.id}`, {
                                status: 'skipped',
                              }),
                            )
                          }
                        >
                          {t('assist.skip')}
                        </Button>
                      </span>
                    ) : (
                      <span className="text-fg-muted">{t(`assist.status.${task.status}`)}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <h4 className="font-medium">{t('assist.checklist', { count: v.checklist.length })}</h4>
            <ul className="mt-1 divide-y divide-border">
              {v.checklist.map((i) => (
                <li
                  key={i.key}
                  className="flex flex-wrap items-start gap-3 py-2 text-sm"
                  data-assist-item={i.key}
                >
                  <input
                    type="checkbox"
                    className="mt-1 size-4 accent-brand-700"
                    aria-label={t(`checklist.items.${i.key}.title`)}
                    onChange={() =>
                      void change(() =>
                        api.put<AssistView>(`/household/assist/${session.id}/checklist/${i.key}`, {
                          state: 'done',
                        }),
                      )
                    }
                  />
                  <span className="flex-1">
                    <span className="block font-medium">{t(`checklist.items.${i.key}.title`)}</span>
                    <span className="block text-fg-muted">{t(`checklist.items.${i.key}.details`)}</span>
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void change(() =>
                        api.put<AssistView>(`/household/assist/${session.id}/checklist/${i.key}`, {
                          state: 'na',
                        }),
                      )
                    }
                  >
                    {t('checklist.notApplicable')}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
