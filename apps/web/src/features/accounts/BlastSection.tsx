import { useQuery } from '@tanstack/react-query';
import { AtSign, KeyRound, Phone } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BlastEdge, BlastNode, BlastRadius } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { keys } from '../../lib/queries.ts';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { TierBadge } from './TierBadge.tsx';

const ICON = { email: AtSign, phone: Phone, account: KeyRound } as const;
const MAX_HUBS = 8;
const MAX_PER_COLUMN = 12;

/** Blast-radius graph (PLAN §2.3, ADR 0027): the ranked list is the content, the drawing an aid. */
export function BlastSection({ version }: { version: string }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: [...keys.accounts, 'blast', version],
    queryFn: () => api.get<BlastRadius>('/accounts/blast-radius'),
  });
  const [selected, setSelected] = useState<string | null>(null);
  const b = q.data;
  if (!b || b.hubs.length === 0) return null;
  const byId = new Map(b.nodes.map((n) => [n.id, n]));
  const hubs = b.hubs.slice(0, MAX_HUBS).map((id) => byId.get(id)!);
  const current = byId.get(selected ?? hubs[0]!.id)!;
  return (
    <Card className="space-y-4" data-blast>
      <div>
        <CardTitle>{t('accounts.blast.title')}</CardTitle>
        <CardDescription>{t('accounts.blast.intro')}</CardDescription>
      </div>
      <ol className="space-y-1">
        {hubs.map((n) => {
          const Icon = ICON[n.kind];
          return (
            <li key={n.id}>
              <button
                type="button"
                aria-pressed={n.id === current.id}
                onClick={() => setSelected(n.id)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-surface-muted aria-pressed:bg-brand-50 dark:aria-pressed:bg-brand-800/30"
                data-hub={n.label}
              >
                <Icon aria-hidden className="size-4 shrink-0 text-fg-muted" />
                <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
                  {n.label}
                </span>
                {n.tier && <TierBadge tier={n.tier} />}
                <span className="shrink-0 text-xs text-fg-muted">
                  {t('accounts.blast.reach', { count: n.reach, critical: n.criticalReach })}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <Neighbourhood b={b} hub={current} />
      <p className="text-xs text-fg-muted">{t('accounts.blast.note')}</p>
    </Card>
  );
}

/** Two levels out from one hub, as columns joined by lines. */
function Neighbourhood({ b, hub }: { b: BlastRadius; hub: BlastNode }) {
  const { t } = useTranslation();
  const byId = new Map(b.nodes.map((n) => [n.id, n]));
  const from = (id: string) => b.edges.filter((e) => e.from === id && e.kind !== 'sms_2fa');
  const l1 = [...new Set(from(hub.id).map((e) => e.to))].slice(0, MAX_PER_COLUMN);
  const l2 = [...new Set(l1.flatMap((id) => from(id).map((e) => e.to)))]
    .filter((id) => id !== hub.id && !l1.includes(id))
    .slice(0, MAX_PER_COLUMN);
  const cols = [[hub.id], l1, l2].filter((c) => c.length);
  const ROW = 28;
  const COL = 220;
  const height = Math.max(...cols.map((c) => c.length)) * ROW + 8;
  const pos = new Map<string, { x: number; y: number }>();
  cols.forEach((c, ci) =>
    c.forEach((id, ri) => pos.set(id, { x: ci * COL, y: 4 + ri * ROW + (height - c.length * ROW) / 2 })),
  );
  const lines: (BlastEdge & { a: { x: number; y: number }; z: { x: number; y: number } })[] = [];
  for (const e of b.edges) {
    const a = pos.get(e.from);
    const z = pos.get(e.to);
    if (a && z && z.x > a.x && e.kind !== 'sms_2fa') lines.push({ ...e, a, z });
  }
  const label = (id: string) => byId.get(id)?.label ?? '';
  return (
    <div className="overflow-x-auto" dir="ltr">
      <svg
        role="img"
        aria-label={t('accounts.blast.graphLabel', { name: hub.label, count: hub.reach })}
        width={cols.length * COL}
        height={height}
        className="text-xs"
      >
        {lines.map((l) => (
          <line
            key={`${l.from}-${l.to}-${l.kind}`}
            x1={l.a.x + 180}
            y1={l.a.y + 10}
            x2={l.z.x}
            y2={l.z.y + 10}
            className={l.kind === 'vault' ? 'stroke-warn' : 'stroke-border'}
            strokeWidth={1.5}
          />
        ))}
        {[...pos].map(([id, p]) => {
          const n = byId.get(id)!;
          return (
            <g key={id} transform={`translate(${p.x},${p.y})`}>
              <rect
                width={180}
                height={20}
                rx={6}
                className={
                  n.tier === 'critical' ? 'fill-danger/15 stroke-danger' : 'fill-surface-muted stroke-border'
                }
              />
              <text x={8} y={14} className="fill-fg">
                {label(id).length > 26 ? `${label(id).slice(0, 25)}…` : label(id)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
