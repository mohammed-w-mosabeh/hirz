import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { importCreateSchema } from '@hirz/shared';
import type { WorkerRequest, WorkerResponse } from './protocol.ts';

/**
 * The zero-knowledge import worker (PLAN §5.1, ADR 0012), run in-process with the real analysis, crypto
 * and importer packages. What must hold:
 *  - plaintext passwords and the Client Secret never leave the worker (not in results, errors or fetches);
 *  - only 5-hex-character SHA-1 prefixes reach the range endpoint, and only when asked;
 *  - lock really forgets: every keyed operation after it fails with `locked`;
 *  - a wrong secret is `wrong_secret`, never a crash or a partial unlock;
 *  - household keys: the HRK is sealed only to the keys given, and an unreadable seal is reported.
 */

const PASSWORDS = ['correct-horse-battery-staple-91!', 'hunter2', 'Tr0ub4dor&3', 'hunter2'];
const CSV = [
  'name,url,username,password',
  `GitHub,https://github.com/login,alice@example.test,${PASSWORDS[0]}`,
  `Bank,https://bank.example.com,alice,${PASSWORDS[1]}`,
  `Mail,https://mail.example.org,alice@example.test,${PASSWORDS[2]}`,
  `Forum,https://forum.example.net,alice,${PASSWORDS[3]}`,
].join('\n');

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();

type Posted = WorkerResponse;
let posted: Posted[] = [];
let fetches: string[] = [];
let onmessage: (ev: { data: WorkerRequest }) => Promise<void>;
let nextId = 1;

async function call(req: Omit<WorkerRequest, 'id'> & Record<string, unknown>): Promise<Posted> {
  const id = nextId++;
  await onmessage({ data: { ...req, id } as WorkerRequest });
  const final = posted.filter((p) => p.id === id && !p.progress);
  expect(final).toHaveLength(1);
  return final[0]!;
}
const file = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

beforeAll(async () => {
  const self = {
    postMessage: (m: Posted) => posted.push(structuredClone(m)),
    onmessage: null as unknown,
  };
  vi.stubGlobal('self', self);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      fetches.push(String(url));
      const prefix = String(url).split('/').pop()!;
      // hunter2 is "pwned" 17 times; everything else unseen.
      const h = sha1('hunter2');
      const body = h.startsWith(prefix) ? `${h.slice(5)}:17\r\n0000000000000000000000000000000000A:1` : '';
      return new Response(body, { status: 200 });
    }),
  );
  await import('./import.worker.ts');
  onmessage = self.onmessage as typeof onmessage;
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  posted = [];
  fetches = [];
});

/** Nothing in `blob` may contain a plaintext password or the CS bytes. */
function assertNoSecrets(blob: unknown, cs?: Uint8Array) {
  const s = JSON.stringify(blob);
  for (const p of PASSWORDS) expect(s).not.toContain(p);
  for (const p of PASSWORDS) expect(s.toUpperCase()).not.toContain(sha1(p)); // nor full hashes
  if (cs) expect(s).not.toContain(Buffer.from(cs).toString('base64url'));
}

