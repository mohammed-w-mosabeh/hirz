import { describe, expect, it } from 'vitest';
import { historyCandidates } from './index.ts';

describe('history candidates (ADR 0029)', () => {
  it('groups by registrable domain, skips known and invalid hosts, ranks likely accounts first', () => {
    const c = historyCandidates(
      [
        { host: 'www.news.example.com', visits: 50, accountVisits: 0 },
        { host: 'accounts.shop.co.uk', visits: 1, accountVisits: 1 },
        { host: 'www.shop.co.uk', visits: 4, accountVisits: 0 },
        { host: 'mail.known.com', visits: 9, accountVisits: 9 },
        { host: '192.168.1.1', visits: 3, accountVisits: 3 },
        { host: 'printer.local', visits: 3, accountVisits: 3 },
      ],
      new Set(['known.com']),
    );
    expect(c).toEqual([
      { domain: 'shop.co.uk', visits: 5, accountVisits: 1, likely: true },
      { domain: 'example.com', visits: 50, accountVisits: 0, likely: false },
    ]);
  });
});
