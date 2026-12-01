import { afterEach, describe, expect, it } from 'vitest';
import type { BrokerList, BrokerRequestList, FindingList } from '@hirz/shared';
import { exportUser } from '../src/data/export.ts';
import { purgeUserData } from '../src/data/purge.ts';
import { cleanUrl, loadCurated, parseCaRegistry, RegistryParseError } from '../src/brokers/registry.ts';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { addUser, completeSetup, makeHarness, type Harness } from './harness.ts';

/** Data brokers (ADR 0033). Synthetic registry rows with the real CalPrivacy header. */

const HEADER = [
  'Broker ID',
  'Data broker name:',
  'Doing Business As (DBA), if applicable:',
  'Data broker primary website:',
  'Data broker primary contact email address:',
  'Data broker primary phone number: [optional]',
  'Data broker primary street address:',
  'Data broker city:',
  'Data broker state:',
  'Data broker zip code:',
  'Data broker country:',
  "Data broker's primary website that contains details on how consumers can exercise their CA Consumer Privacy rights:",
  'Data broker collects personal information of minors:',
];
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const row = (...c: string[]) => c.map(q).join(',');
const CSV =
  '﻿' +
  [
    row(...HEADER),
    row(
      '1000',
      'Alpha Data Inc.',
      '',
      'https://www.alpha.example',
      'privacy@alpha.example',
      '555',
      '1 St',
      'LA',
      'CA',
      '90001',
      'UNITED STATES',
      'https://alpha.example/privacy',
      'No',
    ),
    row(
      '1001',
      'Beta "People" LLC',
      'BetaSearch',
      'www.beta.example',
      'not an email',
      '',
      '',
      '',
      '',
      '',
      'UNITED STATES',
      'javascript:alert(1)',
      'Yes',
    ),
    row('1001', 'Duplicate', '', '', '', '', '', '', '', '', '', '', ''),
    row('x12', 'Bad id', '', '', '', '', '', '', '', '', '', '', ''),
    row('1002', '', '', '', '', '', '', '', '', '', '', '', ''),
  ].join('\r\n');

describe('registry parser', () => {
  it('reads the CalPrivacy columns, cleans URLs and emails, skips bad rows', () => {
    expect(parseCaRegistry(CSV)).toEqual([
      {
        key: 'ca:1000',
        name: 'Alpha Data Inc.',
        dba: null,
        website: 'https://www.alpha.example/',
        email: 'privacy@alpha.example',
        rightsUrl: 'https://alpha.example/privacy',
        country: 'UNITED STATES',
      },
      {
        key: 'ca:1001',
        name: 'Beta "People" LLC',
        dba: 'BetaSearch',
        website: 'https://www.beta.example/',
        email: null,
        rightsUrl: null,
        country: 'UNITED STATES',
      },
    ]);
    expect(() => parseCaRegistry('a,b\n1,2')).toThrow(RegistryParseError);
    expect(cleanUrl('http://user:pw@x.example')).toBeNull();
    expect(cleanUrl('ftp://x.example')).toBeNull();
  });
  it('the bundled curated list is valid and has no contact details', () => {
    const c = loadCurated();
    expect(c.length).toBeGreaterThanOrEqual(10);
    expect(
      c.every((b) => b.key.startsWith('cur:') && b.email === null && b.website?.startsWith('https://')),
    ).toBe(true);
  });
});

