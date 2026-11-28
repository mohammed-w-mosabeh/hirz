import { API_PREFIX, CSRF_HEADER, isProblem, type ErrorCode, type Problem } from '@hirz/shared';

/** Client-side error carrying the server's stable problem code (or a client-only code). */
export class ApiError extends Error {
  readonly code: ErrorCode | 'network' | 'passkey_cancelled' | 'passkey_unsupported';
  readonly status: number;
  readonly problem?: Problem;
  constructor(code: ApiError['code'], status: number, problem?: Problem) {
    super(code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.problem = problem;
  }
}

let csrfToken: string | undefined;
export const setCsrfToken = (t: string | undefined) => {
  csrfToken = t;
};
export const getCsrfToken = () => csrfToken;

type Fetch = typeof fetch;
let fetchImpl: Fetch = (...args) => fetch(...args);
/** Test seam. */
export const setFetch = (f: Fetch) => {
  fetchImpl = f;
};

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined || method !== 'GET') headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers[CSRF_HEADER] = csrfToken;
  let res: Response;
  try {
    res = await fetchImpl(`${API_PREFIX}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError('network', 0);
  }
  const data: unknown = res.headers.get('content-type')?.includes('json') ? await res.json() : undefined;
  if (!res.ok) {
    if (isProblem(data)) throw new ApiError(data.code, res.status, data);
    throw new ApiError(res.status >= 500 ? 'internal' : 'bad_request', res.status);
  }
  if (data && typeof data === 'object' && 'csrfToken' in data && typeof data.csrfToken === 'string') {
    csrfToken = data.csrfToken;
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};
