import { createHash } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKey, wrapKey } from '@hirz/crypto';
import { newId } from '@hirz/db';
import type { Policy } from '../src/plugins/auth.ts';
import { tokenAllows } from '../src/tokens/service.ts';
import {
  completeSetup,
  makeHarness,
  registerPasskey,
  setupAdmin,
  type Client,
  type Harness,
} from './harness.ts';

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
  // Agent routes accept only agent tokens (ADR 0024): every session role is refused.
  agent: {
    anon: 'unauthenticated',
    setup: 'unauthenticated',
    user: 'unauthenticated',
    admin: 'unauthenticated',
  },
  // Device check-ins accept only check-in tokens (ADR 0030 amendment 30b).
  posture: {
    anon: 'unauthenticated',
    setup: 'unauthenticated',
    user: 'unauthenticated',
    admin: 'unauthenticated',
  },
};

/** Extra, stricter checks done inside handlers (on top of the route policy). */
const HANDLER_DENY: Record<string, Partial<Record<Role, string>>> = {
  'GET /api/v1/setup/master-key': { user: 'forbidden' },
  'POST /api/v1/setup/confirm-key-backup': { user: 'forbidden' },
  // The CLI endpoint wants a device token, not a browser session (ADR 0020).
  'GET /api/v1/cli/me': { user: 'forbidden', admin: 'forbidden' },
  // The MCP endpoint wants a personal API token, not a browser session (ADR 0042).
  'POST /api/v1/mcp': { user: 'forbidden', admin: 'forbidden' },
};
/** Routes whose handler refuses sessions but serves personal API tokens. */
const TOKEN_ONLY = new Set(['POST /api/v1/mcp']);

let setupH: Harness;
let mainH: Harness;
let deviceReq: (method: string, url: string, body?: unknown) => Promise<LightMyRequestResponse>;
let patReq: (method: string, url: string, body?: unknown) => Promise<LightMyRequestResponse>;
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
  // A CLI device of the same non-admin user (ADR 0020).
  const deviceToken = `hirz_dev_${'d'.repeat(43)}`;
  await mainH.ctx.cliDevices.insert({
    id: 'cli_matrix',
    userId: id,
    name: 'matrix',
    enrollHash: null,
    enrollExpiresAt: null,
    tokenHash: createHash('sha256').update(deviceToken).digest('hex'),
    createdAt: Date.now(),
    enrolledAt: Date.now(),
    lastSeenAt: null,
  });
  // A personal API token of the same user with both scopes (ADR 0040).
  const pat = `hirz_pat_${'p'.repeat(43)}`;
  await mainH.ctx.h.db.insert(mainH.ctx.h.t.apiTokens).values({
    id: 'pat_matrix',
    userId: id,
    name: 'matrix',
    scopes: ['read', 'write'],
    tokenHash: createHash('sha256').update(pat).digest('hex'),
    lastUsedAt: null,
    expiresAt: Date.now() + 86_400_000,
    createdAt: Date.now(),
  });
  patReq = (method, url, body) =>
    mainH.app.inject({
      method: method as 'GET',
      url,
      remoteAddress: '10.9.9.10',
      headers: { authorization: `Bearer ${pat}`, origin: 'http://localhost:8080' },
      ...(body !== undefined ? { payload: body as object } : {}),
    });
  deviceReq = (method, url, body) =>
    mainH.app.inject({
      method: method as 'GET',
      url,
      // Its own address: per-IP rate limits run before auth and the matrix already hit them.
      remoteAddress: '10.9.9.9',
      headers: { authorization: `Bearer ${deviceToken}`, origin: 'http://localhost:8080' },
      ...(body !== undefined ? { payload: body as object } : {}),
    });
});
afterAll(async () => {
  await setupH.close();
  await mainH.close();
});

