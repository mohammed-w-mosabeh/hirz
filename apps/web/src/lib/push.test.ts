import { afterEach, describe, expect, it, vi } from 'vitest';

/** Web Push subscription on the page (ADR 0048). */

const KEY = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
const keyBytes = () =>
  Uint8Array.from(atob(KEY.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

vi.mock('./api.ts', () => ({ api: { get: vi.fn(async () => ({ publicKey: KEY })) } }));

function env(
  o: { secure?: boolean; permission?: string; existing?: unknown; ready?: boolean; ua?: string } = {},
) {
  const subscribe = vi.fn(async () => ({
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }),
  }));
  const reg = { pushManager: { getSubscription: vi.fn(async () => o.existing ?? null), subscribe } };
  vi.stubGlobal('window', {
    isSecureContext: o.secure ?? true,
    PushManager: function () {},
    Notification: function () {},
    matchMedia: () => ({ matches: false }),
  });
  vi.stubGlobal('Notification', { requestPermission: async () => o.permission ?? 'granted' });
  vi.stubGlobal('navigator', {
    userAgent: o.ua ?? 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0',
    serviceWorker: { ready: o.ready === false ? new Promise(() => {}) : Promise.resolve(reg) },
  });
  return { subscribe, reg };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('push helpers', () => {
  it('labels devices coarsely', async () => {
    const { deviceLabel } = await import('./push.ts');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36')).toBe(
      'Chrome · Android',
    );
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1')).toBe(
      'Safari · iOS',
    );
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537 Edg/130')).toBe('Edge · Windows');
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Firefox/140.0')).toBe('Firefox · macOS');
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0')).toBe('Firefox · Linux');
    expect(deviceLabel('curl/8')).toBe('Browser');
  });

  it('subscribes with the server key and returns only endpoint + keys', async () => {
    const { subscribe } = env();
    const { subscribePush, pushSupported, needsInstall } = await import('./push.ts');
    expect(pushSupported()).toBe(true);
    expect(needsInstall()).toBe(false);
    expect(await subscribePush()).toEqual({
      endpoint: 'https://fcm.googleapis.com/x',
      keys: { p256dh: 'p', auth: 'a' },
    });
    const opts = (subscribe.mock.calls as unknown as unknown[][])[0]![0] as {
      userVisibleOnly: boolean;
      applicationServerKey: Uint8Array;
    };
    expect(opts.userVisibleOnly).toBe(true);
    expect([...opts.applicationServerKey]).toEqual([...keyBytes()]);
  });

  it('replaces a subscription made for another server key, keeps a matching one', async () => {
    const unsubscribe = vi.fn(async () => true);
    const stale = {
      options: { applicationServerKey: new Uint8Array(65).buffer },
      unsubscribe,
      toJSON: () => ({}),
    };
    let e = env({ existing: stale });
    const { subscribePush } = await import('./push.ts');
    await subscribePush();
    expect(unsubscribe).toHaveBeenCalled();
    expect(e.subscribe).toHaveBeenCalled();
    const same = {
      options: { applicationServerKey: keyBytes().buffer },
      unsubscribe: vi.fn(),
      toJSON: () => ({ endpoint: 'https://web.push.apple.com/y', keys: { p256dh: 'p2', auth: 'a2' } }),
    };
    e = env({ existing: same });
    expect((await subscribePush()).endpoint).toBe('https://web.push.apple.com/y');
    expect(e.subscribe).not.toHaveBeenCalled();
    expect(same.unsubscribe).not.toHaveBeenCalled();
  });

  it('fails with codes: insecure context, denied, no service worker', async () => {
    const { subscribePush } = await import('./push.ts');
    env({ secure: false });
    await expect(subscribePush()).rejects.toMatchObject({ code: 'unsupported' });
    env({ permission: 'denied' });
    await expect(subscribePush()).rejects.toMatchObject({ code: 'denied' });
    vi.useFakeTimers();
    env({ ready: false });
    const p = subscribePush();
    const check = expect(p).rejects.toMatchObject({ code: 'no_service_worker' });
    await vi.advanceTimersByTimeAsync(5001);
    await check;
  });
});
