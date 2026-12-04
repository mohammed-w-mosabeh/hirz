#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { importFile, login, logout, scan, score, sync, type Flags } from './commands.ts';
import type { Deps } from './deps.ts';
import { CliError, EXIT } from './errors.ts';

export const USAGE = `hirz — Hirz command line (your vault is analysed on this computer; only derived facts are sent)

  hirz login --server <url> [--code-file <file>] [--allow-http]
  hirz import <file> [--source <type>] [--no-pwned] [--dry-run] [--passphrase-file <file>]
           any CSV: --map url=<column>,password=<column>[,username=…,name=…,totp=…,modified=…]
  hirz sync bitwarden|keepassxc|1password [--dry-run] [--no-pwned] [--passphrase-file <file>]
           keepassxc: --database <file.kdbx> [--key-file <file>] [--no-password] [--password-file <file>]
  hirz score [--json]
  hirz scan domain <name> [--json]
  hirz logout

Exit codes: 0 ok · 1 usage · 2 enrolment/auth · 3 password manager CLI · 4 server.
Docs: docs/cli.md`;

const OPTIONS = {
  server: { type: 'string' },
  name: { type: 'string' },
  'code-file': { type: 'string' },
  'allow-http': { type: 'boolean' },
  source: { type: 'string' },
  'no-pwned': { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  'passphrase-file': { type: 'string' },
  database: { type: 'string' },
  'key-file': { type: 'string' },
  'no-password': { type: 'boolean' },
  'password-file': { type: 'string' },
  json: { type: 'boolean' },
  map: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

export async function main(argv: string[], deps: Deps): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    deps.err(e instanceof Error ? e.message : String(e));
    deps.err(USAGE);
    return EXIT.usage;
  }
  const [cmd, arg, arg2] = parsed.positionals;
  const f = parsed.values as Flags & { help?: boolean };
  if (!cmd || f.help || cmd === 'help') {
    deps.out(USAGE);
    return cmd || f.help ? EXIT.ok : EXIT.usage;
  }
  try {
    if (cmd === 'login') await login(deps, f);
    else if (cmd === 'logout') await logout(deps);
    else if (cmd === 'import') await importFile(deps, arg, f);
    else if (cmd === 'sync') await sync(deps, arg, f);
    else if (cmd === 'score') await score(deps, f);
    else if (cmd === 'scan') await scan(deps, arg, arg2, f);
    else {
      deps.err(`Unknown command: ${cmd}`);
      deps.err(USAGE);
      return EXIT.usage;
    }
    return EXIT.ok;
  } catch (e) {
    if (e instanceof CliError) {
      deps.err(f.json ? JSON.stringify({ error: e.code, message: e.message }) : `Error: ${e.message}`);
      return e.exit;
    }
    deps.err('Error: unexpected failure.');
    return EXIT.server;
  }
}

/** Hidden prompt: echo muted while typing. */
function prompt(question: string, hidden: boolean): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as unknown as { _writeToOutput: (s: string) => void };
    const original = out._writeToOutput.bind(rl);
    out._writeToOutput = (s: string) => (hidden && !s.startsWith(question) ? undefined : original(s));
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

if (import.meta.main) {
  const code = await main(process.argv.slice(2), {
    env: process.env,
    fetch: globalThis.fetch,
    out: (l) => process.stdout.write(`${l}\n`),
    err: (l) => process.stderr.write(`${l}\n`),
    prompt,
    isTTY: !!process.stdin.isTTY,
  });
  process.exitCode = code;
}
