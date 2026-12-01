import type { Account, BlastRadius } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { identityAad } from '../repos/identities.ts';
import type { UserRow } from '../repos/users.ts';
import { blastRadius, type BlastIdentity } from './blast.ts';

/** The user's blast-radius graph from their accounts and (decrypted) identities (ADR 0027). */
export async function blastFor(
  ctx: Pick<AppContext, 'accountService' | 'identities' | 'decryptFor'>,
  user: Pick<UserRow, 'id' | 'dekWrapped' | 'settingsJson'>,
  accounts?: readonly Account[],
): Promise<BlastRadius> {
  const list = accounts ?? (await ctx.accountService.list(user, { withPrivate: false })).accounts;
  const rows = await ctx.identities.forUser(user.id);
  const identities: BlastIdentity[] = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      type: r.type,
      value: await ctx.decryptFor(user, r.valueEnc, identityAad(r.id)),
      label: r.label,
    })),
  );
  return blastRadius(list, identities);
}
