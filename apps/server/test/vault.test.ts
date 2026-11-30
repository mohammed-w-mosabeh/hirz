import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getTableName } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analysisKeys, analyze } from '@hirz/analysis';
import { sqliteSchema } from '@hirz/db';
import { parseExport } from '@hirz/importers';
import type { DerivedEntry, ImportSummary, VaultOverview } from '@hirz/shared';
import type { TransportRequest } from '../src/egress/transport.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Zero-knowledge import (PLAN §5.1, ADR 0012). Fake upstream only. */

const fixture = (n: string) =>
  new Uint8Array(readFileSync(new URL(`../../../packages/importers/fixtures/${n}`, import.meta.url)));
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();
const WRAP = { kind: 'passphrase', credentialId: null, salt: 'A'.repeat(22), wrapped: 'B'.repeat(80) };
const CS = new Uint8Array(32).fill(3);

let h: Harness;
let c: Client;
let upstream: TransportRequest[];
const KNOWN: Record<string, number> = { 'Fixture-Reused-Pw1!': 42, password123: 99999 };

beforeEach(async () => {
  upstream = [];
  h = await makeHarness(
    {},
    {
      transport: async (req) => {
        upstream.push(req);
        const prefix = req.url.pathname.split('/').pop()!;
        const lines = Object.entries(KNOWN)
          .map(([p, n]) => [sha1(p), n] as const)
          .filter(([s]) => s.startsWith(prefix))
          .map(([s, n]) => `${s.slice(5)}:${n}`);
        lines.push(`${'F'.repeat(35)}:0`, '<script>bad</script>');
        return { status: 200, headers: {}, body: Buffer.from(lines.join('\r\n')) };
      },
    },
  );
  c = (await completeSetup(h)).c;
});
afterEach(async () => h.close());

const entry = (over: Partial<DerivedEntry> = {}): DerivedEntry => ({
  domain: 'example.com',
  usernameBidx: 'u'.repeat(16),
  strength: 4,
  crackBucket: 'centuries',
  lengthBucket: '16to19',
  pwnedCount: 0,
  reuseGroup: 'r'.repeat(16),
  urlInsecure: false,
  hasTotp: false,
  hasPasskey: false,
  pwModifiedAt: null,
  ...over,
});
const post = (entries: DerivedEntry[], sourceType = 'chromium') =>
  c.post('/api/v1/imports', { sourceType, via: 'web', entries, skipped: 0 });

