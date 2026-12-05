import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tokenAllows } from '../src/tokens/service.ts';
import { completeSetup, makeHarness, ORIGIN, registerPasskey, type Client, type Harness } from './harness.ts';

/**
 * Pre-launch hardening (ADR 0052): two boundaries that matter most once strangers run Hirz.
 *
 * 1. A personal API token with only the `read` scope (what the MCP server and the browser extension use)
 *    can't reach a single write route, and MCP can't be used to write either. Checked over every
 *    registered route, and by comparing every table's row count before and after.
 * 2. An MSP operator (instance admin) sees nothing from a client workspace's data until the client's
 *    admin consents, and only aggregates after. Checked by planting marker strings in the client's
 *    data and calling every GET route the operator can reach.
 */

const tableCounts = (h: Harness) => {
  const db = h.ctx.h.sqlite!.client;
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      (db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n,
    ]),
  );
};
/** Everything except columns that legitimately move on any request (last-use stamps). */
const tableDigest = (h: Harness) => {
  const db = h.ctx.h.sqlite!.client;
  const out: Record<string, string> = {};
  for (const name of Object.keys(tableCounts(h))) {
    // Last-use stamps, and today's score snapshot (a derived row every score read refreshes in place).
    if (['api_tokens', 'sessions', 'audit_log', 'rate_limits', 'score_snapshots'].includes(name)) continue;
    const rows = db.prepare(`SELECT * FROM "${name}"`).all();
    out[name] = createHash('sha256')
      .update(JSON.stringify(rows, (_k, v) => (Buffer.isBuffer(v) ? v.toString('hex') : v)))
      .digest('hex');
  }
  return out;
};

