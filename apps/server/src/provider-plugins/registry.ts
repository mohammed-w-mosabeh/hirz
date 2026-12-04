import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PLUGIN_MAX_BYTES,
  PLUGIN_MAX_FILES,
  pluginManifestSchema,
  pluginProviderDef,
  pluginProviderId,
  providerDef,
  type PluginError,
  type PluginManifest,
  type PluginProviderId,
  type ProviderDef,
} from '@hirz/shared';

export interface LoadedPlugin {
  id: PluginProviderId;
  manifest: PluginManifest;
  def: ProviderDef;
  file: string;
}

/**
 * Provider plugins (ADR 0044): JSON manifests read once at startup from the plugin directory. A manifest
 * that fails validation is skipped and reported to admins; it never stops the server.
 */
export class PluginRegistry {
  private readonly byId = new Map<string, LoadedPlugin>();
  readonly errors: PluginError[] = [];

  /** Sorted by id, so the order doesn't depend on the file system. */
  list(): LoadedPlugin[] {
    return [...this.byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
  get(id: string): LoadedPlugin | undefined {
    return this.byId.get(id);
  }
  def(id: string): ProviderDef | undefined {
    return this.byId.get(id)?.def;
  }

  /** Adds one manifest (already parsed JSON). Returns the problem, or null. */
  add(raw: unknown, file: string): string | null {
    const r = pluginManifestSchema.safeParse(raw);
    if (!r.success) {
      const i = r.error.issues[0]!;
      return `${i.path.join('.') || '(root)'}: ${i.message}`;
    }
    const id = pluginProviderId(r.data);
    if (providerDef(id)) return 'id clashes with a built-in provider';
    if (this.byId.has(id)) return `duplicate id "${r.data.id}" (also in ${this.byId.get(id)!.file})`;
    this.byId.set(id, { id, manifest: r.data, def: pluginProviderDef(r.data), file });
    return null;
  }

  static async load(dir: string): Promise<PluginRegistry> {
    const reg = new PluginRegistry();
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort();
    } catch (e) {
      // No directory = no plugins.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return reg;
      throw e;
    }
    if (names.length > PLUGIN_MAX_FILES) {
      reg.errors.push({ file: '*', error: `more than ${PLUGIN_MAX_FILES} manifests; the rest are ignored` });
      names = names.slice(0, PLUGIN_MAX_FILES);
    }
    for (const file of names) {
      const fail = (error: string) => reg.errors.push({ file, error });
      const path = join(dir, file);
      const st = await lstat(path);
      if (!st.isFile()) {
        fail('not a regular file');
        continue;
      }
      if (st.size > PLUGIN_MAX_BYTES) {
        fail(`larger than ${PLUGIN_MAX_BYTES} bytes`);
        continue;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(path, 'utf8'));
      } catch {
        fail('not valid JSON');
        continue;
      }
      const err = reg.add(raw, file);
      if (err) fail(err);
    }
    return reg;
  }
}
