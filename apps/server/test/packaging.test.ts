import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The image runs `apps/server/src` from source with production dependencies only (Dockerfile). A workspace
 * package the server imports must be a runtime dependency and copied into the runtime stage, or the
 * container fails at start while every test still passes (it happened with @hirz/importers).
 */

const ROOT = join(import.meta.dirname, '../../..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });

describe('packaging', () => {
  it('every workspace package the server imports is a runtime dependency and in the image', () => {
    const imported = new Set<string>();
    for (const f of files(join(ROOT, 'apps/server/src')))
      for (const m of readFileSync(f, 'utf8').matchAll(/from '(@hirz\/[a-z-]+)'/g)) imported.add(m[1]!);
    const pkg = JSON.parse(readFileSync(join(ROOT, 'apps/server/package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const docker = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
    const runtime = docker.slice(docker.lastIndexOf('\nFROM '));
    for (const name of imported) {
      expect(pkg.dependencies, name).toHaveProperty([name]);
      const dir = name.replace('@hirz/', '');
      expect(runtime, `${name} source copied into the runtime stage`).toContain(`COPY packages/${dir}/src`);
    }
    expect(imported.size).toBeGreaterThanOrEqual(6);
  });
});
