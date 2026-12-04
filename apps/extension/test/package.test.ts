import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');
const messages = (lang: string) =>
  JSON.parse(read(`public/_locales/${lang}/messages.json`)) as Record<string, { message: string }>;

describe('extension package (ADR 0047)', () => {
  const manifest = JSON.parse(read('public/manifest.json'));

  it('asks for the least it needs: no host access until a server is connected, no content scripts', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions.sort()).toEqual(['alarms', 'storage', 'tabs']);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.content_security_policy.extension_pages).toContain("script-src 'self'");
  });

  it('has every message in English and Arabic, and every message used in code exists', () => {
    const en = messages('en');
    const ar = messages('ar');
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      expect(ar[k]!.message, k).toBeTruthy();
      expect((ar[k]!.message.match(/\$\d/g) ?? []).sort(), k).toEqual(
        (v.message.match(/\$\d/g) ?? []).sort(),
      );
    }
    const used = new Set<string>();
    const sources = [
      ...readdirSync(new URL('src/', root)).map((f) => read(`src/${f}`)),
      read('options.html'),
      read('popup.html'),
    ].join('\n');
    for (const m of sources.matchAll(/msg\('([A-Za-z_]+)'|data-msg="([A-Za-z_]+)"|'(method[A-Za-z]+)'/g))
      used.add(m[1] ?? m[2] ?? m[3]!);
    for (const advice of ['add_2fa', 'no_2fa_known', 'add_passkey', 'ok', 'not_tracked'])
      used.add(`advice_${advice}`);
    for (const k of used) expect(en[k], k).toBeDefined();
    for (const k of ['extName', 'extDescription']) expect(en[k]).toBeDefined();
  });
});
