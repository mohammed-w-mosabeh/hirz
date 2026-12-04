# Hirz command line (`hirz`)

The CLI imports and syncs your password manager **on your own computer**. It runs the vendor's CLI
(`bw`, `keepassxc-cli`, `op`), analyses the vault locally with the same code as the web app, and sends
only derived facts: domain, strength bucket, a breached count, keyed reuse tags. Passwords, usernames and
the vault file never leave the computer, and nothing is written to disk. See ADR 0020 for the design.

## Install

The CLI needs Node.js ≥ 22.18 and a checkout of this repository (packaged releases come later):

```bash
git clone <this repo> hirz && cd hirz
pnpm install --prod --filter "@hirz/cli..."
alias hirz="node $PWD/apps/cli/src/main.ts"   # or: pnpm hirz -- <command>
```

## Enrol this computer

1. In Hirz, open **Passwords** and unlock your vault. The device then gets its own key and can sync
   without a passphrase. If you skip this, the CLI asks for your analysis passphrase each run.
2. Open **Settings → Command line**, name the device, and copy the enrolment code. It works once and
   expires in 10 minutes. It contains the device key, so treat it like a password.
3. Run:

```bash
hirz login --server https://hirz.example.com
# paste the code when asked, or: hirz login --server … --code-file ./code.txt
```

The CLI saves `~/.config/hirz/device.json` (mode `0600`; set `HIRZ_DEVICE_FILE` to put it elsewhere).
Only the token half of the code goes to the server; the device key stays in that file. A plain-HTTP
server is refused unless it's `localhost` or you add `--allow-http`, because the device token would
cross your network unencrypted.

To remove a device, use **Revoke** in Settings → Command line. That invalidates its token and its key.
`hirz logout` only deletes the local file.

## Import an export file

```bash
hirz import ~/Downloads/bitwarden_export.json          # format is detected
hirz import passwords.csv --source chromium --dry-run   # analyse only, send nothing
```

Any other CSV can be imported by naming its columns (case doesn't matter; `url` and `password` are
required, the rest optional):

```bash
hirz import other.csv --map "url=Web Address,password=Secret,username=Login,name=Site Name,totp=OTP,modified=Changed On"
```

Column names may contain spaces but not commas.

## Sync from a password manager

| Manager   | What `hirz sync` runs                                                                             | Non-interactive session                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Bitwarden | `bw status`, then `bw export --format json --raw`                                                 | `export BW_SESSION=$(bw unlock --raw --passwordfile ~/.config/hirz/bw-pass)` before `hirz sync bitwarden`                  |
| KeePassXC | `keepassxc-cli export -q -f csv [-k KEY] [--no-password] DB`                                      | Prefer a key-file-only database: `--key-file db.key --no-password`. Otherwise `--password-file` (piped to the CLI's stdin) |
| 1Password | `op item list --categories Login --format json` piped into `op item get - --reveal --format json` | `OP_SERVICE_ACCOUNT_TOKEN` for a service account, or an `op signin` session                                                |

```bash
hirz sync bitwarden
hirz sync keepassxc --database ~/vault.kdbx --key-file ~/vault.key --no-password
hirz sync 1password
```

Add `--no-pwned` to skip the breached-password check (it sends only 5-character SHA-1 prefixes, through
your Hirz server), `--dry-run` to analyse without sending, and `--json` for machine-readable output.
`hirz score` prints your current score.

Exit codes: `0` ok · `1` usage · `2` enrolment/auth (revoked device, wrong passphrase, stale key) · `3`
password manager CLI (locked vault, missing binary) · `4` server.

## Scan a domain

```bash
hirz scan domain example.org
hirz scan domain example.org --json
```

Adds the domain to your list if it isn't there yet, runs the same checks as the Domains page right now (DNS,
SPF/DKIM/DMARC, MTA-STS, CAA, DNSSEC, dangling CNAMEs, and RDAP/TLS/HTTPS when those providers are on) and
prints the result. The checks run on the Hirz server, not on this computer. An administrator has to turn on
**Domain checks** on the Privacy page first; otherwise the command says so and exits `4`. Findings and expiry
alerts follow as usual.

## Schedule it

### systemd (user timer)

`~/.config/systemd/user/hirz-sync.service`:

```ini
[Unit]
Description=Hirz vault sync

[Service]
Type=oneshot
# Bitwarden example: unlock non-interactively, then sync.
ExecStart=/bin/sh -c 'BW_SESSION=$(bw unlock --raw --passwordfile %h/.config/hirz/bw-pass) exec node %h/hirz/apps/cli/src/main.ts sync bitwarden'
```

`~/.config/systemd/user/hirz-sync.timer`:

```ini
[Unit]
Description=Daily Hirz vault sync

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
```

```bash
systemctl --user daemon-reload && systemctl --user enable --now hirz-sync.timer
journalctl --user -u hirz-sync   # results; nothing secret is printed
```

### cron

```cron
17 3 * * * node $HOME/hirz/apps/cli/src/main.ts sync keepassxc --database $HOME/vault.kdbx --key-file $HOME/vault.key --no-password >>$HOME/.local/state/hirz-sync.log 2>&1
```

## Security notes

- `device.json` holds the device token and the device key. Together they let someone import into your
  account and compute reuse tags for passwords they guess. Keep the file `0600` on a computer you trust,
  and revoke the device if the computer is lost.
- A password file for `bw` or KeePassXC is as sensitive as the vault password itself. A KeePassXC
  database that opens with a key file alone (kept next to it, `0600`) is the simpler option for
  unattended runs.
- Vendor error messages are shortened to one line, and anything token-like is redacted before printing.
