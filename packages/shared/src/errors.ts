/**
 * Stable error codes (also i18n keys under `errors.*`). Never rename a published code.
 * RFC 9457 problem+json: { type, title, status, detail?, instance?, code, errors? }
 */
export const ERROR_CODES = {
  validation: 400,
  bad_request: 400,
  unauthenticated: 401,
  invalid_credentials: 401,
  totp_required: 401,
  reauth_required: 401,
  forbidden: 403,
  csrf_invalid: 403,
  origin_invalid: 403,
  demo_read_only: 403,
  not_found: 404,
  setup_already_complete: 409,
  setup_required: 409,
  conflict: 409,
  household_last_admin: 409,
  already_in_household: 409,
  webauthn_failed: 400,
  challenge_expired: 400,
  provider_key_required: 400,
  provider_disabled: 409,
  upstream_failed: 502,
  rate_limited: 429,
  internal: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface Problem {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  detail?: string;
  instance?: string;
  errors?: { path: string; message: string }[];
}

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export function problemType(code: ErrorCode): string {
  return `https://github.com/mohammed-w-mosabeh/hirz/blob/main/docs/problems.md#${code.replace(/_/g, '-')}`;
}

export class HirzError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly errors?: Problem['errors'];
  constructor(code: ErrorCode, detail?: string, errors?: Problem['errors']) {
    super(detail ?? code);
    this.name = 'HirzError';
    this.code = code;
    this.status = ERROR_CODES[code];
    this.errors = errors;
  }
  toProblem(instance?: string): Problem {
    return {
      type: problemType(this.code),
      title: this.code,
      status: this.status,
      code: this.code,
      ...(this.message !== this.code ? { detail: this.message } : {}),
      ...(instance ? { instance } : {}),
      ...(this.errors ? { errors: this.errors } : {}),
    };
  }
}

export function isProblem(v: unknown): v is Problem {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as Problem).code === 'string' &&
    typeof (v as Problem).status === 'number'
  );
}
