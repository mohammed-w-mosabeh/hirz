import { afterEach, describe, expect, it } from 'vitest';
import {
  householdBoxKeyPair,
  householdReuseKey,
  newHrk,
  randomBytes,
  reuseTag,
  sealHrk,
  toBase64Url,
} from '@hirz/crypto';
import type {
  CliEnrolled,
  DerivedEntry,
  DomainList,
  FindingList,
  MemberSummary,
  NetworkList,
} from '@hirz/shared';
import type { DnsAnswer, DnsType } from '../src/egress/dns.ts';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { completeSetup, makeHarness, registerPasskey, type Client, type Harness } from './harness.ts';

/**
 * Phase 2 "done when" (PLAN §16), as one flow through the public API. Fake transport, DNS and TLS only:
 * - a household admin sees members' scores without their secrets;
 * - cross-member password reuse is detected;
 * - a new LAN device and a domain expiring in 30 days both alert;
 * - a CLI device's (scheduled) sync updates findings without the server ever receiving plaintext.
 */

const DAY = 86_400_000;
const WRAP = { kind: 'passphrase', credentialId: null, salt: 'A'.repeat(22), wrapped: 'B'.repeat(80) };
const SHARED_PW = 'marker shared household password';
const MEMBER_SITE = 'marker-member-only.example';