describe('a read-only personal API token can only read', () => {
  let h: Harness;
  let c: Client;
  const READ = `hirz_pat_${'r'.repeat(43)}`;
  const WRITE = `hirz_pat_${'w'.repeat(43)}`;
  let n = 0;
  const as = (token: string, method: string, url: string, payload?: unknown) =>
    h.app.inject({
      method: method as 'GET',
      url,
      remoteAddress: `10.7.${Math.floor(n / 200)}.${(n++ % 200) + 1}`,
      headers: { authorization: `Bearer ${token}`, origin: ORIGIN },
      ...(payload !== undefined ? { payload: payload as object } : {}),
    });

  beforeAll(async () => {
    h = await makeHarness();
    const s = await completeSetup(h);
    c = s.c;
    // Some real data, so a write would have something to change.
    await c.post('/api/v1/identities', { type: 'email', value: 'owner@example.test' });
    await c.post('/api/v1/accounts', { domain: 'github.com', label: 'GitHub', tier: 'critical' });
    for (const [id, token, scopes] of [
      ['pat_read', READ, ['read']],
      ['pat_write', WRITE, ['write']],
    ] as const) {
      await h.ctx.h.db.insert(h.ctx.h.t.apiTokens).values({
        id,
        userId: s.userId,
        name: id,
        scopes: [...scopes],
        tokenHash: createHash('sha256').update(token).digest('hex'),
        lastUsedAt: null,
        expiresAt: Date.now() + 86_400_000,
        createdAt: Date.now(),
      });
    }
  });
  afterAll(async () => h.close());

  it('is refused on every non-GET route and changes nothing', async () => {
    const before = tableDigest(h);
    const counts = tableCounts(h);
    const writes = h.app.hirzRoutes.filter(
      (r) => !['GET', 'HEAD'].includes(r.method) && r.url !== '/api/v1/mcp' && r.policy !== 'public',
    );
    expect(writes.length).toBeGreaterThan(100);
    const leaks: string[] = [];
    for (const r of writes) {
      const res = await as(READ, r.method, r.url.replace(/:(\w+)/g, 'x'), {});
      const code = res.headers['content-type']?.toString().includes('json') ? res.json().code : undefined;
      // Agent/posture routes take their own tokens only (unauthenticated); everything else is forbidden.
      const ok =
        r.policy === 'agent' || r.policy === 'posture' ? code === 'unauthenticated' : code === 'forbidden';
      if (!ok) leaks.push(`${r.method} ${r.url}: ${res.statusCode} ${code}`);
    }
    expect(leaks).toEqual([]);
    expect(tableDigest(h)).toEqual(before);
    const after = tableCounts(h);
    delete after.audit_log;
    delete counts.audit_log;
    expect(after).toEqual(counts);
  }, 60_000);

  it('tokenAllows never maps a non-GET route other than MCP to the read scope', () => {
    for (const r of h.app.hirzRoutes) {
      if (tokenAllows(r) === 'read')
        expect(['GET', 'HEAD'].includes(r.method) || r.url === '/api/v1/mcp', `${r.method} ${r.url}`).toBe(
          true,
        );
    }
  });

  it('public write routes ignore the token (no session is created from it)', async () => {
    for (const r of h.app.hirzRoutes.filter((x) => x.policy === 'public' && x.method !== 'GET')) {
      const res = await as(READ, r.method, r.url.replace(/:(\w+)/g, 'x'), {});
      expect(res.headers['set-cookie']?.toString() ?? '', `${r.method} ${r.url}`).not.toMatch(
        /hirz_session=[^;]{8,}/,
      );
    }
  });

  it('MCP exposes read tools only; calling anything else fails; nothing changes', async () => {
    const rpc = async (body: unknown, token = READ) => as(token, 'POST', '/api/v1/mcp', body);
    // Reads compute derived rows (findings, today's score snapshot) on first use; warm them up so the
    // comparison below only catches writes.
    for (const p of [
      '/api/v1/findings',
      '/api/v1/score',
      '/api/v1/score/explain',
      '/api/v1/tasks/week',
      '/api/v1/checklist',
    ])
      await c.get(p);
    const before = tableDigest(h);
    const snapshots = tableCounts(h).score_snapshots;
    const list = (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
    const names = list.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual([
      'explain_score',
      'get_checklist',
      'get_score',
      'get_weekly_plan',
      'list_accounts',
      'list_findings',
    ]);
    for (const t of list.result.tools) expect(t.annotations?.readOnlyHint ?? true).toBe(true);

    for (const name of names) {
      const res = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: {} } });
      expect(res.statusCode, name).toBe(200);
      expect(res.json().error, name).toBeUndefined();
    }
    for (const name of [
      'delete_account',
      'create_account',
      'update_settings',
      '__proto__',
      'constructor',
      '../admin',
    ]) {
      const res = (
        await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: {} } })
      ).json();
      expect(res.error?.code, name).toBe(-32602);
    }
    // Argument smuggling into the internal GET path.
    const smuggle = (
      await rpc({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'list_findings', arguments: { status: 'open&x=1/../../admin/users', limit: 5 } },
      })
    ).json();
    expect(smuggle.result?.isError ?? !!smuggle.error).toBe(true);
    // No other JSON-RPC methods, no batches.
    for (const method of ['resources/list', 'prompts/list', 'sampling/createMessage', 'tools/write']) {
      expect((await rpc({ jsonrpc: '2.0', id: 5, method })).json().error?.code, method).toBe(-32601);
    }
    const batch = await rpc([{ jsonrpc: '2.0', id: 6, method: 'tools/list' }]);
    expect(batch.json().error ?? batch.statusCode >= 400).toBeTruthy();
    // A write-only token can't use MCP at all; nor can a browser session.
    expect((await rpc({ jsonrpc: '2.0', id: 7, method: 'tools/list' }, WRITE)).json().code).toBe('forbidden');
    expect((await c.post('/api/v1/mcp', { jsonrpc: '2.0', id: 8, method: 'tools/list' })).json().code).toBe(
      'forbidden',
    );
    expect(tableDigest(h)).toEqual(before);
    expect(tableCounts(h).score_snapshots).toBe(snapshots);
  });
});

