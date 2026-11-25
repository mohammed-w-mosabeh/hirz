import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.ts';

describe('loadConfig', () => {
  it('requires HIRZ_PUBLIC_URL', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    try {
      loadConfig({});
    } catch (e) {
      expect((e as ConfigError).issues.join()).toMatch(/HIRZ_PUBLIC_URL/);
    }
  });

  it('derives origin, rpId, cookies and sqlite default', () => {
    const c = loadConfig({ HIRZ_PUBLIC_URL: 'https://hirz.example.com/', HIRZ_DATA_DIR: '/srv/hirz/' });
    expect(c.origin).toBe('https://hirz.example.com');
    expect(c.rpId).toBe('hirz.example.com');
    expect(c.secureCookies).toBe(true);
    expect(c.db).toEqual({ dialect: 'sqlite', path: '/srv/hirz/hirz.sqlite' });
    expect(c.port).toBe(8080);
    expect(c.trustProxy).toBe(false);
  });

  it('parses postgres URLs and booleans', () => {
    const c = loadConfig({
      HIRZ_PUBLIC_URL: 'http://localhost:8080',
      HIRZ_DB_URL: 'postgres://u:p@db/hirz',
      HIRZ_DEMO_MODE: 'true',
      HIRZ_TRUST_PROXY: '10.0.0.0/8',
    });
    expect(c.db).toEqual({ dialect: 'pg', url: 'postgres://u:p@db/hirz' });
    expect(c.secureCookies).toBe(false);
    expect(c.demoMode).toBe(true);
    expect(c.trustProxy).toBe('10.0.0.0/8');
  });

  it('rejects a path in the public URL and both key sources', () => {
    expect(() => loadConfig({ HIRZ_PUBLIC_URL: 'https://x.test/hirz' })).toThrow(/path/);
    expect(() =>
      loadConfig({ HIRZ_PUBLIC_URL: 'https://x.test', HIRZ_MASTER_KEY: 'a', HIRZ_MASTER_KEY_FILE: 'b' }),
    ).toThrow(/only one/);
  });

  it('never echoes secret values in errors', () => {
    try {
      loadConfig({ HIRZ_PUBLIC_URL: 'nope', HIRZ_MASTER_KEY: 'SUPERSECRETVALUE', HIRZ_MASTER_KEY_FILE: 'f' });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain('SUPERSECRETVALUE');
    }
  });
});
