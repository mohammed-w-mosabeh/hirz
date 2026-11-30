import { describe, expect, it } from 'vitest';
import { checkCidr, ipInCidrs, networkCreateSchema, TOP_PORTS } from './network.ts';

describe('network CIDR rules (ADR 0024)', () => {
  it('accepts bounded private ranges only', () => {
    expect(checkCidr('192.168.1.0/24')).toEqual({ family: 4, prefix: 24, cidr: '192.168.1.0/24' });
    expect(checkCidr('10.20.0.0/20')).toMatchObject({ prefix: 20 });
    expect(checkCidr('100.64.3.4/32')).toMatchObject({ prefix: 32 });
    expect(checkCidr('fd00:1:2:3::/120')).toMatchObject({ family: 6, cidr: 'fd00:1:2:3:0:0:0:0/120' });
    expect(checkCidr('8.8.8.0/24')).toBe('public');
    expect(checkCidr('0.0.0.0/0')).toBe('public');
    expect(checkCidr('172.32.0.0/24')).toBe('public');
    expect(checkCidr('2001:db8::/120')).toBe('public');
    expect(checkCidr('10.0.0.0/8')).toBe('too_large');
    expect(checkCidr('192.168.0.0/19')).toBe('too_large');
    expect(checkCidr('fd00::/64')).toBe('too_large');
    expect(checkCidr('192.168.1.5/24')).toBe('host_bits');
    for (const bad of [
      '192.168.1.0',
      '192.168.1.0/33',
      '999.1.1.1/32',
      'x/24',
      '192.168.1.0/24/1',
      'fd00:::1/128',
    ])
      expect(checkCidr(bad), bad).toBe('invalid');
  });
  it('matches IPs to CIDRs', () => {
    expect(ipInCidrs('192.168.1.77', ['192.168.1.0/24'])).toBe(true);
    expect(ipInCidrs('192.168.2.1', ['192.168.1.0/24'])).toBe(false);
    expect(ipInCidrs('fd00:1:2:3::5', ['fd00:1:2:3::/120'])).toBe(true);
    expect(ipInCidrs('fd00:1:2:4::5', ['fd00:1:2:3::/120'])).toBe(false);
    expect(ipInCidrs('not-an-ip', ['192.168.1.0/24'])).toBe(false);
  });
  it('validates and canonicalises network input; ~100 ports', () => {
    expect(
      networkCreateSchema.parse({ name: 'Home', cidrs: ['192.168.1.0/24', '192.168.1.0/24'] }).cidrs,
    ).toEqual(['192.168.1.0/24']);
    expect(networkCreateSchema.safeParse({ name: 'Home', cidrs: ['8.8.8.8/32'] }).success).toBe(false);
    expect(networkCreateSchema.safeParse({ name: 'Home', cidrs: [] }).success).toBe(false);
    expect(TOP_PORTS.length).toBe(100);
    expect(new Set(TOP_PORTS).size).toBe(100);
  });
});
