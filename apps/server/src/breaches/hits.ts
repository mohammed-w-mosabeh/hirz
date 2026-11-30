import type { InfostealerHit } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import type { UserRow } from '../repos/users.ts';

/** A user's infostealer hits with decrypted details; sites are matched to the account inventory. */
export async function listHits(
  ctx: Pick<AppContext, 'infostealer' | 'infostealerHits' | 'accounts'>,
  user: Pick<UserRow, 'id' | 'dekWrapped'>,
): Promise<InfostealerHit[]> {
  const rows = await ctx.infostealerHits.forUser(user.id);
  if (rows.length === 0) return [];
  const accounts = (await ctx.accounts.forUser(user.id)).filter((a) => a.status !== 'deleted');
  const accountFor = (domain: string) =>
    accounts.find(
      (a) => a.domain === domain || a.domain.endsWith(`.${domain}`) || domain.endsWith(`.${a.domain}`),
    )?.id ?? null;
  return Promise.all(
    rows.map(async (r) => {
      const d = await ctx.infostealer.readDetails(user, r);
      return {
        id: r.id,
        identityId: r.identityId,
        provider: r.provider as InfostealerHit['provider'],
        status: r.status,
        observedAt: r.observedAt,
        firstSeen: r.firstSeen,
        changedAt: r.changedAt,
        history: r.history,
        sites: (d.sites ?? []).map((domain) => ({ domain, accountId: accountFor(domain) })),
        os: d.os ?? null,
        computerName: d.computerName ?? null,
        services: d.services ?? null,
      };
    }),
  );
}
