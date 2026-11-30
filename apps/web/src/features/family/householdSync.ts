import type { HouseholdState } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { vaultWorker } from '../passwords/vaultClient.ts';

export interface SyncResult {
  /** Not in a household: nothing to do. */
  skipped: boolean;
  hasHrk: boolean;
  /** Members the HRK was sealed to in this run. */
  shared: number;
}

type Keys = { publicKey: string; hasHrk: boolean; hrkUnreadable: boolean };

/**
 * Household key upkeep after the vault is unlocked (ADR 0019). Publishes this member's public key,
 * opens their sealed HRK in the worker, and — for household admins — creates the first HRK or seals it
 * to members still waiting. Only public keys and sealed boxes reach the server.
 */
export async function syncHousehold(): Promise<SyncResult> {
  let { household } = await api.get<HouseholdState>('/household');
  if (!household) return { skipped: true, hasHrk: false, shared: 0 };

  let keys = await vaultWorker.call<Keys>({ op: 'household', sealedHrk: household.mySealedHrk });
  if (household.myBoxPublicKey !== keys.publicKey) {
    // New or changed key: the server drops a wrap sealed to the old one.
    household = (await api.put<HouseholdState>('/household/me/box-key', { publicKey: keys.publicKey }))
      .household!;
    keys = await vaultWorker.call<Keys>({ op: 'household', sealedHrk: household.mySealedHrk });
  }
  if (household.myRole !== 'admin') return { skipped: false, hasHrk: keys.hasHrk, shared: 0 };

  const me = household.members.find((m) => m.boxPublicKey === keys.publicKey);
  if (!keys.hasHrk && !household.members.some((m) => m.hasHrk) && me) {
    const first = await vaultWorker.call<{ sealed: string; forKey: string }>({ op: 'createHrk' });
    household = (await api.put<HouseholdState>(`/household/members/${me.userId}/hrk`, first)).household!;
    keys = { ...keys, hasHrk: true };
  }
  if (!keys.hasHrk) return { skipped: false, hasHrk: false, shared: 0 };

  const waiting = household.members
    .filter((m) => !m.hasHrk && m.boxPublicKey)
    .map((m) => ({ userId: m.userId, publicKey: m.boxPublicKey! }));
  if (waiting.length === 0) return { skipped: false, hasHrk: true, shared: 0 };
  const { seals } = await vaultWorker.call<{ seals: { userId: string; sealed: string; forKey: string }[] }>({
    op: 'sealFor',
    members: waiting,
  });
  let shared = 0;
  for (const s of seals) {
    try {
      await api.put(`/household/members/${s.userId}/hrk`, { sealed: s.sealed, forKey: s.forKey });
      shared++;
    } catch {
      // Their key changed meanwhile; the next unlock picks them up.
    }
  }
  return { skipped: false, hasHrk: true, shared };
}

/** Same fingerprint as `keyFingerprint` in @hirz/crypto, without pulling libsodium into the page. */
export async function fingerprint(publicKey: string): Promise<string> {
  const b = atob(
    publicKey.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (publicKey.length % 4)) % 4),
  );
  const bytes = Uint8Array.from(b, (c) => c.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).subarray(0, 10);
  const hex = [...digest]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return hex.match(/.{4}/g)!.join(' ');
}
