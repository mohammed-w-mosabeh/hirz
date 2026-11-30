import { analysisKeys, analyze } from '@hirz/analysis';
import type { VaultItem } from '@hirz/importers';
import type { ImportSummary } from '@hirz/shared';
import type { Api } from './api.ts';
import type { Unlocked } from './unlock.ts';

export interface PushResult {
  entries: number;
  skipped: number;
  pwnedChecked: boolean;
  householdTags: boolean;
  importId: string | null;
}

/**
 * The zero-knowledge boundary on the CLI side (PLAN §5.1): analyse locally, send derived facts only.
 * `analyze` clears each item's password and username as it goes.
 */
export async function analyseAndPush(
  api: Api,
  keys: Unlocked,
  parsed: { source: string; items: VaultItem[]; skipped: number },
  opts: { pwned: boolean; dryRun: boolean },
): Promise<PushResult> {
  const k = await analysisKeys(keys.cs, keys.hrk);
  try {
    const result = await analyze(parsed.items, {
      keys: k,
      fetchRange: opts.pwned ? (prefix) => api.text(`/pwned/range/${prefix}`) : undefined,
    });
    let importId: string | null = null;
    if (!opts.dryRun) {
      const summary = await api.json<ImportSummary>('POST', '/imports', {
        sourceType: parsed.source,
        via: 'cli',
        entries: result.entries,
        skipped: parsed.skipped,
      });
      importId = summary.id;
    }
    return {
      entries: result.entries.length,
      skipped: parsed.skipped,
      pwnedChecked: result.pwnedChecked,
      householdTags: !!k.household,
      importId,
    };
  } finally {
    k.reuse.fill(0);
    k.username.fill(0);
    k.household?.fill(0);
  }
}