describe('client secret wraps', () => {
  it('first wrap needs no re-auth; later ones do; last one cannot be removed except by reset', async () => {
    expect((await c.post('/api/v1/me/client-secret/wraps', WRAP)).statusCode).toBe(200);
    expect((await c.get('/api/v1/me')).json().user).toBeDefined();
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL').run();
    expect((await c.post('/api/v1/me/client-secret/wraps', WRAP)).json().code).toBe('reauth_required');
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = ?').run(Date.now());
    const { wraps } = (await c.get('/api/v1/me/client-secret')).json();
    expect(wraps).toHaveLength(1);
    expect(wraps[0]).toMatchObject({ kind: 'passphrase', salt: WRAP.salt, wrapped: WRAP.wrapped });
    expect((await c.req('DELETE', `/api/v1/me/client-secret/wraps/${wraps[0].id}`)).json().code).toBe(
      'conflict',
    );
    expect((await c.post('/api/v1/me/client-secret/reset', { confirm: true })).statusCode).toBe(204);
    expect((await c.get('/api/v1/me/client-secret')).json().wraps).toEqual([]);
  });

  it('validates wrap shape and PRF credential ownership', async () => {
    for (const bad of [
      { ...WRAP, wrapped: 'short' },
      { ...WRAP, salt: null },
      { ...WRAP, kind: 'prf' },
      { ...WRAP, kind: 'prf', credentialId: 'not-mine', salt: null },
      { ...WRAP, extra: 1 },
    ]) {
      expect((await c.post('/api/v1/me/client-secret/wraps', bad)).json().code, JSON.stringify(bad)).toBe(
        'validation',
      );
    }
    const [pk] = await h.ctx.credentials.passkeysFor((await c.get('/api/v1/me')).json().user.id);
    const ok = await c.post('/api/v1/me/client-secret/wraps', {
      ...WRAP,
      kind: 'prf',
      credentialId: pk!.credentialId,
      salt: null,
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe('imports', () => {
  it('requires a client secret first', async () => {
    expect((await post([entry()])).json().code).toBe('conflict');
  });

  it('rejects anything that is not a derived fact', async () => {
    await c.post('/api/v1/me/client-secret/wraps', WRAP);
    const bad: unknown[] = [
      { ...entry(), password: 'hunter2' },
      { ...entry(), username: 'alice' },
      { ...entry(), usernameBidx: 'alice@example.com' },
      { ...entry(), reuseGroup: 'hunter2hunter2hu!' },
      { ...entry(), domain: 'https://example.com/path?user=alice' },
      { ...entry(), strength: 7 },
      { ...entry(), lengthBucket: '13' },
    ];
    for (const e of bad) {
      const res = await c.post('/api/v1/imports', {
        sourceType: 'chromium',
        via: 'web',
        entries: [e],
        skipped: 0,
      });
      expect(res.json().code, JSON.stringify(e)).toBe('validation');
    }
    expect(
      (
        await c.post('/api/v1/imports', {
          sourceType: 'chromium',
          via: 'web',
          entries: [],
          skipped: 0,
          notes: 'x',
        })
      ).json().code,
    ).toBe('validation');
  });

  it('summarises, merges across managers and deletes', async () => {
    await c.post('/api/v1/me/client-secret/wraps', WRAP);
    const shared = entry({ reuseGroup: 'A'.repeat(16), pwnedCount: 3, strength: 1 });
    const a = (
      await post([
        shared,
        entry({ domain: 'other.org', usernameBidx: null, reuseGroup: 'A'.repeat(16), urlInsecure: true }),
      ])
    ).json() as ImportSummary;
    expect(a.summary).toMatchObject({
      weak: 1,
      pwned: 1,
      reusedGroups: 1,
      reusedEntries: 2,
      insecure: 1,
      pwnedChecked: true,
    });
    // Same login exported from Bitwarden, password changed since: one merged entry, newest wins.
    await post(
      [{ ...shared, strength: 4, pwnedCount: 0, reuseGroup: 'B'.repeat(16), pwModifiedAt: Date.now() }],
      'bitwarden',
    );
    let ov = (await c.get('/api/v1/vault/overview')).json() as VaultOverview;
    expect(ov).toMatchObject({ entries: 2, duplicatesMerged: 1, weak: 0, pwned: 0 });
    // A newer Chrome import replaces the older one (latest import per source).
    await post([entry({ domain: 'third.net' })]);
    ov = (await c.get('/api/v1/vault/overview')).json();
    expect(ov.entries).toBe(2);
    const list = (await c.get('/api/v1/imports')).json().imports as ImportSummary[];
    expect(list.map((i) => i.sourceType)).toEqual(['chromium', 'bitwarden', 'chromium']);
    expect((await c.req('DELETE', `/api/v1/imports/${list[0]!.id}`)).statusCode).toBe(204);
    ov = (await c.get('/api/v1/vault/overview')).json();
    // Back to the first Chrome import: example.com's password was since changed in Bitwarden, so
    // group A now only covers other.org and is no longer "reused".
    expect(ov).toMatchObject({ entries: 2, duplicatesMerged: 1, reusedGroups: [] });
  });
});

describe('re-import diffing (ADR 0021)', () => {
  const u = (ch: string) => ch.repeat(16);
  it('compares the merged vault before and after each import, counts only', async () => {
    await c.post('/api/v1/me/client-secret/wraps', WRAP);
    const first = (
      await post([
        entry({ domain: 'a.com', strength: 1, reuseGroup: u('x') }),
        entry({ domain: 'b.com', pwnedCount: 5, reuseGroup: u('x') }),
        entry({ domain: 'c.com', urlInsecure: true, reuseGroup: u('c') }),
        entry({ domain: 'd.com', reuseGroup: u('d') }),
        entry({ domain: null, reuseGroup: u('n') }),
      ])
    ).json() as ImportSummary;
    expect(first.summary.diff).toEqual({
      previous: null,
      added: 4,
      removed: 0,
      changed: 0,
      fixed: { breached: 0, weak: 0, reused: 0, insecure: 0 },
      regressed: { breached: 0, weak: 0, reused: 0, insecure: 0 },
    });
    // a.com: new strong unique password (weak + reused fixed); b.com: same password, breach check skipped;
    // c.com: https now; d.com gone; e.com new and reuses d.com's old password with f.com.
    const second = (
      await post([
        entry({ domain: 'a.com', strength: 4, reuseGroup: u('y') }),
        entry({ domain: 'b.com', pwnedCount: null, reuseGroup: u('x') }),
        entry({ domain: 'c.com', urlInsecure: false, reuseGroup: u('c'), strength: 2 }),
        entry({ domain: 'e.com', reuseGroup: u('z') }),
        entry({ domain: 'f.com', reuseGroup: u('z') }),
      ])
    ).json() as ImportSummary;
    expect(second.summary.diff).toEqual({
      previous: first.id,
      added: 2,
      removed: 1,
      changed: 1,
      fixed: { breached: 0, weak: 1, reused: 2, insecure: 1 },
      regressed: { breached: 0, weak: 1, reused: 0, insecure: 0 },
    });
    const listed = (await c.get('/api/v1/imports')).json().imports as ImportSummary[];
    expect(listed[0]!.summary.diff).toEqual(second.summary.diff);
    // Another manager only adds to the merged view; a re-check that finds a breach is a regression.
    const third = (
      await post(
        [entry({ domain: 'e.com', reuseGroup: u('z'), pwnedCount: 3, pwModifiedAt: Date.now() })],
        'firefox',
      )
    ).json() as ImportSummary;
    expect(third.summary.diff).toMatchObject({ previous: second.id, added: 0, removed: 0, changed: 0 });
    expect(third.summary.diff!.regressed.breached).toBe(1); // e.com: checked clean before, breached now
    expect(JSON.stringify(third.summary.diff)).not.toMatch(/\.com|uuuu|zzzz/);
  });
});

describe('pwned passwords proxy', () => {
  it('is off until the provider is enabled, then forwards only the prefix with padding and caches', async () => {
    expect((await c.get('/api/v1/pwned/range/5BAA6')).json().code).toBe('provider_disabled');
    await h.ctx.providers.update('pwned_passwords', { enabled: true }, 'test');
    const res = await c.get('/api/v1/pwned/range/5BAA6');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.body).not.toContain('<script>');
    expect(res.body.split('\n').every((l) => /^[0-9A-F]{35}:\d+$/.test(l))).toBe(true);
    expect(upstream[0]!.headers['add-padding']).toBe('true');
    expect(upstream[0]!.url.href).toBe('https://api.pwnedpasswords.com/range/5BAA6');
    await c.get('/api/v1/pwned/range/5BAA6');
    expect(upstream).toHaveLength(1);
    for (const bad of ['5baa6', '5BAA', '5BAA61', 'ZZZZZ', '..%2F']) {
      expect((await c.get(`/api/v1/pwned/range/${bad}`)).statusCode, bad).toBeGreaterThanOrEqual(400);
    }
  });
});

describe('zero-knowledge end to end (PLAN §5.1 item 4)', () => {
  it('imports every fixture through the real parser + analysis without plaintext reaching the server', async () => {
    await h.ctx.providers.update('pwned_passwords', { enabled: true }, 'test');
    await c.post('/api/v1/me/client-secret/wraps', WRAP);
    const keys = await analysisKeys(CS);
    const fetchRange = async (prefix: string) => {
      const res = await c.get(`/api/v1/pwned/range/${prefix}`);
      if (res.statusCode !== 200) throw new Error('range');
      return res.body;
    };
    const secrets = new Set<string>();
    const sent: string[] = [];
    for (const f of [
      'chromium.csv',
      'firefox.csv',
      'bitwarden.csv',
      'bitwarden.json',
      'keepassxc.csv',
      '1password.csv',
      'apple.csv',
      'protonpass.csv',
      'protonpass.json',
      'export.1pux',
    ]) {
      const r = await parseExport(fixture(f));
      for (const i of r.items)
        for (const s of [i.password, i.username]) if (s && s.length >= 6) secrets.add(s);
      const { entries } = await analyze(r.items, { keys, fetchRange });
      const body = { sourceType: r.source, via: 'web', entries, skipped: r.skipped };
      sent.push(JSON.stringify(body));
      expect((await c.post('/api/v1/imports', body)).statusCode, f).toBe(200);
    }
    const ov = (await c.get('/api/v1/vault/overview')).json() as VaultOverview;
    expect(ov.pwned).toBeGreaterThan(0);
    // The same login exported from every manager collapses into one entry (domain + username index).
    expect(ov.duplicatesMerged).toBeGreaterThanOrEqual(6);

    const db = Object.values(sqliteSchema)
      .flatMap((t) => h.ctx.h.sqlite!.client.prepare(`SELECT * FROM "${getTableName(t)}"`).all())
      .map((row) => JSON.stringify(row))
      .join('\n');
    const upstreamUrls = upstream.map((u) => u.url.href).join('\n');
    const haystacks = { db, logs: h.logs.join('\n'), payloads: sent.join('\n'), upstream: upstreamUrls };
    for (const s of secrets) {
      for (const [where, text] of Object.entries(haystacks)) {
        for (const form of [s, sha1(s), createHash('sha256').update(s).digest('hex')]) {
          expect(text.includes(form), `${where} contains a form of ${JSON.stringify(s)}`).toBe(false);
        }
        // Only 5-char prefixes of the SHA-1 ever leave: the full hash never does, nor 6+ chars.
        expect(text.includes(sha1(s).slice(0, 6)) && where === 'upstream', `${where} sha1 prefix`).toBe(
          false,
        );
      }
    }
  });
});
