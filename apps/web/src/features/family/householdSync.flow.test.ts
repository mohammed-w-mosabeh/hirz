import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Household key upkeep (ADR 0019) from the page's side. Only public keys and sealed boxes may reach the
 * server; the HRK is created once, by an admin, only when nobody holds one; a failing seal for one member
 * doesn't stop the others.
 */

const calls: { method: string; path: string; body?: unknown }[] = [];
let state: Record<string, unknown> | null;
const worker = vi.fn();

vi.mock('../../lib/api.ts', () => ({
  api: {
    get: vi.fn(async (path: string) => {
      calls.push({ method: 'GET', path });
      return { household: state, canCreate: false };
    }),
    put: vi.fn(async (path: string, body: unknown) => {
      calls.push({ method: 'PUT', path, body });
      if (path.includes('/members/u_bad/')) throw new Error('key changed');
      if (path === '/household/me/box-key')
        state = { ...state!, myBoxPublicKey: (body as { publicKey: string }).publicKey, mySealedHrk: null };
      return { household: state, canCreate: false };
    }),
  },
}));
vi.mock('../passwords/vaultClient.ts', () => ({ vaultWorker: { call: (req: unknown) => worker(req) } }));

const member = (userId: string, over: Record<string, unknown> = {}) => ({
  userId,
  boxPublicKey: `pk_${userId}`,
  hasHrk: false,
  ...over,
});
const household = (over: Record<string, unknown> = {}) => ({
  myRole: 'admin',
  myBoxPublicKey: 'pk_me',
  mySealedHrk: null,
  members: [member('u_me', { boxPublicKey: 'pk_me' })],
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  worker.mockReset();
});

describe('syncHousehold', () => {
  it('does nothing outside a household', async () => {
    state = null;
    const { syncHousehold } = await import('./householdSync.ts');
    expect(await syncHousehold()).toEqual({ skipped: true, hasHrk: false, shared: 0 });
    expect(worker).not.toHaveBeenCalled();
  });

  it('publishes a new public key, then re-opens with the server’s fresh state', async () => {
    state = household({ myRole: 'member', myBoxPublicKey: 'pk_old', mySealedHrk: 'sealed_to_old' });
    worker.mockResolvedValue({ publicKey: 'pk_me', hasHrk: false, hrkUnreadable: true });
    const { syncHousehold } = await import('./householdSync.ts');
    expect(await syncHousehold()).toEqual({ skipped: false, hasHrk: false, shared: 0 });
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([
      { method: 'PUT', path: '/household/me/box-key', body: { publicKey: 'pk_me' } },
    ]);
    expect(worker).toHaveBeenNthCalledWith(1, { op: 'household', sealedHrk: 'sealed_to_old' });
    expect(worker).toHaveBeenNthCalledWith(2, { op: 'household', sealedHrk: null });
  });

  it('first admin: creates the HRK sealed to themselves, then seals it to waiting members', async () => {
    state = household({
      members: [
        member('u_me', { boxPublicKey: 'pk_me' }),
        member('u_a'),
        member('u_bad'),
        member('u_nokey', { boxPublicKey: null }),
      ],
    });
    worker.mockImplementation(
      async (req: { op: string; members?: { userId: string; publicKey: string }[] }) => {
        if (req.op === 'household') return { publicKey: 'pk_me', hasHrk: false, hrkUnreadable: false };
        if (req.op === 'createHrk') return { sealed: 'S_me', forKey: 'pk_me' };
        if (req.op === 'sealFor')
          return {
            seals: req.members!.map((m) => ({
              userId: m.userId,
              sealed: `S_${m.userId}`,
              forKey: m.publicKey,
            })),
          };
        throw new Error(req.op);
      },
    );
    const { syncHousehold } = await import('./householdSync.ts');
    const r = await syncHousehold();
    // u_me now holds it (server state unchanged in this fake, so u_me is still "waiting" too).
    expect(r.hasHrk).toBe(true);
    const sealFor = worker.mock.calls.map((c) => c[0]).find((c) => c.op === 'sealFor');
    expect(sealFor.members.map((m: { userId: string }) => m.userId)).not.toContain('u_nokey');
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts[0]).toEqual({
      method: 'PUT',
      path: '/household/members/u_me/hrk',
      body: { sealed: 'S_me', forKey: 'pk_me' },
    });
    // Every body sent is a sealed box + public key, nothing else.
    for (const p of puts) expect(Object.keys(p.body as object).sort()).toEqual(['forKey', 'sealed']);
    // u_bad failed; the rest went through.
    expect(puts.some((p) => p.path === '/household/members/u_a/hrk')).toBe(true);
    expect(r.shared).toBe(puts.length - 1 - 1);
  });

  it('never creates a second HRK when another member already holds one', async () => {
    state = household({
      members: [member('u_me', { boxPublicKey: 'pk_me' }), member('u_b', { hasHrk: true })],
    });
    worker.mockResolvedValue({ publicKey: 'pk_me', hasHrk: false, hrkUnreadable: false });
    const { syncHousehold } = await import('./householdSync.ts');
    expect(await syncHousehold()).toEqual({ skipped: false, hasHrk: false, shared: 0 });
    expect(worker.mock.calls.map((c) => c[0].op)).toEqual(['household']);
  });

  it('a holder with nobody waiting sends nothing', async () => {
    state = household({ members: [member('u_me', { boxPublicKey: 'pk_me', hasHrk: true })] });
    worker.mockResolvedValue({ publicKey: 'pk_me', hasHrk: true, hrkUnreadable: false });
    const { syncHousehold } = await import('./householdSync.ts');
    expect(await syncHousehold()).toEqual({ skipped: false, hasHrk: true, shared: 0 });
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });
});
