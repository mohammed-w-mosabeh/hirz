/// <reference lib="webworker" />
import {
  analysisKeys,
  analyze,
  deviceWrappingKey,
  newClientSecret,
  newSalt,
  passphraseWrappingKey,
  prfWrappingKey,
  unwrapClientSecret,
  wrapClientSecret,
  type WrapKind,
} from '@hirz/analysis';
import {
  fromBase64Url,
  householdBoxKeyPair,
  newHrk,
  openHrk,
  sealHrk,
  toBase64Url,
  type BoxKeyPair,
} from '@hirz/crypto';
import { csvHeader, guessMapping, ImportError, parseExport, type SourceType } from '@hirz/importers';
import type { ImportCreate } from '@hirz/shared';
import type { WorkerRequest, WorkerResponse } from './protocol.ts';

/**
 * Zero-knowledge import worker (PLAN §5.1, ADR 0012). The vault file, the plaintext passwords and the
 * Client Secret only ever exist inside this worker. It hands back derived facts and opaque wraps.
 */
declare const self: DedicatedWorkerGlobalScope;

let cs: Uint8Array | undefined;
/** Household box key pair and HRK (ADR 0019); cleared on lock with the CS. */
let box: BoxKeyPair | undefined;
let hrk: Uint8Array | undefined;

function forget(): void {
  cs?.fill(0);
  box?.secretKey.fill(0);
  hrk?.fill(0);
  cs = box = hrk = undefined;
}

async function wrappingKey(
  kind: WrapKind,
  secret: string | Uint8Array,
  salt: Uint8Array,
): Promise<Uint8Array> {
  if (kind === 'device') return deviceWrappingKey(secret as Uint8Array);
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
      forget();
      return { unlocked: false };
    case 'household': {
      if (!cs) throw new Error('locked');
      box ??= await householdBoxKeyPair(cs);
      hrk?.fill(0);
      hrk = undefined;
      let hrkUnreadable = false;
      if (req.sealedHrk) {
        try {
          hrk = await openHrk(req.sealedHrk, box);
        } catch {
          hrkUnreadable = true; // sealed to an older key: the server clears it when the new key is set
        }
      }
      return { publicKey: toBase64Url(box.publicKey), hasHrk: !!hrk, hrkUnreadable };
    }
    case 'createHrk': {
      if (!box) throw new Error('locked');
      if (hrk) throw new Error('failed');
      hrk = await newHrk();
      const forKey = toBase64Url(box.publicKey);
      return { sealed: await sealHrk(hrk, forKey), forKey };
    }
    case 'sealFor': {
      if (!hrk) throw new Error('locked');
      const seals = [];
      for (const m of req.members)
        seals.push({ userId: m.userId, sealed: await sealHrk(hrk, m.publicKey), forKey: m.publicKey });
      return { seals };
    }
    case 'csvColumns': {
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(req.file);
      } catch {
        throw new ImportError('invalid_file');
      }
      const { columns, rows } = csvHeader(text);
      return { columns, rows, guess: guessMapping(columns) };
    }
    case 'import': {
      if (!cs) throw new Error('locked');
      const parsed = await parseExport(
        new Uint8Array(req.file),
        (req.source ?? undefined) as SourceType | undefined,
        req.mapping,
      );
      const keys = await analysisKeys(cs, hrk);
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
      keys.household?.fill(0);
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
