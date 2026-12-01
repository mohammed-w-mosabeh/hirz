import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { Finding } from '@hirz/shared';
import { keys } from '../../lib/queries.ts';

/** Display name for a finding's subject (site label, breach title). */
export function useSubjectName() {
  const { t } = useTranslation();
  // First-strong isolates keep a Latin domain from reordering the Arabic sentence around it.
  return (f: Finding) =>
    `\u2068${
      f.kind === 'checklist_item'
        ? t(`checklist.items.${f.subject.id}.title`)
        : (f.subject.label ??
          f.subject.domain ??
          t(
            f.kind === 'id_handle_accounts'
              ? 'findings.aUsername'
              : f.subject.type === 'identity'
                ? 'findings.anEmail'
                : 'findings.unknownSubject',
          ))
    }\u2069`;
}

/** Finding details as translation variables (names are isolated so Latin text can't reorder Arabic). */
const detailVars = (f: Finding) =>
  Object.fromEntries(
    Object.entries(f.details)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .map(([k, v]) => [k, typeof v === 'string' ? `\u2068${v}\u2069` : v]),
  );

/** "What happened" headline. */
export function FindingTitle({ f }: { f: Finding }) {
  const { t } = useTranslation();
  const name = useSubjectName()(f);
  const raw = f.details.count ?? f.details.members; // members: pw_household_reused (ADR 0019)
  const count = typeof raw === 'number' ? raw : 0;
  const breach = typeof f.details.breach === 'string' ? `\u2068${f.details.breach}\u2069` : '';
  return <>{t(`findings.kind.${f.kind}.title`, { ...detailVars(f), name, count, breach })}</>;
}

/** Why it matters + how to fix, with the site's own guide when the datasets know one. */
export function FindingBody({ f }: { f: Finding }) {
  const { t } = useTranslation();
  const name = useSubjectName()(f);
  return (
    <div className="space-y-1 text-sm">
      <p className="text-fg-muted">{t(`findings.kind.${f.kind}.why`, { ...detailVars(f), name })}</p>
      <p>
        <span className="font-medium">{t('findings.howToFix')} </span>
        {f.kind === 'checklist_item'
          ? t(`checklist.items.${f.subject.id}.details`)
          : t(`findings.kind.${f.kind}.fix`, { ...detailVars(f), name })}
      </p>
      {f.fixUrl && (
        <a className="underline" href={f.fixUrl} target="_blank" rel="noreferrer noopener">
          {t('findings.openGuide')}
        </a>
      )}
    </div>
  );
}

/** Everything that depends on findings, invalidated together after an action. */
export function useRefreshProgress() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [keys.findings, keys.score, keys.week, keys.activity, keys.history, keys.breaches, keys.checklist].map(
        (k) => qc.invalidateQueries({ queryKey: k }),
      ),
    );
}
