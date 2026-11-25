# 0003 — Master key bootstrap

- **Status:** accepted
- **Date:** 2026-11-25

## Decision

Resolution order: `HIRZ_MASTER_KEY` (base64, 32 bytes) → `HIRZ_MASTER_KEY_FILE` (also covers Docker
secrets at `/run/secrets/...`) → `$HIRZ_DATA_DIR/master.key`. If none exists on first boot, 32 random
bytes are generated and written to `$HIRZ_DATA_DIR/master.key` with mode 0600.

Sub-keys are derived with HKDF-SHA256 from the master key: `kek` ("hirz-kek-v1") wraps per-user DEKs;
`bidx` ("hirz-bidx-v1") keys blind indexes. A key-check value (encryption of a constant under the KEK) is
stored in `app_meta` so a wrong master key fails loudly at boot instead of corrupting data.

The setup wizard shows the master key once (only while setup is incomplete and only when the key was
auto-generated) and requires the admin to type the last 6 characters to confirm the backup. The
confirmation is audit-logged and surfaced in `GET /setup/status`.

## Consequences

Losing the master key = losing encrypted data; README and setup say so. Rotation commands come later;
HKDF labels are versioned to allow it.
