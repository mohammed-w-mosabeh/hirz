import { cleanUrls, finish, ImportError, pw, str, toMs, type ParseResult, type VaultItem } from './types.ts';

/** JSON exports: Bitwarden (unencrypted), Proton Pass (unencrypted), and 1PUX's export.data. */

type J = Record<string, unknown>;
const obj = (v: unknown): J | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : undefined;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function isBitwardenJson(d: J): boolean {
  return Array.isArray(d.items) && ('encrypted' in d || 'folders' in d);
}

/** Bitwarden JSON: { encrypted: false, items: [{ type: 1, name, login: {...}, revisionDate }] }. */
export function parseBitwardenJson(d: J): ParseResult {
  if (d.encrypted === true || typeof d.encKeyValidation_DO_NOT_EDIT === 'string') {
    throw new ImportError('encrypted_export');
  }
  let skipped = 0;
  const items: VaultItem[] = [];
  for (const raw of arr(d.items)) {
    const it = obj(raw);
    const login = obj(it?.login);
    if (!it || it.type !== 1 || !login) {
      skipped++;
      continue;
    }
    items.push({
      name: str(it.name),
      urls: cleanUrls(arr(login.uris).map((u) => obj(u)?.uri)),
      username: str(login.username),
      password: pw(login.password),
      hasTotp: !!str(login.totp),
      hasPasskey: arr(login.fido2Credentials).length > 0,
      modifiedAt: toMs(login.passwordRevisionDate) ?? toMs(it.revisionDate),
    });
  }
  return finish('bitwarden', items, skipped);
}

export function isProtonPassJson(d: J): boolean {
  return !!obj(d.vaults) && ('encrypted' in d || 'userId' in d || 'version' in d);
}

/** Proton Pass JSON: { encrypted: false, vaults: { <id>: { items: [{ data: { type, metadata, content }, modifyTime }] } } }. */
export function parseProtonPassJson(d: J): ParseResult {
  if (d.encrypted === true) throw new ImportError('encrypted_export');
  let skipped = 0;
  const items: VaultItem[] = [];
  for (const vault of Object.values(obj(d.vaults) ?? {})) {
    for (const raw of arr(obj(vault)?.items)) {
      const it = obj(raw);
      const data = obj(it?.data);
      const content = obj(data?.content);
      if (!it || data?.type !== 'login' || !content) {
        skipped++;
        continue;
      }
      items.push({
        name: str(obj(data.metadata)?.name),
        urls: cleanUrls(arr(content.urls)),
        username: str(content.itemUsername) ?? str(content.username) ?? str(content.itemEmail),
        password: pw(content.password),
        hasTotp: !!str(content.totpUri),
        hasPasskey: arr(content.passkeys).length > 0,
        modifiedAt: toMs(it.modifyTime),
      });
    }
  }
  return finish('protonpass', items, skipped);
}

/**
 * 1PUX `export.data`: { accounts: [{ vaults: [{ items: [item] }] }] }.
 * Logins are category "001". Username/password come from `details.loginFields` designations.
 */
export function parseOnePuxData(d: J): ParseResult {
  let skipped = 0;
  const items: VaultItem[] = [];
  for (const account of arr(d.accounts)) {
    for (const vault of arr(obj(account)?.vaults)) {
      for (const raw of arr(obj(vault)?.items)) {
        const it = obj(raw);
        const overview = obj(it?.overview);
        const details = obj(it?.details);
        if (!it || it.categoryUuid !== '001' || it.state === 'archived' || !details) {
          skipped++;
          continue;
        }
        const fields = arr(details.loginFields).map(obj);
        const field = (d: string) => fields.find((f) => f?.designation === d)?.value;
        const sectionFields = arr(details.sections).flatMap((s) => arr(obj(s)?.fields).map(obj));
        items.push({
          name: str(overview?.title),
          urls: cleanUrls([overview?.url, ...arr(overview?.urls).map((u) => obj(u)?.url)]),
          username: str(field('username')),
          password: pw(field('password')),
          hasTotp: sectionFields.some((f) => !!str(obj(f?.value)?.totp)),
          hasPasskey: !!obj(details.passkey) || sectionFields.some((f) => !!obj(obj(f?.value)?.passkey)),
          modifiedAt: toMs(it.updatedAt),
        });
      }
    }
  }
  return finish('1password', items, skipped);
}
