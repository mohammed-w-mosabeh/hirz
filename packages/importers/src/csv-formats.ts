import { csvRecords } from './csv.ts';
import {
  cleanUrls,
  finish,
  ImportError,
  pw,
  str,
  toMs,
  type ParseResult,
  type SourceType,
  type VaultItem,
} from './types.ts';

/**
 * CSV exports. Each format is recognised by its header and mapped with a small column table.
 * Detection order matters: more specific headers first.
 */
interface CsvFormat {
  source: SourceType;
  /** Every one of these headers must be present. */
  requires: string[];
  map(r: Record<string, string>): VaultItem | 'skip';
}

const has = (r: Record<string, string>, k: string) => !!str(r[k]);

export const CSV_FORMATS: CsvFormat[] = [
  {
    // Bitwarden: folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp
    source: 'bitwarden',
    requires: ['login_uri', 'login_username', 'login_password'],
    map: (r) =>
      r.type && r.type.trim() !== 'login'
        ? 'skip'
        : {
            name: str(r.name),
            urls: cleanUrls([r.login_uri]),
            username: str(r.login_username),
            password: pw(r.login_password),
            hasTotp: has(r, 'login_totp'),
            hasPasskey: false,
            modifiedAt: null,
          },
  },
  {
    // Proton Pass: type,name,url,email,username,password,note,totp,createTime,modifyTime,vault
    source: 'protonpass',
    requires: ['type', 'name', 'url', 'email', 'username', 'password', 'totp', 'vault'],
    map: (r) =>
      r.type && r.type.trim() !== 'login'
        ? 'skip'
        : {
            name: str(r.name),
            urls: cleanUrls([r.url]),
            username: str(r.username) ?? str(r.email),
            password: pw(r.password),
            hasTotp: has(r, 'totp'),
            hasPasskey: false,
            modifiedAt: toMs(r.modifytime),
          },
  },
  {
    // Firefox: url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged
    source: 'firefox',
    requires: ['url', 'username', 'password', 'guid', 'timepasswordchanged'],
    map: (r) => ({
      name: null,
      urls: cleanUrls([r.url]),
      username: str(r.username),
      password: pw(r.password),
      hasTotp: false,
      hasPasskey: false,
      modifiedAt: toMs(r.timepasswordchanged),
    }),
  },
  {
    // KeePassXC: Group,Title,Username,Password,URL,Notes,TOTP,Icon,Last Modified,Created
    source: 'keepassxc',
    requires: ['group', 'title', 'username', 'password', 'url', 'last modified'],
    map: (r) => ({
      name: str(r.title),
      urls: cleanUrls([r.url]),
      username: str(r.username),
      password: pw(r.password),
      hasTotp: has(r, 'totp'),
      hasPasskey: false,
      modifiedAt: toMs(r['last modified']),
    }),
  },
  {
    // 1Password 8: Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes
    source: '1password',
    requires: ['title', 'url', 'username', 'password', 'otpauth', 'archived'],
    map: (r) => ({
      name: str(r.title),
      urls: cleanUrls([r.url]),
      username: str(r.username),
      password: pw(r.password),
      hasTotp: has(r, 'otpauth'),
      hasPasskey: false,
      modifiedAt: null,
    }),
  },
  {
    // Apple Passwords / Safari: Title,URL,Username,Password,Notes,OTPAuth
    source: 'apple',
    requires: ['title', 'url', 'username', 'password', 'otpauth'],
    map: (r) => ({
      name: str(r.title),
      urls: cleanUrls([r.url]),
      username: str(r.username),
      password: pw(r.password),
      hasTotp: has(r, 'otpauth'),
      hasPasskey: false,
      modifiedAt: null,
    }),
  },
  {
    // LastPass: url,username,password,totp,extra,name,grouping,fav. url "http://sn" = secure note.
    source: 'lastpass',
    requires: ['url', 'username', 'password', 'extra', 'name', 'grouping'],
    map: (r) =>
      r.url?.trim() === 'http://sn' || has(r, 'profilename')
        ? 'skip'
        : {
            name: str(r.name),
            urls: cleanUrls([r.url]),
            username: str(r.username),
            password: pw(r.password),
            hasTotp: has(r, 'totp'),
            hasPasskey: false,
            modifiedAt: null,
          },
  },
  {
    // NordPass: name,url,additional_urls,username,password,note,cardholdername,…,type,custom_fields.
    source: 'nordpass',
    requires: ['name', 'url', 'username', 'password', 'type', 'cardholdername'],
    map: (r) => {
      if (r.type?.trim() !== 'password') return 'skip';
      let extra: unknown[] = [];
      try {
        const v: unknown = r.additional_urls ? JSON.parse(r.additional_urls) : [];
        extra = Array.isArray(v) ? v : [];
      } catch {
        /* not JSON: ignore */
      }
      return {
        name: str(r.name),
        urls: cleanUrls([r.url, ...extra]),
        username: str(r.username) ?? str(r.email),
        password: pw(r.password),
        hasTotp: false,
        hasPasskey: false,
        modifiedAt: null,
      };
    },
  },
  {
    // Dashlane credentials.csv: username,username2,username3,title,password,note,url,category,otpSecret|otpUrl
    source: 'dashlane',
    requires: ['username', 'title', 'password', 'url', 'note', 'category'],
    map: (r) => ({
      name: str(r.title),
      urls: cleanUrls([r.url]),
      username: str(r.username) ?? str(r.username2) ?? str(r.username3),
      password: pw(r.password),
      hasTotp: has(r, 'otpurl') || has(r, 'otpsecret'),
      hasPasskey: false,
      modifiedAt: null,
    }),
  },
  {
    // Chrome / Edge / Brave: name,url,username,password[,note]
    source: 'chromium',
    requires: ['name', 'url', 'username', 'password'],
    map: (r) => ({
      name: str(r.name),
      urls: cleanUrls([r.url]),
      username: str(r.username),
      password: pw(r.password),
      hasTotp: false,
      hasPasskey: false,
      modifiedAt: null,
    }),
  },
];

export function detectCsv(header: string[]): CsvFormat | undefined {
  const set = new Set(header);
  return CSV_FORMATS.find((f) => f.requires.every((h) => set.has(h)));
}

export function parseCsvExport(text: string, expected?: SourceType): ParseResult {
  const { header, records } = csvRecords(text);
  const fmt = expected
    ? CSV_FORMATS.find((f) => f.source === expected && f.requires.every((h) => header.includes(h)))
    : detectCsv(header);
  if (!fmt) throw new ImportError('unknown_format');
  let skipped = 0;
  const items: VaultItem[] = [];
  for (const r of records) {
    const m = fmt.map(r);
    if (m === 'skip') skipped++;
    else items.push(m);
  }
  return finish(fmt.source, items, skipped);
}
