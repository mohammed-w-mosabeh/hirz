import { CliError, EXIT } from './errors.ts';

type Fetch = typeof fetch;

/** Minimal client for the CLI routes (ADR 0020). Never logs bodies or the token. */
export class Api {
  private readonly server: string;
  private readonly token: string | null;
  private readonly f: Fetch;
  constructor(server: string, token: string | null, f: Fetch) {
    this.server = server;
    this.token = token;
    this.f = f;
  }

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'hirz-cli' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await this.f(`${this.server}/api/v1${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new CliError('network', EXIT.server, `Can't reach ${this.server}.`);
    }
    if (res.ok) return res;
    let code = 'internal';
    try {
      code = ((await res.json()) as { code?: string }).code ?? code;
    } catch {
      /* not JSON */
    }
    if (res.status === 401 || code === 'invalid_credentials')
      throw new CliError(
        code,
        EXIT.auth,
        'The server refused this device. It may have been revoked: run `hirz login` again.',
      );
    throw new CliError(code, EXIT.server, `The server answered ${res.status} (${code}).`);
  }

  async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await (await this.call(method, path, body)).json()) as T;
  }
  async text(path: string): Promise<string> {
    return (await this.call('GET', path)).text();
  }
}