describe('authz matrix', () => {
  it('every API route declares a policy', () => {
    expect(mainH.app.hirzRoutes.length).toBeGreaterThanOrEqual(18);
    for (const r of mainH.app.hirzRoutes)
      expect(['public', 'session', 'user', 'admin', 'agent', 'posture']).toContain(r.policy);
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
    // One address per role: the matrix sends more requests than one address's global limit allows.
    (['anon', 'setup', 'user', 'admin'] as Role[]).forEach(
      (r, i) => (clients[r].remoteAddress = `10.8.8.${i + 1}`),
    );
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
      // CLI device token: like the user on `cli` routes, no credentials everywhere else (ADR 0020).
      const res = await deviceReq(route.method, url, route.method === 'GET' ? undefined : {});
      const code = res.headers['content-type']?.toString().includes('json') ? res.json().code : undefined;
      const expected = route.cli
        ? DENY[route.policy].user
        : route.policy === 'public'
          ? undefined
          : 'unauthenticated';
      if (expected && code !== expected)
        failures.push(
          `${route.method} ${route.url} as device: expected ${expected}, got ${res.statusCode} ${code}`,
        );
      if (!expected && ['unauthenticated', 'forbidden', 'setup_required'].includes(code))
        failures.push(`${route.method} ${route.url} as device: unexpectedly denied (${code})`);
      // Personal API token: like the user where tokenAllows says so, forbidden elsewhere (ADR 0040).
      const pres = await patReq(route.method, url, route.method === 'GET' ? undefined : {});
      const pcode = pres.headers['content-type']?.toString().includes('json') ? pres.json().code : undefined;
      const pexpected =
        route.policy === 'public'
          ? undefined
          : route.policy === 'agent' || route.policy === 'posture'
            ? 'unauthenticated' // their own tokens only
            : tokenAllows(route)
              ? TOKEN_ONLY.has(`${route.method} ${route.url}`)
                ? undefined
                : (DENY[route.policy].user ?? HANDLER_DENY[`${route.method} ${route.url}`]?.user)
              : 'forbidden';
      if (pexpected && pcode !== pexpected)
        failures.push(
          `${route.method} ${route.url} as token: expected ${pexpected}, got ${pres.statusCode} ${pcode}`,
        );
      if (!pexpected && ['unauthenticated', 'forbidden', 'setup_required'].includes(pcode))
        failures.push(`${route.method} ${route.url} as token: unexpectedly denied (${pcode})`);
    }
    expect(failures).toEqual([]);
  }, 60_000); // ~6 requests per route (4 roles, device, API token)
});

/**
 * Household-role matrix (ADR 0019): every household route × household admin / member / dependent /
 * outsider. Requests are valid but change nothing for the allowed role (same name, same role, the last
 * admin leaving, deleting a household that still has members).
 */
