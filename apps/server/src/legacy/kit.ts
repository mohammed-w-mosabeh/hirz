import { intlLocale, resources } from '@hirz/i18n';
import type { Account, Drill, Locale, SecurityKey } from '@hirz/shared';

/** What the emailed kit is built from: the owner's own data at release time (ADR 0039). */
export interface KitData {
  owner: string;
  inactivityDays: number;
  lastActiveAt: number;
  note: string;
  accounts: Account[];
  keys: SecurityKey[];
  /** Identity id → decrypted value (recovery email / phone). */
  identities: Map<string, string>;
  drills: Drill[];
}

type KitCatalog = {
  subject: string;
  intro: string;
  note: string;
  keys: string;
  noKeys: string;
  keyLine: string;
  unknownLocation: string;
  critical: string;
  noCritical: string;
  methods: string;
  none: string;
  drill: string;
  step: Record<'page' | 'pageGeneric' | 'key' | 'codes' | 'email' | 'phone' | 'support', string>;
  footer: string;
};

/** Control characters out, length capped: user-typed labels go into a plain-text email. */
const clean = (s: string, max = 200) =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ')
    .trim()
    .slice(0, max);
const oneLine = (s: string, max = 200) => clean(s.replace(/[\r\n]+/g, ' '), max);
const fill = (s: string, vars: Record<string, string>) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

/** The emergency kit as a plain-text email for a trusted contact, in their language. Pure. */
export function legacyKitEmail(d: KitData, locale: Locale): { subject: string; text: string } {
  const tr = (resources[locale] ?? resources.en).translation;
  const c = tr.legacy.kitEmail as unknown as KitCatalog;
  const methodName = tr.accounts.method as Record<string, string>;
  const drillStatus = tr.reports.kit.drillStatus as Record<string, string>;
  const date = (ms: number) =>
    new Intl.DateTimeFormat(intlLocale(locale, 'latn'), { dateStyle: 'long', timeZone: 'UTC' }).format(ms);
  const owner = oneLine(d.owner, 80);
  const where = (loc: string) => oneLine(loc) || c.unknownLocation;
  const out: string[] = [];
  out.push(fill(c.intro, { owner, days: String(d.inactivityDays), date: date(d.lastActiveAt) }), '');
  const note = clean(d.note, 2000);
  if (note) out.push(fill(c.note, { owner }), note, '');

  out.push(`== ${c.keys} ==`);
  if (d.keys.length === 0) out.push(c.noKeys);
  for (const k of d.keys)
    out.push(
      `- ${fill(c.keyLine, { key: oneLine(k.model ? `${k.label} (${k.model})` : k.label), location: where(k.location) })}`,
    );
  out.push('');

  const crit = d.accounts.filter((a) => a.tier === 'critical' && a.status === 'active');
  out.push(`== ${c.critical} ==`);
  if (crit.length === 0) out.push(c.noCritical);
  for (const a of crit) {
    out.push('');
    const label = oneLine(a.label);
    out.push(label === a.domain ? label : `${label} (${a.domain})`);
    const methods = a.effectiveMethods.map((m) => methodName[m] ?? m).join(', ') || c.none;
    out.push(`  ${fill(c.methods, { methods })}`);
    const drill = d.drills.find((x) => x.accountId === a.id && x.completedAt !== null);
    if (drill?.completedAt)
      out.push(
        `  ${fill(c.drill, { date: date(drill.completedAt), status: drillStatus[drill.status] ?? drill.status })}`,
      );
    const steps: string[] = [];
    const recoveryUrl = a.site.twofa?.recovery;
    steps.push(
      recoveryUrl ? fill(c.step.page, { url: recoveryUrl }) : fill(c.step.pageGeneric, { site: a.domain }),
    );
    const accKeys = d.keys.filter((k) => a.keyIds.includes(k.id));
    if (accKeys.length)
      steps.push(
        fill(c.step.key, {
          keys: accKeys.map((k) => `${oneLine(k.label)} (${where(k.location)})`).join(', '),
        }),
      );
    if (a.recovery.codesStored) steps.push(fill(c.step.codes, { location: where(a.codesLocation) }));
    const email = a.recovery.emailIdentityId ? d.identities.get(a.recovery.emailIdentityId) : undefined;
    const phone = a.recovery.phoneIdentityId ? d.identities.get(a.recovery.phoneIdentityId) : undefined;
    if (email) steps.push(fill(c.step.email, { value: oneLine(email) }));
    if (phone) steps.push(fill(c.step.phone, { value: oneLine(phone) }));
    steps.push(c.step.support);
    steps.forEach((s, i) => out.push(`  ${i + 1}. ${s}`));
  }
  out.push('', fill(c.footer, { owner }), '');
  return { subject: fill(c.subject, { owner }), text: out.join('\n') };
}
