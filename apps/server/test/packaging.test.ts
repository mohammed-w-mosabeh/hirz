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

  it("no workflow build emits BuildKit provenance, which embeds the pusher's email (ADR 0058)", () => {
    const dir = join(ROOT, '.github/workflows');
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.yml'))) {
      const text = readFileSync(join(dir, name), 'utf8');
      // Each build-push-action step's `with:` block runs until the next step (`- `) or the file's end.
      const steps = text
        .split(/\n\s*- (?=name:|uses:|run:)/)
        .filter((s) => s.includes('docker/build-push-action@'));
      for (const step of steps)
        expect(step, `${name}: build-push-action without provenance: false`).toMatch(/\bprovenance: false\b/);
      if (steps.length > 0) {
        expect(text, `${name}: DOCKER_BUILD_RECORD_UPLOAD`).toMatch(/DOCKER_BUILD_RECORD_UPLOAD: 'false'/);
        expect(text, `${name}: BUILDX_METADATA_PROVENANCE`).toMatch(/BUILDX_METADATA_PROVENANCE: disabled/);
      }
    }
  });
});