const entry = (over: Partial<DerivedEntry>): DerivedEntry => ({
  domain: 'example.com',
  usernameBidx: 'u'.repeat(16),
  strength: 4,
  crackBucket: 'centuries',
  lengthBucket: '16to19',
  pwnedCount: 0,
  reuseGroup: null,
  urlInsecure: false,
  hasTotp: false,
  hasPasskey: false,
  pwModifiedAt: null,
  ...over,
});

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('Phase 2 done-when', () => {
  it('household scores without secrets → cross-member reuse → LAN and domain alerts → CLI sync', async () => {
    const now = Date.now();
    const transport = async (req: TransportRequest): Promise<TransportResponse> => {
      const json = (b: unknown): TransportResponse => ({
        status: 200,
        headers: {},
        body: Buffer.from(JSON.stringify(b)),
      });
      const u = req.url.toString();
      if (u === 'https://data.iana.org/rdap/dns.json')
        return json({ services: [[['org'], ['https://rdap.registry.test/']]] });
      if (u === 'https://rdap.registry.test/domain/family.org')
        return json({
          events: [{ eventAction: 'expiration', eventDate: new Date(now + 25 * DAY).toISOString() }],
          status: ['client transfer prohibited'],
        });
      return json({});
    };
    const zone: Record<string, Partial<Record<DnsType, string[]>>> = {
      'family.org': { NS: ['ns1.host.test'], TXT: ['v=spf1 -all'], CAA: ['0 issue x'], DS: ['ds'] },
      '_dmarc.family.org': { TXT: ['v=DMARC1; p=reject'] },
    };
    const dns = async (name: string, type: DnsType): Promise<DnsAnswer> => {
      const v = zone[name]?.[type];
      if (!zone[name]) return { status: 'nxdomain' };
      return v?.length ? { status: 'ok', records: v } : { status: 'nodata' };
    };
    h = await makeHarness({}, { transport, dns });
    const H = h;
    const sql = H.ctx.h.sqlite!.client;
    const s = await completeSetup(H);
    const admin = { c: s.c, id: s.userId, kp: await householdBoxKeyPair(await randomBytes(32)) };
    for (const p of ['ntfy', 'domain_checks', 'rdap'])
      await H.ctx.providers.update(p as 'ntfy', { enabled: true }, 'test');
    await admin.c.post('/api/v1/notifications/channels', {
      name: 'Phone',
      config: { type: 'ntfy', topic: 'marker_p2' },
    });

    // ---- Household: admin + member, HRK on both ----
    expect((await admin.c.post('/api/v1/household', { name: 'Family' })).statusCode).toBe(200);
    const token = (await admin.c.post('/api/v1/household/invites', { role: 'member' })).json()
      .token as string;
    const mc: Client = H.client();
    const accepted = await mc.post(`/api/v1/invites/${token}/accept`, {
      displayName: 'sam',
      handle: 'sam',
      locale: 'en',
    });
    await registerPasskey(H, mc);
    const member = {
      c: mc,
      id: accepted.json().userId as string,
      kp: await householdBoxKeyPair(await randomBytes(32)),
    };
    const hrk = await newHrk();
    for (const p of [admin, member]) {
      const pk = toBase64Url(p.kp.publicKey);
      expect((await p.c.put('/api/v1/household/me/box-key', { publicKey: pk })).statusCode).toBe(200);
      const r = await admin.c.put(`/api/v1/household/members/${p.id}/hrk`, {
        sealed: await sealHrk(hrk, pk),
        forKey: pk,
      });
      expect(r.statusCode, r.body).toBe(200);
    }
    const tag = async (pw: string) => reuseTag(await householdReuseKey(hrk), pw);

    // ---- Cross-member reuse (derived facts only; the browser computes the tags) ----
    for (const [p, domain] of [
      [admin, 'bank.example'],
      [member, MEMBER_SITE],
    ] as const) {
      await p.c.post('/api/v1/me/client-secret/wraps', WRAP);
      const res = await p.c.post('/api/v1/imports', {
        sourceType: 'chromium',
        via: 'web',
        skipped: 0,
        entries: [
          entry({ domain, householdReuseTag: await tag(SHARED_PW), strength: 1, crackBucket: 'hours' }),
        ],
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    const reused = ((await member.c.get('/api/v1/findings')).json() as FindingList).findings.filter(
      (f) => f.kind === 'pw_household_reused' && f.status === 'open',
    );
    expect(reused.map((f) => f.subject.domain)).toEqual([MEMBER_SITE]);

    // ---- Admin sees the member's score and counts, not their secrets or sites ----
    const sum = await admin.c.get(`/api/v1/household/members/${member.id}/summary`);
    expect(sum.statusCode).toBe(200);
    const summary = sum.json() as MemberSummary;
    expect(summary.detailed).toBe(false);
    expect(summary.findings).toBeNull();
    expect(summary.score.total).not.toBeNull();
    expect(summary.counts.find((c) => c.kind === 'pw_household_reused')?.count).toBe(1);
    expect(sum.body).not.toContain(MEMBER_SITE);
    expect(sum.body).not.toContain(await tag(SHARED_PW));

    // ---- Home network: baseline, then a new device alerts ----
    const net = (
      (
        await admin.c.post('/api/v1/networks', { name: 'Home', cidrs: ['192.168.77.0/24'] })
      ).json() as NetworkList
    ).networks[0]!;
    await admin.c.post(`/api/v1/networks/${net.id}/consent`, { confirm: true });
    const code = (await admin.c.post(`/api/v1/networks/${net.id}/agents`, { name: 'Pi' })).json().enrollCode;
    const agent = (
      await H.app.inject({
        method: 'POST',
        url: '/api/agent/v1/enroll',
        payload: { code, version: '0.1.0', platform: 'linux/arm64' },
      })
    ).json() as { token: string };
    const report = (devices: object[]) =>
      H.app.inject({
        method: 'POST',
        url: '/api/agent/v1/report',
        headers: { authorization: `Bearer ${agent.token}` },
        payload: { networkId: net.id, startedAt: Date.now() - 500, finishedAt: Date.now(), devices },
      });
    const router = { ip: '192.168.77.1', mac: 'aa:bb:cc:00:00:01', openPorts: [80] };
    expect((await report([router])).json()).toMatchObject({ baseline: true });
    expect(
      (await report([router, { ip: '192.168.77.9', mac: 'aa:bb:cc:00:00:09', openPorts: [] }])).json(),
    ).toMatchObject({ added: 1 });

    // ---- Domain expiring in 30 days ----
    await admin.c.post('/api/v1/domains', { name: 'family.org' });
    const dom = ((await admin.c.get('/api/v1/domains')).json() as DomainList).domains[0]!;
    expect((await admin.c.post(`/api/v1/domains/${dom.id}/check`, {})).statusCode).toBe(200);

    const events = () =>
      (sql.prepare("SELECT payload FROM jobs WHERE kind='notify'").all() as { payload: string }[]).map(
        (r) => (JSON.parse(r.payload) as { event: string }).event,
      );
    expect(events()).toEqual(expect.arrayContaining(['new_device', 'domain_expiry']));
    // Alerts reach every household member who can see the network/domain, and name nothing.
    const payloads = JSON.stringify(sql.prepare("SELECT payload FROM jobs WHERE kind='notify'").all());
    expect(payloads).not.toMatch(/family\.org|aa:bb|192\.168\.77/);
    const adminFindings = ((await admin.c.get('/api/v1/findings')).json() as FindingList).findings.map(
      (f) => f.kind,
    );
    expect(adminFindings).toEqual(expect.arrayContaining(['net_device_unknown', 'dom_expiring']));

    // ---- CLI device sync: derived facts in, findings out, no plaintext ----
    const dev = (
      await member.c.post('/api/v1/cli/devices', { name: 'Laptop', wrapped: 'D'.repeat(80) })
    ).json() as {
      enrollToken: string;
    };
    const enrolled = (
      await H.client().post('/api/v1/cli/enroll', { enrollToken: dev.enrollToken })
    ).json() as CliEnrolled;
    const sync = await H.app.inject({
      method: 'POST',
      url: '/api/v1/imports',
      headers: { authorization: `Bearer ${enrolled.token}` },
      payload: {
        sourceType: 'bitwarden',
        via: 'cli',
        skipped: 0,
        entries: [entry({ domain: 'pwned.example', pwnedCount: 4242, usernameBidx: 'w'.repeat(16) })],
      },
    });
    expect(sync.statusCode, sync.body).toBe(200);
    expect(sync.json().via).toBe('cli');
    const after = ((await member.c.get('/api/v1/findings')).json() as FindingList).findings;
    expect(after.some((f) => f.kind === 'pw_breached' && f.subject.domain === 'pwned.example')).toBe(true);
    const everything = JSON.stringify(sql.prepare('SELECT * FROM vault_entries').all());
    expect(everything).not.toContain(SHARED_PW);
  });
});