describe('import worker', () => {
  const userId = 'u_test';
  let wrapped = '';
  let salt: string | null = null;

  it('refuses keyed operations while locked', async () => {
    await call({ op: 'lock' });
    for (const req of [
      { op: 'import', file: file(CSV), source: null, checkPwned: false },
      { op: 'wrap', kind: 'passphrase', secret: 'x', userId },
      { op: 'household', sealedHrk: null },
      { op: 'createHrk' },
      { op: 'sealFor', members: [] },
    ]) {
      expect((await call(req)).error, req.op).toBe('locked');
    }
  });

  it('creates a Client Secret wrapped under a passphrase and unlocks with it', async () => {
    const r = await call({ op: 'create', kind: 'passphrase', secret: 'a long passphrase for tests', userId });
    expect(r.error).toBeUndefined();
    const res = r.result as { wrapped: string; salt: string | null };
    expect(res.salt).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    wrapped = res.wrapped;
    salt = res.salt;
    await call({ op: 'lock' });
    const u = await call({
      op: 'unlock',
      kind: 'passphrase',
      secret: 'a long passphrase for tests',
      salt,
      wrapped,
      userId,
    });
    expect(u.result).toEqual({ unlocked: true });
  });

  it('a wrong passphrase, wrong user or tampered wrap is wrong_secret and stays locked', async () => {
    await call({ op: 'lock' });
    const bad = [
      { secret: 'not the passphrase', wrapped, userId },
      { secret: 'a long passphrase for tests', wrapped, userId: 'u_other' }, // AAD binds the user
      { secret: 'a long passphrase for tests', wrapped: wrapped.slice(0, -4) + 'AAAA', userId },
    ];
    for (const b of bad) {
      const r = await call({ op: 'unlock', kind: 'passphrase', salt, ...b });
      expect(r.error).toMatch(/wrong_secret|failed/);
    }
    expect((await call({ op: 'import', file: file(CSV), source: null, checkPwned: false })).error).toBe(
      'locked',
    );
  });

  it('PRF and device wraps round-trip; a different PRF output does not unlock', async () => {
    await call({
      op: 'unlock',
      kind: 'passphrase',
      secret: 'a long passphrase for tests',
      salt,
      wrapped,
      userId,
    });
    const prf = new Uint8Array(randomBytes(32));
    const w = (await call({ op: 'wrap', kind: 'prf', secret: prf, userId })).result as {
      wrapped: string;
      salt: null;
    };
    expect(w.salt).toBeNull();
    const dev = new Uint8Array(randomBytes(32));
    const d = (await call({ op: 'wrap', kind: 'device', secret: dev, userId })).result as { wrapped: string };
    await call({ op: 'lock' });
    expect(
      (await call({ op: 'unlock', kind: 'prf', secret: prf, salt: null, wrapped: w.wrapped, userId })).result,
    ).toEqual({ unlocked: true });
    await call({ op: 'lock' });
    expect(
      (await call({ op: 'unlock', kind: 'device', secret: dev, salt: null, wrapped: d.wrapped, userId }))
        .result,
    ).toEqual({ unlocked: true });
    await call({ op: 'lock' });
    const other = new Uint8Array(randomBytes(32));
    expect(
      (await call({ op: 'unlock', kind: 'prf', secret: other, salt: null, wrapped: w.wrapped, userId }))
        .error,
    ).toBeDefined();
    // A PRF wrap can't be opened as a device wrap with the same bytes (kind is bound).
    expect(
      (await call({ op: 'unlock', kind: 'device', secret: prf, salt: null, wrapped: w.wrapped, userId }))
        .error,
    ).toBeDefined();
  });

  it('imports without k-anonymity checks: no network, no plaintext, a payload the server accepts', async () => {
    await call({
      op: 'unlock',
      kind: 'passphrase',
      secret: 'a long passphrase for tests',
      salt,
      wrapped,
      userId,
    });
    const r = await call({ op: 'import', file: file(CSV), source: null, checkPwned: false });
    expect(r.error).toBeUndefined();
    const res = r.result as { payload: unknown; prefixesSent: number; pwnedChecked: boolean };
    expect(fetches).toEqual([]);
    expect(res.prefixesSent).toBe(0);
    expect(res.pwnedChecked).toBe(false);
    expect(importCreateSchema.safeParse(res.payload).success).toBe(true);
    assertNoSecrets(posted);
    const entries = (res.payload as { entries: { reuseGroup?: string | null; domain?: string | null }[] })
      .entries;
    expect(entries).toHaveLength(4);
    // hunter2 is used twice: same reuse group (keyed HMAC, not the password).
    const groups = entries.map((e) => e.reuseGroup);
    expect(new Set(groups).size).toBe(3);
  });

  it('with k-anonymity on, sends only 5-hex prefixes to the same-origin range endpoint', async () => {
    const r = await call({ op: 'import', file: file(CSV), source: null, checkPwned: true });
    const res = r.result as {
      payload: { entries: { pwnedCount?: number | null }[] };
      prefixesSent: number;
      pwnedChecked: boolean;
    };
    expect(res.pwnedChecked).toBe(true);
    expect(fetches.length).toBeGreaterThan(0);
    expect(fetches.length).toBe(res.prefixesSent);
    for (const u of fetches) expect(u).toMatch(/^\/api\/v1\/pwned\/range\/[0-9A-F]{5}$/);
    assertNoSecrets({ posted, fetches });
    expect(JSON.stringify(res.payload)).toMatch(/17/); // hunter2's count came back
    // Progress messages carry counts only.
    for (const p of posted.filter((x) => x.progress))
      expect(Object.keys(p).sort()).toEqual(['id', 'progress']);
  });

  it('reports parse errors by code, never echoing file contents', async () => {
    const bad = `name,url,username,password\n"${PASSWORDS[0]}`;
    const r = await call({ op: 'import', file: file(bad), source: null, checkPwned: false });
    expect(r.error).toMatch(/^[a-z_]+$/);
    assertNoSecrets(r);
    const notUtf8 = await call({ op: 'csvColumns', file: new Uint8Array([0xff, 0xfe, 0xfd]).buffer });
    expect(notUtf8.error).toBe('invalid_file');
  });

  it('csvColumns returns the header and a row count, never cell values', async () => {
    const r = await call({ op: 'csvColumns', file: file(CSV) });
    const res = r.result as { columns: string[]; rows: number; guess: Record<string, string> };
    expect(res.columns).toEqual(['name', 'url', 'username', 'password']);
    expect(res.rows).toBe(4);
    assertNoSecrets(r);
    expect(JSON.stringify(r)).not.toContain('alice');
  });

  it('household keys: publishes a public key, creates and seals the HRK only to the keys given', async () => {
    const h1 = (await call({ op: 'household', sealedHrk: null })).result as {
      publicKey: string;
      hasHrk: boolean;
    };
    expect(h1.hasHrk).toBe(false);
    expect(h1.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Same CS → same key pair (deterministic from the CS).
    expect(
      ((await call({ op: 'household', sealedHrk: null })).result as { publicKey: string }).publicKey,
    ).toBe(h1.publicKey);

    const first = (await call({ op: 'createHrk' })).result as { sealed: string; forKey: string };
    expect(first.forKey).toBe(h1.publicKey);
    // Only one HRK per holder.
    expect((await call({ op: 'createHrk' })).error).toBe('failed');

    // Re-open our own seal.
    const reopened = (await call({ op: 'household', sealedHrk: first.sealed })).result as {
      hasHrk: boolean;
      hrkUnreadable: boolean;
    };
    expect(reopened).toMatchObject({ hasHrk: true, hrkUnreadable: false });

    const { householdBoxKeyPair, openHrk, toBase64Url } = await import('@hirz/crypto');
    const member = await householdBoxKeyPair(new Uint8Array(randomBytes(32)));
    const memberKey = toBase64Url(member.publicKey);
    const { seals } = (await call({ op: 'sealFor', members: [{ userId: 'u_m', publicKey: memberKey }] }))
      .result as {
      seals: { userId: string; sealed: string; forKey: string }[];
    };
    expect(seals).toHaveLength(1);
    expect(seals[0]!.forKey).toBe(memberKey);
    const memberHrk = await openHrk(seals[0]!.sealed, member);
    expect(memberHrk).toHaveLength(32);
    // A stranger can't open it.
    const stranger = await householdBoxKeyPair(new Uint8Array(randomBytes(32)));
    await expect(openHrk(seals[0]!.sealed, stranger)).rejects.toThrow();

    // A seal for someone else's key is reported unreadable, not fatal.
    const r = (await call({ op: 'household', sealedHrk: seals[0]!.sealed })).result as {
      hasHrk: boolean;
      hrkUnreadable: boolean;
    };
    expect(r).toMatchObject({ hasHrk: false, hrkUnreadable: true });
    assertNoSecrets(posted);
  });

  it('lock forgets the CS, box key and HRK', async () => {
    await call({ op: 'lock' });
    for (const req of [
      { op: 'createHrk' },
      { op: 'sealFor', members: [] },
      { op: 'household', sealedHrk: null },
    ]) {
      expect((await call(req)).error).toBe('locked');
    }
  });
});