describe('household authz matrix', () => {
  type HRole = 'hadmin' | 'member' | 'dependent' | 'outsider';
  let hh: Harness;
  const hc = {} as Record<HRole, Client>;
  let adminId: string;

  beforeAll(async () => {
    hh = await makeHarness();
    const setup = await completeSetup(hh);
    hc.hadmin = setup.c;
    adminId = setup.userId;
    await hc.hadmin.post('/api/v1/household', { name: 'Home' });
    for (const role of ['member', 'dependent'] as const) {
      const token = (await hc.hadmin.post('/api/v1/household/invites', { role })).json().token as string;
      hc[role] = hh.client();
      await hc[role].post(`/api/v1/invites/${token}/accept`, {
        displayName: role,
        handle: role,
        locale: 'en',
        acknowledgeDependent: true,
      });
      await registerPasskey(hh, hc[role]);
    }
    // Outsider: joins, then leaves.
    const token = (await hc.hadmin.post('/api/v1/household/invites', { role: 'member' })).json()
      .token as string;
    hc.outsider = hh.client();
    const id = (
      await hc.outsider.post(`/api/v1/invites/${token}/accept`, {
        displayName: 'O',
        handle: 'outsider',
        locale: 'en',
      })
    ).json().userId as string;
    await registerPasskey(hh, hc.outsider);
    await hc.outsider.req('DELETE', `/api/v1/household/members/${id}`);
  });
  afterAll(async () => hh.close());

  const ADMIN_ONLY = { member: 'forbidden', dependent: 'forbidden', outsider: 'not_found' } as const;
  const MEMBERS = { outsider: 'not_found' } as const;
  const NONE = {
    hadmin: 'not_found',
    member: 'not_found',
    dependent: 'not_found',
    outsider: 'not_found',
  } as const;
  const cases: [string, string, object | undefined, Partial<Record<HRole, string>>][] = [
    ['GET', '/api/v1/household', undefined, {}],
    ['PATCH', '/api/v1/household', { name: 'Home' }, ADMIN_ONLY],
    ['DELETE', '/api/v1/household', {}, ADMIN_ONLY],
    ['POST', '/api/v1/household/invites', { role: 'member' }, ADMIN_ONLY],
    ['DELETE', '/api/v1/household/invites/x', {}, ADMIN_ONLY],
    ['PATCH', '/api/v1/household/members/ADMIN', { role: 'admin' }, ADMIN_ONLY],
    ['DELETE', '/api/v1/household/members/ADMIN', {}, ADMIN_ONLY],
    ['GET', '/api/v1/household/members/ADMIN/summary', undefined, ADMIN_ONLY],
    ['PUT', '/api/v1/household/me/share', { shareDetails: false }, MEMBERS],
    // MSP mode is off here (ADR 0046): the household admin passes the role check, then gets not_found.
    ['PUT', '/api/v1/household/msp-share', { share: false }, { ...ADMIN_ONLY, hadmin: 'not_found' }],
    ['PUT', '/api/v1/household/me/box-key', { publicKey: 'A'.repeat(43) }, MEMBERS],
    // forKey never matches the admin's key, so even the allowed call stores nothing.
    [
      'PUT',
      '/api/v1/household/members/ADMIN/hrk',
      { sealed: 'S'.repeat(107), forKey: 'B'.repeat(43) },
      ADMIN_ONLY,
    ],
    ['POST', '/api/v1/household/hrk/rotate', {}, ADMIN_ONLY],
    ['GET', '/api/v1/household/accounts', undefined, MEMBERS],
    // Invalid owner, unknown account: the allowed role gets not_found and nothing changes.
    ['POST', '/api/v1/household/accounts', { domain: 'x.example', ownerId: 'usr_nope' }, ADMIN_ONLY],
    ['PATCH', '/api/v1/household/accounts/x', { ownerId: 'usr_nope' }, ADMIN_ONLY],
    ['DELETE', '/api/v1/household/accounts/x', {}, MEMBERS],
    // Assist sessions (ADR 0041): asking is admin-only (asking yourself is a conflict); an unknown or
    // someone else's session is not_found for everyone.
    ['GET', '/api/v1/household/assist', undefined, {}],
    ['POST', '/api/v1/household/members/ADMIN/assist', {}, ADMIN_ONLY],
    ['POST', '/api/v1/household/assist/x/accept', {}, NONE],
    ['POST', '/api/v1/household/assist/x/end', {}, NONE],
    ['GET', '/api/v1/household/assist/x', undefined, NONE],
    ['PUT', '/api/v1/household/assist/x/checklist/k', { state: 'done' }, NONE],
    ['PATCH', '/api/v1/household/assist/x/tasks/t', { status: 'done' }, NONE],
  ];

  it('covers every household route', () => {
    const covered = new Set(
      cases.map(
        ([m, u]) =>
          `${m} ${u
            .replace('/x', '/:id')
            .replace('ADMIN', ':id')
            .replace('/checklist/k', '/checklist/:itemKey')
            .replace('/tasks/t', '/tasks/:taskId')}`,
      ),
    );
    const routes = hh.app.hirzRoutes
      .filter((r) => r.url.startsWith('/api/v1/household'))
      .filter((r) => !(r.method === 'POST' && r.url === '/api/v1/household')) // instance-admin policy
      .map((r) => `${r.method} ${r.url}`);
    expect(routes.filter((r) => !covered.has(r))).toEqual([]);
  });

  it('enforces household roles', async () => {
    const failures: string[] = [];
    for (const [method, url, body, deny] of cases) {
      for (const role of ['member', 'dependent', 'outsider', 'hadmin'] as HRole[]) {
        const res = await hc[role].req(method, url.replace('ADMIN', adminId), body);
        const code = res.headers['content-type']?.toString().includes('json') ? res.json().code : undefined;
        const expected = deny[role];
        if (expected && code !== expected)
          failures.push(`${method} ${url} as ${role}: expected ${expected}, got ${code}`);
        if (!expected && (code === 'forbidden' || code === 'unauthenticated'))
          failures.push(`${method} ${url} as ${role}: unexpectedly denied (${code})`);
      }
    }
    expect(failures).toEqual([]);
  });
});
