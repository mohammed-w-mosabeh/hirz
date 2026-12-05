import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerRequest, WorkerResponse } from './protocol.ts';

/**
 * Page side of the import worker (ADR 0012): ids match requests to replies, files are transferred (the
 * page doesn't keep a copy), errors surface as codes, terminate rejects whatever is pending, and the PRF
 * is evaluated locally with a challenge that is never sent anywhere.
 */

class FakeWorker {
  static last: FakeWorker | undefined;
  static created = 0;
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null = null;
  sent: { msg: WorkerRequest; transfer: Transferable[] }[] = [];
  terminated = false;
  readonly url: URL;
  readonly opts: WorkerOptions;
  constructor(url: URL, opts: WorkerOptions) {
    this.url = url;
    this.opts = opts;
    FakeWorker.last = this;
    FakeWorker.created++;
  }
  postMessage(msg: WorkerRequest, transfer: Transferable[]) {
    this.sent.push({ msg, transfer });
  }
  reply(r: WorkerResponse) {
    this.onmessage?.({ data: r } as MessageEvent<WorkerResponse>);
  }
  terminate() {
    this.terminated = true;
  }
}

beforeEach(() => {
  vi.resetModules();
  FakeWorker.last = undefined;
  FakeWorker.created = 0;
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe('vaultWorker', () => {
  it('starts lazily as a module worker and matches replies to requests', async () => {
    const { vaultWorker } = await import('./vaultClient.ts');
    expect(FakeWorker.created).toBe(0);
    const a = vaultWorker.call({ op: 'lock' });
    const b = vaultWorker.call({ op: 'createHrk' });
    const w = FakeWorker.last!;
    expect(w.opts).toMatchObject({ type: 'module' });
    expect(String(w.url)).toContain('import.worker');
    const [ida, idb] = w.sent.map((s) => s.msg.id);
    expect(ida).not.toBe(idb);
    w.reply({ id: idb!, result: { sealed: 's', forKey: 'k' } });
    w.reply({ id: ida!, result: { unlocked: false } });
    w.reply({ id: 999, result: { unlocked: true } }); // unknown id: ignored
    await expect(a).resolves.toEqual({ unlocked: false });
    await expect(b).resolves.toEqual({ sealed: 's', forKey: 'k' });
    vaultWorker.call({ op: 'lock' });
    expect(FakeWorker.created).toBe(1);
  });

  it('transfers the file buffer for import and csvColumns, nothing else', async () => {
    const { vaultWorker } = await import('./vaultClient.ts');
    const file = new ArrayBuffer(8);
    void vaultWorker.call({ op: 'import', file, source: null, checkPwned: false });
    const csv = new ArrayBuffer(4);
    void vaultWorker.call({ op: 'csvColumns', file: csv });
    void vaultWorker.call({
      op: 'unlock',
      kind: 'passphrase',
      secret: 'pw',
      salt: null,
      wrapped: 'w',
      userId: 'u',
    });
    const sent = FakeWorker.last!.sent;
    expect(sent[0]!.transfer).toEqual([file]);
    expect(sent[1]!.transfer).toEqual([csv]);
    expect(sent[2]!.transfer).toEqual([]);
  });

  it('reports progress, then rejects with the error code', async () => {
    const { vaultWorker, VaultError } = await import('./vaultClient.ts');
    const progress = vi.fn();
    const p = vaultWorker.call(
      { op: 'import', file: new ArrayBuffer(1), source: null, checkPwned: true },
      progress,
    );
    const w = FakeWorker.last!;
    const id = w.sent[0]!.msg.id;
    w.reply({ id, progress: { done: 1, total: 3 } });
    w.reply({ id, error: 'wrong_secret' });
    await expect(p).rejects.toBeInstanceOf(VaultError);
    await expect(p).rejects.toMatchObject({ code: 'wrong_secret' });
    expect(progress).toHaveBeenCalledWith(1, 3);
  });

  it('terminate kills the worker (dropping the CS) and rejects pending calls as locked', async () => {
    const { vaultWorker } = await import('./vaultClient.ts');
    const p = vaultWorker.call({ op: 'createHrk' });
    const w = FakeWorker.last!;
    vaultWorker.terminate();
    expect(w.terminated).toBe(true);
    await expect(p).rejects.toMatchObject({ code: 'locked' });
    void vaultWorker.call({ op: 'lock' });
    expect(FakeWorker.created).toBe(2); // a fresh worker, with no memory of the old one
  });
});

describe('evaluatePrf', () => {
  const credId = 'AQIDBA'; // bytes 1,2,3,4

  it('asks for the PRF with user verification and a local random challenge; returns the output', async () => {
    let options: CredentialRequestOptions | undefined;
    const output = new Uint8Array(32).fill(7).buffer;
    vi.stubGlobal('navigator', {
      credentials: {
        get: vi.fn(async (o: CredentialRequestOptions) => {
          options = o;
          return {
            rawId: new Uint8Array([9, 9]).buffer,
            getClientExtensionResults: () => ({ prf: { results: { first: output } } }),
          };
        }),
      },
    });
    const { evaluatePrf } = await import('./vaultClient.ts');
    const r = await evaluatePrf([credId]);
    expect(r.credentialId).toBe('CQk');
    expect([...r.output]).toEqual(new Array(32).fill(7));
    const pk = options!.publicKey!;
    expect(pk.userVerification).toBe('required');
    expect((pk.challenge as Uint8Array).length).toBe(32);
    expect([...new Uint8Array(pk.allowCredentials![0]!.id as Uint8Array)]).toEqual([1, 2, 3, 4]);
    const salt = (pk.extensions as { prf: { eval: { first: Uint8Array } } }).prf.eval.first;
    const expected = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode('hirz-cs-v1')),
    );
    expect([...salt]).toEqual([...expected]);
  });

  it('maps a cancelled ceremony and a missing PRF result to codes', async () => {
    vi.stubGlobal('navigator', {
      credentials: { get: vi.fn(async () => Promise.reject(new Error('NotAllowedError'))) },
    });
    let mod = await import('./vaultClient.ts');
    await expect(mod.evaluatePrf([credId])).rejects.toMatchObject({ code: 'passkey_cancelled' });
    vi.resetModules();
    vi.stubGlobal('navigator', {
      credentials: {
        get: vi.fn(async () => ({ rawId: new ArrayBuffer(1), getClientExtensionResults: () => ({}) })),
      },
    });
    mod = await import('./vaultClient.ts');
    await expect(mod.evaluatePrf([credId])).rejects.toMatchObject({ code: 'prf_unavailable' });
    vi.resetModules();
    vi.stubGlobal('navigator', { credentials: { get: vi.fn(async () => null) } });
    mod = await import('./vaultClient.ts');
    await expect(mod.evaluatePrf([credId])).rejects.toMatchObject({ code: 'prf_unavailable' });
  });
});