describe('an MSP operator sees no client data without consent', () => {
  let h: Harness;
  let op: Client;
  let client: Client;
  let wsId: string;
  let clientUserId: string;
  const MARKERS = [
    'dana-private@bakery.test',
    'bakery-bank.test',
    'Secret Recipe Vault',
    'MARKER-NOTE-91f2',
    'Name dana',
  ];

  beforeAll(async () => {
    h = await makeHarness();
    op = (await completeSetup(h)).c;
    expect(
      (await op.patch('/api/v1/admin/msp', { enabled: true, name: 'Acme IT', contact: 'x@acme.test' }))
        .statusCode,
    ).toBe(200);
    const ws = (await op.post('/api/v1/admin/workspaces', { name: 'Bakery', adminNameHint: 'Dana' })).json();
    wsId = ws.workspace.id;
    client = h.client();
    const acc = await client.post(`/api/v1/invites/${ws.token}/accept`, {
      displayName: 'Name dana',
      handle: 'dana',
      locale: 'en',
    });
    expect(acc.statusCode, acc.body).toBe(200);
    clientUserId = acc.json().user?.id ?? acc.json().userId ?? '';
    await registerPasskey(h, client);
    expect(
      (await client.post('/api/v1/identities', { type: 'email', value: 'dana-private@bakery.test' }))
        .statusCode,
    ).toBe(200);
    const a = await client.post('/api/v1/accounts', {
      domain: 'bakery-bank.test',
      label: 'Secret Recipe Vault',
      tier: 'critical',
      notes: 'MARKER-NOTE-91f2',
    });
    expect(a.statusCode, a.body).toBe(200);
  });
  afterAll(async () => h.close());

  /** Every GET route the operator's session can call, with ids filled in from the client's side. */
  async function sweep(): Promise<{ hits: string[]; reportStatus: number }> {
    const ids = [wsId, clientUserId, 'x'].filter(Boolean);
    const hits: string[] = [];
    let reportStatus = 0;
    for (const r of h.app.hirzRoutes.filter(
      (x) => x.method === 'GET' && ['user', 'admin', 'session'].includes(x.policy),
    )) {
      if (r.url.includes('/master-key')) continue; // setup-only
      const urls = r.url.includes(':') ? ids.map((id) => r.url.replace(/:(\w+)/g, id)) : [r.url];
      for (const url of urls) {
        const res = await op.get(url);
        if (r.url === '/api/v1/admin/workspaces/:id/report' && url.includes(wsId))
          reportStatus = res.statusCode;
        for (const m of MARKERS) if (res.body.includes(m)) hits.push(`${url} contains ${m}`);
      }
    }
    return { hits, reportStatus };
  }

  it('before consent: the console and every other GET route show none of it', async () => {
    const { hits, reportStatus } = await sweep();
    // The operator's user list may name the client user (account administration); nothing else may.
    expect(hits.filter((x) => !(x.startsWith('/api/v1/admin/users') && x.endsWith('Name dana')))).toEqual([]);
    expect(reportStatus).toBe(403);
  }, 60_000);

  it('after consent: the report is aggregate only, and still no client data anywhere', async () => {
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = ?').run(Date.now());
    expect((await client.put('/api/v1/household/msp-share', { share: true })).statusCode).toBe(200);
    const { hits, reportStatus } = await sweep();
    expect(reportStatus).toBe(200);
    expect(hits.filter((x) => !(x.startsWith('/api/v1/admin/users') && x.endsWith('Name dana')))).toEqual([]);
  }, 60_000);

  it('the operator cannot join, invite into, or act inside a workspace with members', async () => {
    expect((await op.post(`/api/v1/admin/workspaces/${wsId}/invite`, {})).json().code).toMatch(
      /forbidden|conflict|validation|not_found/,
    );
    expect((await op.req('DELETE', `/api/v1/admin/workspaces/${wsId}`)).statusCode).toBeGreaterThanOrEqual(
      400,
    );
    // The operator isn't a member, so household routes act on their own (absent) household.
    expect((await op.get('/api/v1/household')).json().household ?? null).toBeNull();
  });
});
