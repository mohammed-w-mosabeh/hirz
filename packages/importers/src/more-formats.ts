import { child, childrenNamed, parseXml, type XmlNode } from './xml.ts';
import { cleanUrls, finish, ImportError, pw, str, toMs, type ParseResult, type VaultItem } from './types.ts';

type J = Record<string, unknown>;
const obj = (v: unknown): J | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// ---- KeePass 2.x XML ----

/** `<?xml …?>`, then any comments, then `<KeePassFile`. A linear scan: the equivalent regex backtracks. */
export const isKeePassXml = (text: string): boolean => {
  let i = 0;
  const skipSpace = () => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
  };
  if (text.startsWith('<?xml', 0)) {
    const end = text.indexOf('?>', 5);
    if (end === -1 || text.slice(0, end).includes('>')) return false;
    i = end + 2;
    skipSpace();
  }
  while (text.startsWith('<!--', i)) {
    const end = text.indexOf('-->', i + 4);
    if (end === -1) return false;
    i = end + 3;
    skipSpace();
  }
  return text.startsWith('<KeePassFile', i) && /[\s>]/.test(text[i + 12] ?? '');
};

/**
 * KeePassFile > Root > Group (> Group…) > Entry > String{Key,Value}. Only an Entry's direct
 * children count, so `History` copies of an entry are skipped. The recycle bin group is skipped.
 */
export function parseKeePassXml(text: string): ParseResult {
  const doc = parseXml(text);
  if (doc.name !== 'KeePassFile') throw new ImportError('unknown_format');
  const recycleBin = child(child(doc, 'Meta'), 'RecycleBinUUID')?.text.trim() || null;
  const items: VaultItem[] = [];
  const walk = (g: XmlNode) => {
    if (recycleBin && child(g, 'UUID')?.text.trim() === recycleBin) return;
    for (const e of childrenNamed(g, 'Entry')) {
      const fields = new Map<string, string>();
      for (const s of childrenNamed(e, 'String'))
        fields.set(child(s, 'Key')?.text ?? '', child(s, 'Value')?.text ?? '');
      items.push({
        name: str(fields.get('Title')),
        urls: cleanUrls([fields.get('URL')]),
        username: str(fields.get('UserName')),
        password: pw(fields.get('Password')),
        hasTotp: !!(
          str(fields.get('otp')) ||
          str(fields.get('TimeOtp-Secret-Base32')) ||
          str(fields.get('TOTP Seed'))
        ),
        hasPasskey: !!str(fields.get('KPEX_PASSKEY_CREDENTIAL_ID')),
        modifiedAt: toMs(child(child(e, 'Times'), 'LastModificationTime')?.text),
      });
    }
    for (const sub of childrenNamed(g, 'Group')) walk(sub);
  };
  for (const g of childrenNamed(child(doc, 'Root'), 'Group')) walk(g);
  return finish('keepass2', items);
}

// ---- Enpass JSON ----

/** Enpass items carry `template_type`; Bitwarden items (which may also have `fields`) have a numeric `type`. */
export function isEnpassJson(d: J): boolean {
  const items = arr(d.items).map(obj);
  if (items.some((i) => typeof i?.template_type === 'string')) return true;
  return items.some((i) => Array.isArray(i?.fields)) && !items.some((i) => typeof i?.type === 'number');
}

/** Enpass: { folders, items: [{ title, template_type, fields: [{ type, value }], trashed, archived, updated_at }] }. */
export function parseEnpassJson(d: J): ParseResult {
  let skipped = 0;
  const items: VaultItem[] = [];
  for (const raw of arr(d.items)) {
    const it = obj(raw);
    const fields = arr(it?.fields)
      .map(obj)
      .filter((f): f is J => !!f && f.deleted !== 1 && f.deleted !== true);
    const val = (...types: string[]) =>
      fields.find((f) => types.includes(String(f.type)) && str(f.value))?.value;
    const tpl = typeof it?.template_type === 'string' ? it.template_type : '';
    const password = pw(val('password'));
    const login =
      tpl.startsWith('login.') ||
      tpl.startsWith('password.') ||
      (!!password && !tpl.startsWith('identity.') && !tpl.startsWith('creditcard.'));
    if (
      !it ||
      !login ||
      it.trashed === 1 ||
      it.trashed === true ||
      it.archived === 1 ||
      it.archived === true
    ) {
      skipped++;
      continue;
    }
    items.push({
      name: str(it.title),
      urls: cleanUrls(fields.filter((f) => f.type === 'url').map((f) => f.value)),
      username: str(val('username')) ?? str(val('email')),
      password,
      hasTotp: !!str(val('totp')),
      hasPasskey: false,
      modifiedAt: toMs(it.updated_at),
    });
  }
  return finish('enpass', items, skipped);
}
