import type { DomainChecks } from '@hirz/shared';
import type { DnsAnswer, DnsType } from '../egress/dns.ts';

/** DNS-based checks of one owned domain (ADR 0025, PLAN §2.7). Pure apart from the lookup function. */

export type Lookup = (name: string, type: DnsType) => Promise<DnsAnswer>;

/** Selectors tried when the user hasn't named any (big providers' defaults). */
export const COMMON_DKIM_SELECTORS = [
  'default',
  'google',
  'selector1',
  'selector2',
  'k1',
  'k2',
  's1',
  's2',
  'dkim',
  'mail',
  'fm1',
  'protonmail',
] as const;

const records = (a: DnsAnswer) => (a.status === 'ok' ? a.records : []);
const tagged = (txt: string[], prefix: RegExp) => txt.filter((t) => prefix.test(t.trim()));

/** SPF verdict from the TXT records at the domain (RFC 7208). */
export function spfVerdict(txt: string[]): DomainChecks['spf'] {
  const spf = tagged(txt, /^v=spf1(\s|$)/i);
  if (spf.length === 0) return { status: 'missing', record: null };
  if (spf.length > 1) return { status: 'multiple', record: null };
  const rec = spf[0]!.trim();
  const terms = rec.toLowerCase().split(/\s+/);
  const all = terms.find((t) => /^[+\-~?]?all$/.test(t));
  const record = rec.slice(0, 500);
  if (!all) return { status: terms.some((t) => t.startsWith('redirect=')) ? 'ok' : 'permissive', record };
  if (all === '-all') return { status: 'ok', record };
  if (all === '~all') return { status: 'softfail', record };
  return { status: 'permissive', record }; // +all, all, ?all
}

/** DMARC verdict from the TXT records at _dmarc (RFC 7489). */
export function dmarcVerdict(txt: string[]): DomainChecks['dmarc'] {
  const dm = tagged(txt, /^v=DMARC1\s*(;|$)/i);
  if (dm.length === 0) return { status: 'missing', record: null };
  const record = dm[0]!.trim().slice(0, 500);
  if (dm.length > 1) return { status: 'invalid', record };
  const p = /(?:^|;)\s*p\s*=\s*([a-z]+)/i.exec(record)?.[1]?.toLowerCase();
  if (p === 'reject' || p === 'quarantine' || p === 'none') return { status: p, record };
  return { status: 'invalid', record };
}

/** `0 .` null MX (RFC 7505) means "no mail". */
const acceptsMail = (mx: string[]) => mx.some((m) => !/^0\s+\.?$/.test(m.trim()));

export interface CheckOptions {
  dkimSelectors: readonly string[];
  subdomains: readonly string[];
  now: number;
}

export async function checkDomain(lookup: Lookup, name: string, o: CheckOptions): Promise<DomainChecks> {
  const errors: string[] = [];
  const get = async (n: string, t: DnsType) => {
    const a = await lookup(n, t);
    if (a.status === 'error') errors.push(`${t} ${n}`);
    return a;
  };
  const [apexTxt, dmarcTxt, mx, stsTxt, rptTxt, caa, ds, ns] = await Promise.all([
    get(name, 'TXT'),
    get(`_dmarc.${name}`, 'TXT'),
    get(name, 'MX'),
    get(`_mta-sts.${name}`, 'TXT'),
    get(`_smtp._tls.${name}`, 'TXT'),
    get(name, 'CAA'),
    get(name, 'DS'),
    get(name, 'NS'),
  ]);
  const selectors = o.dkimSelectors.length ? o.dkimSelectors : COMMON_DKIM_SELECTORS;
  const dkimFound: string[] = [];
  await Promise.all(
    selectors.map(async (s) => {
      const txt = records(await lookup(`${s}._domainkey.${name}`, 'TXT'));
      if (txt.some((t) => /(^|;)\s*p=[A-Za-z0-9+/=]{20,}/.test(t) || /^v=DKIM1/i.test(t.trim())))
        dkimFound.push(s);
    }),
  );

  // Dangling CNAMEs: a host whose CNAME target doesn't exist can be claimed by whoever registers it.
  const hosts = [...new Set([name, `www.${name}`, ...o.subdomains])];
  const dangling: string[] = [];
  await Promise.all(
    hosts.map(async (h) => {
      const target = records(await lookup(h, 'CNAME'))[0];
      if (!target) return;
      const [a4, a6] = await Promise.all([lookup(target, 'A'), lookup(target, 'AAAA')]);
      if (a4.status === 'nxdomain' && a6.status === 'nxdomain') dangling.push(h);
    }),
  );

  const mxRecords = records(mx);
  return {
    at: o.now,
    resolves: ns.status === 'ok',
    mail: acceptsMail(mxRecords),
    spf: spfVerdict(records(apexTxt)),
    dmarc: dmarcVerdict(records(dmarcTxt)),
    dkim: {
      found: dkimFound.sort(),
      checked: [...selectors],
      userSelectors: o.dkimSelectors.length > 0,
    },
    mtaSts: tagged(records(stsTxt), /^v=STSv1/i).length > 0,
    tlsRpt: tagged(records(rptTxt), /^v=TLSRPTv1/i).length > 0,
    caa: records(caa).length > 0,
    dnssec: ds.status === 'ok' ? true : ds.status === 'error' ? null : false,
    dangling: dangling.sort(),
    errors,
  };
}
