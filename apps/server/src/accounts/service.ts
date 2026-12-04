import { newId } from '@hirz/db';
import type {
  Account,
  AccountList,
  ExtensionDigest,
  Recovery,
  SiteSupport,
  SpofReport,
  TwofaMethod,
} from '@hirz/shared';
import type { AccountRow, AccountsRepo } from '../repos/accounts.ts';
import type { SecurityKeysRepo } from '../repos/security-keys.ts';
import { accountNotesAad } from '../repos/accounts.ts';
import type { BreachesRepo } from '../repos/breaches.ts';
import type { IdentitiesRepo } from '../repos/identities.ts';
import type { UserRow } from '../repos/users.ts';
import type { VaultRepo } from '../repos/vault.ts';
import { effectiveMethods, hardening, smsSpof, type KeyFacts, type VaultFacts } from './analyze.ts';
import { lookupSite, type DeletionSite, type PasskeySite, type TwofaSite } from './datasets.ts';
import type { DatasetSync } from './dataset-sync.ts';
import { domainAndParents, suggestTier, type TierTable } from './tiers.ts';

type User = Pick<UserRow, 'id' | 'dekWrapped' | 'settingsJson'>;

export interface AccountServiceDeps {
  accounts: AccountsRepo;
  securityKeys: SecurityKeysRepo;
  vault: VaultRepo;
  identities: IdentitiesRepo;
  breaches: BreachesRepo;
  datasets: DatasetSync;
  tiers: TierTable;
  encryptFor(user: User, value: string, aad: ReturnType<typeof accountNotesAad>): Promise<Buffer>;
  decryptFor(user: User, blob: Uint8Array, aad: ReturnType<typeof accountNotesAad>): Promise<string>;
}

export const EMPTY_RECOVERY: Recovery = {
  emailIdentityId: null,
  phoneIdentityId: null,
  codesStored: false,
  verified: false,
};
const NO_SITE: SiteSupport = { twofa: null, passkeys: null, deletion: null };
const keyOf = (domain: string, bidx: string | null) => `${domain}|${bidx ?? ''}`;

/** Carrier port-out lock confirmations live in the user's settings (ADR 0013). */
export const carrierLocked = (u: Pick<UserRow, 'settingsJson'>): Set<string> => {
  const v = u.settingsJson.carrierLocked;
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
};

/** Account inventory (PLAN §2.3, ADR 0013). */
export class AccountService {
  private readonly d: AccountServiceDeps;
  constructor(deps: AccountServiceDeps) {
    this.d = deps;
  }

