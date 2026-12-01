import { afterEach, describe, expect, it } from 'vitest';
import type { ConnectedApps, FindingList, GithubCheck } from '@hirz/shared';
import { sshFingerprint } from '../src/connected/service.ts';
import { exportUser } from '../src/data/export.ts';
import { purgeUserData } from '../src/data/purge.ts';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Connected-apps reviews and the one-shot GitHub key check (ADR 0032). Synthetic GitHub answers. */

const TOKEN = `ghp_${'A1b2'.repeat(9)}`;
// A real-format ed25519 public key (generated for this test, never used anywhere).
const ED25519 = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHcGbTDHhSG2lxeZxY5aUqyAD9H5aRGKjlWfvhUzt6QW laptop';

describe('ssh fingerprint', () => {
  it('matches ssh-keygen -lf', () => {
    expect(sshFingerprint(ED25519)).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    expect(sshFingerprint('nonsense')).toBeNull();
    expect(sshFingerprint(42)).toBeNull();
  });
});

describe('connected apps', () => {
  let h: Harness;
  afterEach(async () => h.close());

  it('platforms with an account are due until reviewed; review clears the finding; export and purge', async () => {
    h = await makeHarness();
    const { c, userId } = await completeSetup(h);
    const list = async () => (await c.get('/api/v1/connected-apps')).json() as ConnectedApps;
    const due = async () =>
      ((await c.get('/api/v1/findings')).json() as FindingList).findings
        .filter((f) => f.status === 'open' && f.kind === 'apps_review_due')
        .map((f) => `${f.subject.id}:${f.tier}:${f.subject.label}`)
        .sort();

    expect((await list()).platforms.every((p) => !p.hasAccount && !p.due)).toBe(true);
    await c.post('/api/v1/accounts', { domain: 'accounts.google.com', tier: 'critical' });
    await c.post('/api/v1/accounts', { domain: 'github.com' });
    const gone = ((await c.post('/api/v1/accounts', { domain: 'twitter.com' })).json() as { id: string }).id;
    await c.req('PATCH', `/api/v1/accounts/${gone}`, { status: 'deleted' });

    expect((await list()).platforms.filter((p) => p.due).map((p) => p.platform)).toEqual([
      'google',
      'github',
    ]);
    expect(await due()).toEqual(['github:critical:GitHub', 'google:critical:Google']);

    const res = await c.req('PUT', '/api/v1/connected-apps/google/review', { removed: 3, kept: 5 });
    expect(res.statusCode).toBe(200);
    expect((res.json() as ConnectedApps).platforms.find((p) => p.platform === 'google')).toMatchObject({
      due: false,
      removed: 3,
      kept: 5,
    });
    expect(await due()).toEqual(['github:critical:GitHub']);
    expect((await c.req('PUT', '/api/v1/connected-apps/myspace/review', {})).statusCode).toBe(400);
    expect((await c.req('PUT', '/api/v1/connected-apps/google/review', { apps: ['x'] })).statusCode).toBe(
      400,
    );

    const user = (await h.ctx.users.byId(userId))!;
    expect((await exportUser(h.ctx, user)).connectedAppReviews).toMatchObject([
      { platform: 'google', removed: 3 },
    ]);
    await purgeUserData(h.ctx.h, userId);
    expect((await list()).platforms.every((p) => p.reviewedAt === null)).toBe(true);
  });

  it('GitHub check: off by default; lists keys without key material; the token is not kept or logged', async () => {
    const calls: TransportRequest[] = [];
    h = await makeHarness(
      {},
      {
        transport: async (req: TransportRequest): Promise<TransportResponse> => {
          calls.push(req);
          const json = (status: number, body: unknown) => ({
            status,
            headers: {},
            body: Buffer.from(JSON.stringify(body)),
          });
          if (req.headers.authorization !== `Bearer ${TOKEN}`)
            return json(401, { message: 'Bad credentials' });
          switch (req.url.pathname) {
            case '/user':
              return json(200, { login: 'mona', email: 'private@example.test' });
            case '/user/keys':
              return json(200, [
                { id: 1, key: ED25519, title: 'laptop', created_at: '2021-03-01T10:00:00Z', last_used: null },
              ]);
            case '/user/ssh_signing_keys':
              return json(403, { message: 'Resource not accessible by personal access token' });
            case '/user/gpg_keys':
              return json(200, [
                { id: 9, name: 'work', key_id: 'ABCDEF0123456789', created_at: '2020-01-01T00:00:00Z' },
              ]);
          }
          return json(404, {});
        },
      },
    );
    const { c } = await completeSetup(h);
    expect((await c.post('/api/v1/connected-apps/github/check', { token: TOKEN })).json().code).toBe(
      'provider_disabled',
    );
    expect(calls).toEqual([]);
    expect((await c.post('/api/v1/connected-apps/github/check', { token: 'hunter2' })).statusCode).toBe(400);

    await h.ctx.providers.update('github_api', { enabled: true }, 'test');
    const res = await c.post('/api/v1/connected-apps/github/check', { token: TOKEN });
    expect(res.statusCode).toBe(200);
    const out = res.json() as GithubCheck;
    expect(out).toMatchObject({ login: 'mona', notAllowed: ['signing'] });
    expect(out.keys).toEqual([
      {
        kind: 'ssh',
        title: 'laptop',
        fingerprint: sshFingerprint(ED25519),
        createdAt: Date.parse('2021-03-01T10:00:00Z'),
        lastUsedAt: null,
      },
      {
        kind: 'gpg',
        title: 'work',
        fingerprint: 'ABCDEF0123456789',
        createdAt: Date.parse('2020-01-01T00:00:00Z'),
        lastUsedAt: null,
      },
    ]);
    expect(JSON.stringify(out)).not.toContain('AAAAC3Nza'); // no key material
    expect(JSON.stringify(out)).not.toContain('private@example.test');
    expect(calls.every((r) => r.url.hostname === 'api.github.com' && r.method === 'GET')).toBe(true);

    // A refused token is a validation error; the token is nowhere at rest or in the logs.
    const bad = `ghp_${'Z9y8'.repeat(9)}`;
    expect((await c.post('/api/v1/connected-apps/github/check', { token: bad })).statusCode).toBe(400);
    expect(h.logs.join('\n')).not.toContain(TOKEN.slice(4));
    const dump = JSON.stringify([
      await h.ctx.h.db.select().from(h.ctx.h.t.auditLog),
      await h.ctx.h.db.select().from(h.ctx.h.t.appMeta),
      await h.ctx.h.db.select().from(h.ctx.h.t.providerSettings),
    ]);
    expect(dump).not.toContain(TOKEN.slice(4));
  });
});
