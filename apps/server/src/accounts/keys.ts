import type { SecurityKey } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { keyLocationAad } from '../repos/security-keys.ts';
import type { UserRow } from '../repos/users.ts';

/** A user's security keys with decrypted locations and enrolled accounts (ADR 0022). */
export async function listSecurityKeys(
  ctx: Pick<AppContext, 'securityKeys' | 'decryptFor'>,
  user: Pick<UserRow, 'id' | 'dekWrapped'>,
): Promise<SecurityKey[]> {
  const byKey = new Map<string, string[]>();
  for (const e of await ctx.securityKeys.enrollments(user.id))
    (byKey.get(e.keyId) ?? byKey.set(e.keyId, []).get(e.keyId)!).push(e.accountId);
  return Promise.all(
    (await ctx.securityKeys.forUser(user.id)).map(async (k) => ({
      id: k.id,
      kind: k.kind,
      label: k.label,
      model: k.model ?? '',
      location: k.locationEnc ? await ctx.decryptFor(user, k.locationEnc, keyLocationAad(k.id)) : '',
      accountIds: (byKey.get(k.id) ?? []).sort(),
      addedAt: k.addedAt,
      updatedAt: k.updatedAt,
    })),
  );
}