describe('brokers API', () => {
  let h: Harness;
  afterEach(async () => h.close());

  it('registry off by default, sync, search, requests with follow-ups, overdue finding, export, purge', async () => {
    const calls: string[] = [];
    h = await makeHarness(
      {},
      {
        transport: async (req: TransportRequest): Promise<TransportResponse> => {
          calls.push(req.url.toString());
          return { status: 200, headers: {}, body: Buffer.from(CSV) };
        },
      },
    );
    const { c, userId } = await completeSetup(h);
    const search = async (qs: string) => (await c.get(`/api/v1/brokers?${qs}`)).json() as BrokerList;

    // Curated UK/EU entries work without any provider.
    const uk = await search('region=uk');
    expect(uk.registry).toMatchObject({ enabled: false, count: 0 });
    expect(uk.brokers.every((b) => b.region === 'uk' && b.source === 'curated')).toBe(true);
    expect((await c.post('/api/v1/admin/brokers/sync')).json().code).toBe('provider_disabled');
    expect(calls).toEqual([]);

    await h.ctx.providers.update('ca_broker_registry', { enabled: true }, 'test');
    expect((await c.post('/api/v1/admin/brokers/sync')).json()).toEqual({ count: 2 });
    expect(calls).toEqual(['https://cppa.ca.gov/data_broker_registry/registry.csv']);
    const us = await search('region=us&q=beta');
    expect(us.brokers.map((b) => b.key)).toEqual(['ca:1001']);
    expect(us.registry).toMatchObject({ enabled: true, count: 2 });
    expect((await search('q=%25')).brokers).toBeDefined(); // wildcards are stripped, not interpreted

    // Requests.
    const reqs = async (cl = c) =>
      ((await cl.get('/api/v1/broker-requests')).json() as BrokerRequestList).requests;
    expect((await c.post('/api/v1/broker-requests', { brokerKey: 'ca:1000', law: 'ccpa' })).statusCode).toBe(
      200,
    );
    expect(
      (
        await c.post('/api/v1/broker-requests', {
          custom: { name: 'Local Lists Ltd', website: 'lists.example' },
          law: 'uk_gdpr',
        })
      ).statusCode,
    ).toBe(200);
    expect((await c.post('/api/v1/broker-requests', { brokerKey: 'ca:9999', law: 'ccpa' })).statusCode).toBe(
      404,
    );
    expect((await c.post('/api/v1/broker-requests', { law: 'gdpr' })).statusCode).toBe(400);
    expect(
      (
        await c.post('/api/v1/broker-requests', {
          brokerKey: 'ca:1000',
          law: 'ccpa',
          email: 'me@example.test',
        })
      ).statusCode,
    ).toBe(400); // personal details are never accepted
    const list = await reqs();
    const alpha = list.find((r) => r.brokerName === 'Alpha Data Inc.')!;
    expect(alpha).toMatchObject({ law: 'ccpa', status: 'sent', overdue: false });
    expect(alpha.followUpAt - alpha.sentAt).toBe(45 * 86_400_000);
    const local = list.find((r) => r.brokerName === 'Local Lists Ltd')!;
    expect(local.followUpAt - local.sentAt).toBe(30 * 86_400_000);

    // Past the deadline → a finding; a reply closes it.
    const overdue = async () =>
      ((await c.get('/api/v1/findings')).json() as FindingList).findings
        .filter((f) => f.status === 'open' && f.kind === 'broker_reply_overdue')
        .map((f) => f.subject.label);
    expect(await overdue()).toEqual([]);
    const t = h.ctx.h.t.brokerRequests;
    await h.ctx.h.db.update(t).set({ followUpAt: Date.now() - 1000 });
    expect((await overdue()).sort()).toEqual(['Alpha Data Inc.', 'Local Lists Ltd']);
    await c.req('PATCH', `/api/v1/broker-requests/${alpha.id}`, { status: 'confirmed' });
    await c.req('PATCH', `/api/v1/broker-requests/${local.id}`, { resent: true });
    expect(await overdue()).toEqual([]);
    expect((await reqs()).find((r) => r.id === local.id)).toMatchObject({ status: 'sent', overdue: false });

    // Isolation.
    const other = await addUser(h);
    expect(await reqs(other.c)).toEqual([]);
    expect(
      (await other.c.req('PATCH', `/api/v1/broker-requests/${alpha.id}`, { status: 'refused' })).statusCode,
    ).toBe(404);
    expect((await other.c.req('DELETE', `/api/v1/broker-requests/${alpha.id}`)).statusCode).toBe(404);
    expect((await other.c.post('/api/v1/admin/brokers/sync')).statusCode).toBe(403);

    const user = (await h.ctx.users.byId(userId))!;
    expect((await exportUser(h.ctx, user)).brokerRequests).toHaveLength(2);
    expect((await c.req('DELETE', `/api/v1/broker-requests/${local.id}`)).statusCode).toBe(204);
    await purgeUserData(h.ctx.h, userId);
    expect(await reqs()).toEqual([]);
    // The registry is shared reference data and stays.
    expect((await search('region=us')).registry.count).toBe(2);
  });
});
