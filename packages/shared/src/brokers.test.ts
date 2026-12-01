import { describe, expect, it } from 'vitest';
import { brokerLetter, BROKER_LAWS } from './brokers.ts';

describe('broker letters (ADR 0033)', () => {
  const person = {
    name: 'Mona Example',
    email: 'mona@example.test',
    extra: ' 1 Main St, Leeds \n\n+44 7700 900000 ',
  };
  const date = new Date(Date.UTC(2026, 11, 1));
  it('cites the right law and deadline and lists only the identifiers given', () => {
    const g = brokerLetter('gdpr', 'Acme Data', person, date);
    expect(g.subject).toContain('GDPR Articles 17 and 21');
    expect(g.body).toContain('within one month');
    expect(g.body).toContain('Date: 2026-12-01');
    expect(g.body).toContain('- Email: mona@example.test');
    expect(g.body).toContain('- 1 Main St, Leeds\n- +44 7700 900000');
    expect(brokerLetter('ccpa', 'Acme', person, date).body).toContain('45 calendar days');
    expect(brokerLetter('uk_gdpr', 'Acme', person, date).body).toContain('Information Commissioner');
    for (const law of BROKER_LAWS) {
      const l = brokerLetter(law, 'Acme', { name: 'A', email: 'a@b.test' }, date);
      expect(l.body.startsWith('To: Acme\n')).toBe(true);
      expect(l.body.trimEnd().endsWith('A')).toBe(true);
    }
  });
});
