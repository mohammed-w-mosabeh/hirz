import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKey, wrapKey } from '@hirz/crypto';
import { newId } from '@hirz/db';
import type { Policy } from '../src/plugins/auth.ts';
import { completeSetup, makeHarness, setupAdmin, type Client, type Harness } from './harness.ts';

/**
 * Authorization matrix (PLAN §15, §18.8): every API route × every role.
 * Roles: anon, setup (admin session while setup is incomplete), user (non-admin), admin.
 * The expectation is derived from the route's declared policy; a route without a policy can't be
 * registered at all (registerAuth throws).
 */
type Role = 'anon' | 'setup' | 'user' | 'admin';
const DENY: Record<Policy, Partial<Record<Role, string>>> = {
  public: {},
  session: { anon: 'unauthenticated' },
  user: { anon: 'unauthenticated', setup: 'setup_required' },
  admin: { anon: 'unauthenticated', setup: 'setup_required', user: 'forbidden' },
};

/** Extra, stricter checks done inside handlers (on top of the route policy). */
const HANDLER_DENY: Record<string, Partial<Record<Role, string>>> = {
  'GET /api/v1/setup/master-key': { user: 'forbidden' },
  'POST /api/v1/setup/confirm-key-backup': { user: 'forbidden' },
};

let setupH: Harness;
let mainH: Harness;
const clients = {} as Record<Role, Client>;

beforeAll(async () => {
  setupH = await makeHarness();
  clients.setup = setupH.client();
  await setupAdmin(setupH, clients.setup);

  mainH = await makeHarness();
  clients.admin = (await completeSetup(mainH)).c;
  clients.anon = mainH.client();
  // Non-admin user (households arrive in Phase 2; insert directly).
  const id = newId('usr');
  await mainH.ctx.users.insert({
    id,
    handle: 'member',
    displayName: 'Member',
    role: 'user',
    locale: 'en',
    timezone: 'UTC',
    theme: 'system',
    numerals: 'latn',
    threatProfile: 'everyday',
    dekWrapped: Buffer.from(
      await wrapKey(mainH.ctx.keys.kek, await generateKey(), { table: 'users', rowId: id }),
    ),
    csSalt: null,
    csMode: 'none',
    settingsJson: {},
    createdAt: Date.now(),
    lastActiveAt: null,
  });
  const { id: sid, row } = await mainH.ctx.sessions.create(id, { reauth: true });
  clients.user = mainH.client();
  clients.user.cookies.set('hirz_sid', sid);
  clients.user.csrf = row.csrfToken;
});
afterAll(async () => {
  await setupH.close();
  await mainH.close();
});

describe('authz matrix', () => {
  it('every API route declares a policy', () => {
    expect(mainH.app.hirzRoutes.length).toBeGreaterThanOrEqual(18);
    for (const r of mainH.app.hirzRoutes) expect(['public', 'session', 'user', 'admin']).toContain(r.policy);
  });

  it('a route without a policy cannot be registered', async () => {
    const h = await makeHarness();
    try {
      // Fresh app instance is already `ready`; use a child plugin context to try registering.
      expect(() => h.app.get('/api/v1/unguarded', async () => ({}))).toThrow();
    } finally {
      await h.close();
    }
  });

  it('enforces each route policy for every role', async () => {
    const failures: string[] = [];
    // Logout last: it ends the session the remaining checks rely on.
    const routes = [...mainH.app.hirzRoutes].sort(
      (a, b) => Number(a.url.endsWith('/logout')) - Number(b.url.endsWith('/logout')),
    );
    for (const route of routes) {
      const url = route.url.replace(/:(\w+)/g, 'x');
      for (const role of ['anon', 'setup', 'user', 'admin'] as Role[]) {
        const body = route.url.endsWith('confirm-key-backup')
          ? { acknowledged: true, lastSix: 'xxxxxx' }
          : {};
        const res = await clients[role].req(route.method, url, route.method === 'GET' ? undefined : body);
        const expected = DENY[route.policy][role] ?? HANDLER_DENY[`${route.method} ${route.url}`]?.[role];
        const code = res.headers['content-type']?.toString().includes('json') ? res.json().code : undefined;
        if (expected && code !== expected)
          failures.push(
            `${route.method} ${route.url} as ${role}: expected ${expected}, got ${res.statusCode} ${code}`,
          );
        if (!expected && ['unauthenticated', 'forbidden', 'setup_required'].includes(code)) {
          failures.push(`${route.method} ${route.url} as ${role}: unexpectedly denied (${code})`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
