import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HouseholdState, MspSettings, WorkspaceList, WorkspaceReport } from '@hirz/shared';
import { logoType } from '../src/msp/service.ts';
import { completeSetup, makeHarness, registerPasskey, type Client, type Harness } from './harness.ts';

/** Pro / MSP mode: workspaces, consent, branding (ADR 0046). */

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

let h: Harness;
let op: Client;
beforeEach(async () => {
  h = await makeHarness();
  op = (await completeSetup(h)).c;
});
afterEach(async () => h.close());

const freshReauth = () => h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = ?').run(Date.now());
const enable = async () => {
  const res = await op.patch('/api/v1/admin/msp', {
    enabled: true,
    name: 'Acme IT',
    contact: 'help@acme.test',
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as MspSettings;
};
const createWorkspace = async (name = 'Bakery') => {
  const res = await op.post('/api/v1/admin/workspaces', { name, adminNameHint: 'Dana' });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { workspace: { id: string }; url: string; token: string };
};
const join = async (token: string, handle: string) => {
  const c = h.client();
  const res = await c.post(`/api/v1/invites/${token}/accept`, {
    displayName: `Name ${handle}`,
    handle,
    locale: 'en',
  });
  expect(res.statusCode, res.body).toBe(200);
  await registerPasskey(h, c);
  return c;
};
const list = async () => ((await op.get('/api/v1/admin/workspaces')).json() as WorkspaceList).workspaces;

describe('MSP settings and branding', () => {
  it('is off by default: no branding, no console, no sharing switch', async () => {
    expect((await op.get('/api/v1/branding')).json()).toEqual({ branding: null });
    expect((await op.get('/api/v1/admin/workspaces')).json().code).toBe('not_found');
    expect((await op.post('/api/v1/household', { name: 'Home' })).statusCode).toBe(200);
    expect(((await op.get('/api/v1/household')).json() as HouseholdState).household!.msp).toBeNull();
    expect((await op.put('/api/v1/household/msp-share', { share: true })).json().code).toBe('not_found');
  });

  it('needs a name to turn on, then shows branding to every user', async () => {
    expect((await op.patch('/api/v1/admin/msp', { enabled: true })).json().code).toBe('validation');
    await enable();
    expect((await op.get('/api/v1/branding')).json().branding).toMatchObject({
      name: 'Acme IT',
      contact: 'help@acme.test',
      logo: null,
    });
    expect((await op.patch('/api/v1/admin/msp', { accent: 'red' })).json().code).toBe('validation');
  });

  it('accepts PNG/JPEG logos by content only, never SVG or oversize', async () => {
    await enable();
    const put = (type: string, bytes: Buffer) =>
      op.put('/api/v1/admin/msp/logo', { type, data: bytes.toString('base64') });
    expect((await put('image/png', SVG)).json().code).toBe('validation');
    expect((await put('image/jpeg', PNG)).json().code).toBe('validation');
    expect((await put('image/svg+xml', SVG)).json().code).toBe('validation');
    expect((await put('image/png', Buffer.concat([PNG, Buffer.alloc(70_000)]))).statusCode).toBe(400);
    const ok = await put('image/png', PNG);
    expect(ok.statusCode, ok.body).toBe(200);
    expect((ok.json() as MspSettings).branding.logo).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    expect((await op.req('DELETE', '/api/v1/admin/msp/logo')).json().branding.logo).toBeNull();
    expect(logoType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
  });
});

describe('workspaces', () => {
  it('operator creates a workspace without joining, invites only the first admin', async () => {
    await enable();
    const ws = await createWorkspace();
    expect(ws.url).toBe(`http://localhost:8080/join/${ws.token}`);
    expect(((await op.get('/api/v1/household')).json() as HouseholdState).household).toBeNull();
    let [w] = await list();
    expect(w).toMatchObject({ name: 'Bakery', members: 0, hasAdmin: false, sharedAt: null });
    expect(w!.adminInvite).toMatchObject({ role: 'admin', nameHint: 'Dana' });

    // The invite is shown as coming from the provider.
    expect((await h.client().get(`/api/v1/invites/${ws.token}`)).json()).toMatchObject({
      householdName: 'Bakery',
      role: 'admin',
      invitedBy: 'Acme IT',
    });

    // A second invite replaces the first while nobody has joined.
    const again = (await op.post(`/api/v1/admin/workspaces/${ws.workspace.id}/invite`, {})).json();
    expect((await h.client().get(`/api/v1/invites/${ws.token}`)).json().code).toBe('not_found');
    const dana = await join(again.token, 'dana');
    expect(((await dana.get('/api/v1/household')).json() as HouseholdState).household!.myRole).toBe('admin');

    [w] = await list();
    expect(w).toMatchObject({ members: 1, activeMembers: 1, hasAdmin: true, adminInvite: null });
    // Once the client has an admin, the operator can't add people or delete the workspace.
    expect((await op.post(`/api/v1/admin/workspaces/${ws.workspace.id}/invite`, {})).json().code).toBe(
      'conflict',
    );
    expect((await op.req('DELETE', `/api/v1/admin/workspaces/${ws.workspace.id}`)).json().code).toBe(
      'conflict',
    );
  });

  it('creating needs re-auth; an empty workspace can be deleted', async () => {
    await enable();
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL').run();
    expect((await op.post('/api/v1/admin/workspaces', { name: 'X' })).json().code).toBe('reauth_required');
    freshReauth();
    const ws = await createWorkspace('Empty');
    expect((await op.req('DELETE', `/api/v1/admin/workspaces/${ws.workspace.id}`)).statusCode).toBe(200);
    expect(await list()).toEqual([]);
    expect((await h.client().get(`/api/v1/invites/${ws.token}`)).json().code).toBe('not_found');
  });

  it('overview only with the client admin’s consent, aggregate only, audited', async () => {
    await enable();
    const ws = await createWorkspace();
    const dana = await join(ws.token, 'dana');
    const report = () => op.get(`/api/v1/admin/workspaces/${ws.workspace.id}/report`);
    expect((await report()).json().code).toBe('forbidden');

    let hs = (await dana.get('/api/v1/household')).json() as HouseholdState;
    expect(hs.household!.msp).toEqual({ provider: 'Acme IT', sharedAt: null });
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL').run();
    expect((await dana.put('/api/v1/household/msp-share', { share: true })).json().code).toBe(
      'reauth_required',
    );
    freshReauth();
    hs = (await dana.put('/api/v1/household/msp-share', { share: true })).json();
    expect(hs.household!.msp!.sharedAt).toBeTypeOf('number');

    const res = await report();
    expect(res.statusCode, res.body).toBe(200);
    const r = res.json() as WorkspaceReport;
    expect(r.workspace.sharedAt).toBe(hs.household!.msp!.sharedAt);
    expect(Object.keys(r.overview).sort()).toEqual(['score', 'severity', 'topKinds', 'trend']);
    expect(res.body).not.toContain('Name dana');
    expect(res.body).not.toContain('dana');

    const audit = (await op.get('/api/v1/admin/audit')).json();
    const actions = audit.entries.map((e: { action: string }) => e.action);
    expect(actions).toContain('msp.overview_viewed');
    expect(actions).toContain('household.msp_share_on');

    // Turning it off takes effect at once and needs no re-auth.
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL').run();
    await dana.put('/api/v1/household/msp-share', { share: false });
    expect((await report()).json().code).toBe('forbidden');
  });

  it('regular members can neither see the console nor flip sharing', async () => {
    await enable();
    const ws = await createWorkspace();
    const dana = await join(ws.token, 'dana');
    freshReauth();
    const inv = (await dana.post('/api/v1/household/invites', { role: 'member' })).json();
    const sam = await join(inv.token, 'sam');
    expect((await sam.get('/api/v1/admin/workspaces')).json().code).toBe('forbidden');
    expect((await sam.put('/api/v1/household/msp-share', { share: true })).json().code).toBe('forbidden');
    // Every member sees whether sharing is on (disclosure).
    expect(((await sam.get('/api/v1/household')).json() as HouseholdState).household!.msp).toEqual({
      provider: 'Acme IT',
      sharedAt: null,
    });
  });
});
