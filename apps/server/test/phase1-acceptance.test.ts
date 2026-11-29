import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DerivedEntry, FindingList, Score, ScoreExplain, Week } from '@hirz/shared';
import { createContext } from '../src/context.ts';
import { restoreFromFile } from '../src/backup/service.ts';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/**
 * Phase 1 "done when" (PLAN §16), as one flow through the public API. Fake transport only:
 * a user imports a vault and sees breached/reused/weak/2FA findings, gets a score with explanation
 * and a 5-task weekly plan; a seeded new breach on one of their account domains triggers a
 * "service breached" ntfy alert; backup + restore round-trip passes.
 */

const PASS = 'phase one acceptance backup passphrase';
const WRAP = { kind: 'passphrase', credentialId: null, salt: 'A'.repeat(22), wrapped: 'B'.repeat(80) };
const SHARED = 's'.repeat(16);

const entry = (domain: string, over: Partial<DerivedEntry> = {}): DerivedEntry => ({
  domain,
  usernameBidx: `${domain[0]}`.repeat(16),
  strength: 4,
  crackBucket: 'centuries',
  lengthBucket: '16to19',
  pwnedCount: 0,
  reuseGroup: null,
  urlInsecure: false,
  hasTotp: false,
  hasPasskey: false,
  pwModifiedAt: null,
  ...over,
});

const hibpBreach = (name: string, domain: string) => ({
  Name: name,
  Title: name,
  Domain: domain,
  BreachDate: '2026-11-01',
  AddedDate: new Date().toISOString(),
  ModifiedDate: new Date().toISOString(),
  PwnCount: 1000,
  Description: `${name} was breached.`,
  DataClasses: ['Email addresses', 'Passwords'],
  IsVerified: true,
  IsFabricated: false,
  IsSensitive: false,
  IsRetired: false,
  IsSpamList: false,
  IsMalware: false,
  IsSubscriptionFree: false,
});

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('Phase 1 done-when', () => {
  it('import → findings → explained score → 5-task week → service-breached ntfy → backup/restore', async () => {
    const upstream = { catalog: [hibpBreach('OldBreach', 'old.example')] as object[] };
    const calls: TransportRequest[] = [];
    const json = (status: number, body: unknown): TransportResponse => ({
      status,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify(body)),
    });
    h = await makeHarness(
      { HIRZ_BACKUP_PASSPHRASE: PASS },
      {
        scryptLogN: 10,
        transport: async (req) => {
          calls.push(req);
          if (req.url.hostname === 'haveibeenpwned.com' && req.url.pathname === '/api/v3/breaches')
            return json(200, upstream.catalog);
          if (req.url.hostname === 'ntfy.example') return json(200, {});
          return json(500, {});
        },
      },
    );
    const { c } = await completeSetup(h);
    await c.post('/api/v1/me/client-secret/wraps', WRAP);

    // 1. Vault import (derived facts only, as the browser worker sends them).
    const imp = await c.post('/api/v1/imports', {
      sourceType: 'bitwarden',
      via: 'web',
      skipped: 0,
      entries: [
        entry('shop.example', { strength: 1, crackBucket: 'minutes', pwnedCount: 42, reuseGroup: SHARED }),
        entry('forum.example', { reuseGroup: SHARED }),
        entry('blog.example', { strength: 0, crackBucket: 'instant', lengthBucket: 'lt8' }),
        entry('gmail.com'),
        entry('github.com', { hasTotp: true }),
        entry('bank.example', { strength: 2, crackBucket: 'days' }),
      ],
    });
    expect(imp.statusCode, imp.body).toBe(200);

    // 2. Breached / reused / weak / 2FA findings.
    const kinds = new Set(
      ((await c.get('/api/v1/findings')).json() as FindingList).findings.map((f) => f.kind as string),
    );
    for (const k of ['pw_breached', 'pw_reused', 'pw_weak', 'twofa_missing']) expect(kinds, k).toContain(k);

    // 3. Score with an explanation that accounts for every lost point.
    const score = (await c.get('/api/v1/score')).json() as Score;
    expect(score.total).toBeGreaterThan(0);
    expect(score.total).toBeLessThan(100);
    const ex = (await c.get('/api/v1/score/explain')).json() as ScoreExplain;
    expect(ex.contributions.length).toBeGreaterThan(0);
    expect(ex.contributions.reduce((a, b) => a + b.pointsLost, 0)).toBeCloseTo(100 - score.total!, 0);

    // 4. A 5-task weekly plan.
    expect(((await c.get('/api/v1/tasks/week')).json() as Week).tasks).toHaveLength(5);

    // 5. ntfy channel; catalog baseline; a new breach on shop.example → "service breached" alert.
    await h.ctx.providers.update('ntfy', { enabled: true }, 'test');
    await h.ctx.providers.update('hibp_catalog', { enabled: true }, 'test');
    const ch = await c.post('/api/v1/notifications/channels', {
      name: 'Phone',
      config: { type: 'ntfy', server: 'https://ntfy.example', topic: 'hirz_acceptance' },
    });
    expect(ch.statusCode, ch.body).toBe(200);
    await h.ctx.breachService.syncCatalog(); // first sync is a baseline: no alerts
    await h.ctx.worker.runDue();
    expect(calls.filter((r) => r.url.hostname === 'ntfy.example')).toHaveLength(0);

    upstream.catalog.push(hibpBreach('ShopLeak', 'shop.example'));
    await h.ctx.breachService.syncCatalog();
    await h.ctx.worker.runDue();
    const alerts = calls.filter((r) => r.url.hostname === 'ntfy.example');
    expect(alerts).toHaveLength(1);
    const alert = JSON.parse(Buffer.from(alerts[0]!.body!).toString('utf8'));
    expect(alert).toMatchObject({ topic: 'hirz_acceptance', title: 'Hirz: a service you use was breached' });
    expect(JSON.stringify(alert)).not.toContain('shop.example'); // minimal detail by default
    const after = ((await c.get('/api/v1/findings')).json() as FindingList).findings;
    expect(after.some((f) => f.kind === 'service_breached' && f.subject.domain === 'shop.example')).toBe(
      true,
    );

    // 6. Backup, then lose data, then restore it.
    const backup = await h.ctx.backups.run();
    expect(backup.status).toBe('ok');
    expect(await h.ctx.backups.restoreTest()).toMatchObject({ result: 'ok' });
    const accounts = (await c.get('/api/v1/accounts')).json().accounts as { id: string; domain: string }[];
    for (const a of accounts) await c.req('DELETE', `/api/v1/accounts/${a.id}`);
    // Imported accounts are soft-deleted so a re-import doesn't resurrect them (ADR 0013).
    const live = <T extends { status: string }>(list: T[]) => list.filter((a) => a.status !== 'deleted');
    expect(live((await c.get('/api/v1/accounts')).json().accounts)).toEqual([]);
    const config = h.ctx.config;
    const file = join(config.backup!.dir, backup.target);
    await h.close();
    h = undefined;

    await restoreFromFile(config, file, { passphrase: PASS });
    const ctx = await createContext(config);
    try {
      const user = (await ctx.users.firstAdmin())!;
      expect(
        live(await ctx.accounts.forUser(user.id))
          .map((a) => a.domain)
          .sort(),
      ).toEqual(accounts.map((a) => a.domain).sort());
    } finally {
      await ctx.close();
    }
  });
});
