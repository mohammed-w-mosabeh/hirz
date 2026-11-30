/** Exit codes (ADR 0020): 0 ok, 1 usage, 2 auth/enrolment, 3 vendor CLI, 4 server. */
export const EXIT = { ok: 0, usage: 1, auth: 2, vendor: 3, server: 4 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class CliError extends Error {
  readonly code: string;
  readonly exit: ExitCode;
  constructor(code: string, exit: ExitCode, message: string) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exit = exit;
  }
}

/** Long token-like runs (base64url/hex ≥ 20 chars) are redacted from anything we echo. */
export const redact = (s: string): string => s.replace(/[A-Za-z0-9_\-+/=]{20,}/g, '[redacted]');

/** First line of a vendor CLI's stderr, redacted and capped. */
export const firstLine = (s: string): string =>
  redact(s.split(/\r?\n/).find((l) => l.trim()) ?? '').slice(0, 200);