  newRow(userId: string, domain: string, now = Date.now()): AccountRow {
    return {
      id: newId('acc'),
      userId,
      householdId: null,
      domain,
      label: domain,
      identityId: null,
      usernameBidx: null,
      tier: suggestTier(this.d.tiers, domain).tier,
      tierSource: 'auto',
      twofaMethods: [],
      twofaPhoneId: null,
      smsFallback: false,
      recovery: EMPTY_RECOVERY,
      status: 'active',
      lastReviewedAt: null,
      notesEnc: null,
      source: 'manual',
      edited: false,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * Bring import-sourced accounts in line with the merged vault view: create missing ones, link
   * entries, drop unedited accounts no import mentions any more.
   */
  async syncFromVault(userId: string, now = Date.now()): Promise<{ created: number; removed: number }> {
    const { merged } = await this.d.vault.mergedEntries(userId);
    const groups = new Map<string, { domain: string; bidx: string | null; ids: string[] }>();
    for (const e of merged) {
      if (!e.domain) continue;
      const k = keyOf(e.domain, e.usernameBidx);
      const g = groups.get(k) ?? groups.set(k, { domain: e.domain, bidx: e.usernameBidx, ids: [] }).get(k)!;
      g.ids.push(e.id);
    }
    const existing = new Map(
      (await this.d.accounts.forUser(userId))
        .filter((a) => a.source === 'import')
        .map((a) => [keyOf(a.domain, a.usernameBidx), a]),
    );
    const fresh: AccountRow[] = [];
    for (const [k, g] of groups) {
      if (existing.has(k)) continue;
      fresh.push({ ...this.newRow(userId, g.domain, now), usernameBidx: g.bidx, source: 'import' });
    }
    await this.d.accounts.insert(fresh);
    for (const a of fresh) existing.set(keyOf(a.domain, a.usernameBidx), a);
    for (const [k, g] of groups) await this.d.accounts.linkEntries(existing.get(k)!.id, g.ids);
    const orphans = [...existing].filter(([k, a]) => !groups.has(k) && !a.edited).map(([, a]) => a.id);
    await this.d.accounts.delete(orphans);
    return { created: fresh.length, removed: orphans.length };
  }

  private async vaultFacts(userId: string): Promise<Map<string, VaultFacts>> {
    const out = new Map<string, VaultFacts>();
    for (const e of (await this.d.vault.mergedEntries(userId)).merged) {
      if (!e.accountId) continue;
      const cur = out.get(e.accountId) ?? { hasTotp: false, hasPasskey: false };
      out.set(e.accountId, { hasTotp: cur.hasTotp || e.hasTotp, hasPasskey: cur.hasPasskey || e.hasPasskey });
    }
    return out;
  }

  /** Enrolled keys per account: ids and which kinds (ADR 0022). */
  private async keyFacts(userId: string): Promise<Map<string, KeyFacts & { ids: string[] }>> {
    const kinds = new Map((await this.d.securityKeys.forUser(userId)).map((k) => [k.id, k.kind]));
    const out = new Map<string, KeyFacts & { ids: string[] }>();
    for (const e of await this.d.securityKeys.enrollments(userId)) {
      const kind = kinds.get(e.keyId);
      if (!kind) continue;
      const cur = out.get(e.accountId) ?? { hardware: false, provider: false, ids: [] };
      cur.ids.push(e.keyId);
      if (kind === 'hardware') cur.hardware = true;
      else cur.provider = true;
      out.set(e.accountId, cur);
    }
    return out;
  }

  private async siteMaps(domains: string[]) {
    const rows = await this.d.accounts.datasetRows(domains.flatMap(domainAndParents));
    const twofa = new Map<string, TwofaSite>();
    const passkeys = new Map<string, PasskeySite>();
    const deletion = new Map<string, DeletionSite>();
    for (const r of rows) {
      if (r.dataset === 'twofa') twofa.set(r.domain, r.data as unknown as TwofaSite);
      else if (r.dataset === 'passkeys') passkeys.set(r.domain, r.data as unknown as PasskeySite);
      else deletion.set(r.domain, r.data as unknown as DeletionSite);
    }
    return (domain: string): SiteSupport =>
      twofa.size || passkeys.size || deletion.size
        ? {
            twofa: lookupSite(twofa, domain),
            passkeys: lookupSite(passkeys, domain),
            deletion: lookupSite(deletion, domain),
          }
        : NO_SITE;
  }

  private async breachIndex() {
    const byDomain = new Map<string, Account['knownBreaches']>();
    for (const b of await this.d.breaches.withDomain()) {
      if (!b.domain || b.flags.fabricated || b.flags.spamList) continue;
      const d = b.domain.toLowerCase();
      (byDomain.get(d) ?? byDomain.set(d, []).get(d)!).push({
        name: b.name,
        title: b.title,
        breachDate: b.breachDate,
      });
    }
    return (domain: string) => domainAndParents(domain).flatMap((d) => byDomain.get(d) ?? []);
  }

  /** Identity references that no longer exist (or aren't the user's) read as null. */
  private async identityIds(userId: string): Promise<Set<string>> {
    return new Set((await this.d.identities.forUser(userId)).map((i) => i.id));
  }

  async readPrivate(user: User, row: AccountRow): Promise<{ notes: string; codesLocation: string }> {
    if (!row.notesEnc) return { notes: '', codesLocation: '' };
    const v = JSON.parse(await this.d.decryptFor(user, row.notesEnc, accountNotesAad(row.id))) as {
      notes?: unknown;
      codesLocation?: unknown;
    };
    return {
      notes: typeof v.notes === 'string' ? v.notes : '',
      codesLocation: typeof v.codesLocation === 'string' ? v.codesLocation : '',
    };
  }

  async sealPrivate(user: User, id: string, p: { notes: string; codesLocation: string }) {
    if (!p.notes && !p.codesLocation) return null;
    return this.d.encryptFor(user, JSON.stringify(p), accountNotesAad(id));
  }

  private normalize(row: AccountRow, ids: Set<string>, vault: VaultFacts | null, keys: KeyFacts | null) {
    const ref = (v: string | null) => (v && ids.has(v) ? v : null);
    const suggested = suggestTier(this.d.tiers, row.domain);
    return {
      tier: row.tierSource === 'auto' ? suggested.tier : row.tier,
      suggested,
      methods: effectiveMethods(row.twofaMethods, vault, keys),
      recovery: {
        ...EMPTY_RECOVERY,
        ...row.recovery,
        emailIdentityId: ref(row.recovery.emailIdentityId),
        phoneIdentityId: ref(row.recovery.phoneIdentityId),
      },
      twofaPhoneId: ref(row.twofaPhoneId),
    };
  }

  /** The browser extension's digest (ADR 0047): site datasets in full, the user's accounts minimal. */
  async extensionDigest(user: User, now = Date.now()): Promise<ExtensionDigest> {
    const [tw, pk, rows, facts, keys] = await Promise.all([
      this.d.accounts.datasetAll('twofa'),
      this.d.accounts.datasetAll('passkeys'),
      this.d.accounts.forUser(user.id),
      this.vaultFacts(user.id),
      this.keyFacts(user.id),
    ]);
    const twofa: ExtensionDigest['twofa'] = {};
    for (const r of tw) twofa[r.domain] = (r.data as unknown as TwofaSite).methods;
    const passkeys: ExtensionDigest['passkeys'] = {};
    for (const r of pk) {
      const p = r.data as unknown as PasskeySite;
      passkeys[r.domain] = p.passwordless ? 'passwordless' : 'mfa';
    }
    const ids = new Set<string>();
    const accounts = rows
      .filter((r) => r.status === 'active')
      .map((row) => {
        const n = this.normalize(row, ids, facts.get(row.id) ?? null, keys.get(row.id) ?? null);
        return { domain: row.domain, tier: n.tier, methods: n.methods };
      });
    return { generatedAt: now, twofa, passkeys, accounts };
  }

  /** `withPrivate: false` skips decrypting notes (the findings engine never needs them). */
  async list(user: User, { withPrivate = true } = {}): Promise<AccountList> {
    const rows = await this.d.accounts.forUser(user.id);
    const [facts, ids, site, breaches, keys] = await Promise.all([
      this.vaultFacts(user.id),
      this.identityIds(user.id),
      this.siteMaps(rows.map((r) => r.domain)),
      this.breachIndex(),
      this.keyFacts(user.id),
    ]);
    const accounts = await Promise.all(
      rows.map(async (row): Promise<Account> => {
        const vault = facts.get(row.id) ?? null;
        const k = keys.get(row.id) ?? null;
        const n = this.normalize(row, ids, vault, k);
        const s = site(row.domain);
        return {
          id: row.id,
          shared: row.householdId !== null,
          domain: row.domain,
          label: row.label,
          identityId: ref(row.identityId, ids),
          tier: n.tier,
          tierSource: row.tierSource,
          suggestedTier: n.suggested.tier,
          category: n.suggested.category,
          twofaMethods: row.twofaMethods as TwofaMethod[],
          effectiveMethods: n.methods,
          keyIds: k?.ids ?? [],
          smsFallback: row.smsFallback,
          twofaPhoneId: n.twofaPhoneId,
          recovery: n.recovery,
          ...(withPrivate ? await this.readPrivate(user, row) : { notes: '', codesLocation: '' }),
          status: row.status,
          source: row.source,
          inVault: vault !== null,
          lastReviewedAt: row.lastReviewedAt,
          site: s,
          knownBreaches: breaches(row.domain),
          hardening:
            n.tier === 'critical'
              ? hardening({ methods: n.methods, smsFallback: row.smsFallback, recovery: n.recovery }, s)
              : null,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      }),
    );
    return {
      accounts,
      datasets: {
        twofaSyncedAt: await this.d.datasets.syncedAt('twofa'),
        passkeysSyncedAt: await this.d.datasets.syncedAt('passkeys'),
      },
    };
  }

  async spof(user: User): Promise<SpofReport> {
    const rows = await this.d.accounts.forUser(user.id);
    const [facts, ids, keys] = await Promise.all([
      this.vaultFacts(user.id),
      this.identityIds(user.id),
      this.keyFacts(user.id),
    ]);
    const analyzable = rows.map((row) => {
      const n = this.normalize(row, ids, facts.get(row.id) ?? null, keys.get(row.id) ?? null);
      return {
        id: row.id,
        domain: row.domain,
        label: row.label,
        tier: n.tier,
        status: row.status,
        methods: n.methods,
        smsFallback: row.smsFallback,
        twofaPhoneId: n.twofaPhoneId,
        recovery: n.recovery,
      };
    });
    return { groups: smsSpof(analyzable, carrierLocked(user)) };
  }
}

const ref = (v: string | null, ids: Set<string>) => (v && ids.has(v) ? v : null);
