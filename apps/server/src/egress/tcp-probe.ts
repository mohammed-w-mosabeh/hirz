import { Socket } from 'node:net';

export type TcpProbe = (ip: string, ports: readonly number[]) => Promise<number[]>;

/** TCP connect probe; only called through Egress.tcpProbe (ADR 0009, amendment 2.6e). No raw sockets. */
export async function tcpProbe(
  ip: string,
  ports: readonly number[],
  timeoutMs = 3000,
  concurrency = 16,
): Promise<number[]> {
  const open: number[] = [];
  const queue = [...ports];
  const one = (port: number) =>
    new Promise<void>((resolve) => {
      const s = new Socket();
      const done = (ok: boolean) => {
        if (ok) open.push(port);
        s.destroy();
        resolve();
      };
      s.setTimeout(timeoutMs, () => done(false));
      s.once('connect', () => done(true));
      s.once('error', () => done(false));
      s.connect({ host: ip, port, family: 4 });
    });
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (let p = queue.shift(); p !== undefined; p = queue.shift()) await one(p);
    }),
  );
  return open.sort((a, b) => a - b);
}
