/// <reference lib="webworker" />
import {
  analysisKeys,
  analyze,
  newClientSecret,
  newSalt,
  passphraseWrappingKey,
  prfWrappingKey,
  unwrapClientSecret,
  wrapClientSecret,
  type WrapKind,
} from '@hirz/analysis';
import { fromBase64Url, toBase64Url } from '@hirz/crypto';
import { ImportError, parseExport, type SourceType } from '@hirz/importers';
import type { ImportCreate } from '@hirz/shared';
import type { WorkerRequest, WorkerResponse } from './protocol.ts';

/**
 * Zero-knowledge import worker (PLAN §5.1, ADR 0012). The vault file, the plaintext passwords and the
 * Client Secret only ever exist inside this worker. It hands back derived facts and opaque wraps.
 */
declare const self: DedicatedWorkerGlobalScope;

let cs: Uint8Array | undefined;

async function wrappingKey(
  kind: WrapKind,
  secret: string | Uint8Array,
  salt: Uint8Array,
): Promise<Uint8Array> {
  return kind === 'prf'
    ? prfWrappingKey(secret as Uint8Array)
    : passphraseWrappingKey(secret as string, salt);
}

async function handle(req: WorkerRequest): Promise<WorkerResponse['result']> {
  switch (req.op) {
    case 'unlock': {
      const salt = req.salt ? fromBase64Url(req.salt) : new Uint8Array(16);
      const key = await wrappingKey(req.kind, req.secret, salt);
      cs = await unwrapClientSecret(key, req.wrapped, req.userId, req.kind);
      return { unlocked: true };
    }
    case 'create': {
      const salt = newSalt();
      cs = newClientSecret();
      const wrapped = await wrapClientSecret(
        await wrappingKey(req.kind, req.secret, salt),
        cs,
        req.userId,
        req.kind,
      );
      return { wrapped, salt: req.kind === 'passphrase' ? toBase64Url(salt) : null };
    }
    case 'wrap': {
      if (!cs) throw new Error('locked');
      const salt = newSalt();
      const wrapped = await wrapClientSecret(
        await wrappingKey(req.kind, req.secret, salt),
        cs,
        req.userId,
        req.kind,
      );
      return { wrapped, salt: req.kind === 'passphrase' ? toBase64Url(salt) : null };
    }
    case 'lock':
      cs?.fill(0);
      cs = undefined;
      return { unlocked: false };
    case 'import': {
      if (!cs) throw new Error('locked');
      const parsed = await parseExport(
        new Uint8Array(req.file),
        (req.source ?? undefined) as SourceType | undefined,
      );
      const keys = await analysisKeys(cs);
      const result = await analyze(parsed.items, {
        keys,
        fetchRange: req.checkPwned
          ? async (prefix) => {
              const res = await fetch(`/api/v1/pwned/range/${prefix}`, { credentials: 'same-origin' });
              if (!res.ok) throw new Error(`range ${res.status}`);
              return res.text();
            }
          : undefined,
        onProgress: (done, total) =>
          self.postMessage({ id: req.id, progress: { done, total } } satisfies WorkerResponse),
      });
      keys.reuse.fill(0);
      keys.username.fill(0);
      const payload: ImportCreate = {
        sourceType: parsed.source,
        via: 'web',
        entries: result.entries,
        skipped: parsed.skipped,
      };
      return { payload, prefixesSent: result.prefixesSent.length, pwnedChecked: result.pwnedChecked };
    }
  }
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    self.postMessage({ id: req.id, result: await handle(req) } satisfies WorkerResponse);
  } catch (e) {
    const code =
      e instanceof ImportError
        ? e.code
        : e instanceof Error && e.message === 'wrong_secret'
          ? 'wrong_secret'
          : e instanceof Error && e.message === 'locked'
            ? 'locked'
            : 'failed';
    self.postMessage({ id: req.id, error: code } satisfies WorkerResponse);
  }
};
