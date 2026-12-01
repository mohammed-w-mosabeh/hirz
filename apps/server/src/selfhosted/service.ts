import { EgressError, type Egress } from '../egress/egress.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import type { MetaRepo } from '../repos/meta.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import { servicesStatusSchema, type ServiceContainer, type ServicesStatus } from '@hirz/shared';
import { analyzeContainer, imageTimes, type DockerInspect, type DockerListItem } from './analyze.ts';

export const JOB_SERVICES_SCAN = 'services.scan';
const META_SNAPSHOT = 'services.snapshot';
const DAY = 86_400_000;
/** Inspect at most this many running containers per scan. */
const MAX_CONTAINERS = 300;

interface Snapshot {
  checkedAt: number | null;
  error: string | null;
  dockerVersion: string | null;
  containers: ServiceContainer[];
}

const EMPTY: Snapshot = { checkedAt: null, error: null, dockerVersion: null, containers: [] };

/** Self-hosted services check through the read-only Docker socket proxy (PLAN §2.6, ADR 0031). */
export class ServicesService {
  private readonly d: { egress: Egress; meta: MetaRepo; providers: ProvidersRepo };
  constructor(deps: { egress: Egress; meta: MetaRepo; providers: ProvidersRepo }) {
    this.d = deps;
  }

  async enabled(): Promise<boolean> {
    return this.d.egress.dockerConfigured && ((await this.d.providers.get('docker_proxy'))?.enabled ?? false);
  }

  private async snapshot(): Promise<Snapshot> {
    const raw = await this.d.meta.get(META_SNAPSHOT);
    if (!raw) return EMPTY;
    try {
      const p = servicesStatusSchema.omit({ configured: true, enabled: true }).safeParse(JSON.parse(raw));
      return p.success ? p.data : EMPTY;
    } catch {
      return EMPTY;
    }
  }

  async status(): Promise<ServicesStatus> {
    return {
      configured: this.d.egress.dockerConfigured,
      enabled: await this.enabled(),
      ...(await this.snapshot()),
    };
  }

  /** Read containers and images; keep the last good list when a scan fails. */
  async scan(now = Date.now()): Promise<ServicesStatus> {
    const prev = await this.snapshot();
    let next: Snapshot;
    try {
      next = { checkedAt: now, error: null, ...(await this.read(now)) };
    } catch (e) {
      const error =
        e instanceof ScanError
          ? e.code
          : e instanceof EgressError && e.code === 'provider_disabled'
            ? 'disabled'
            : 'unreachable';
      next = { ...prev, checkedAt: now, error };
    }
    await this.d.meta.set(META_SNAPSHOT, JSON.stringify(next));
    return this.status();
  }

  private async read(now: number): Promise<Omit<Snapshot, 'checkedAt' | 'error'>> {
    const get = async <T>(path: string): Promise<T> => {
      const r = await this.d.egress.docker<T>(path);
      if (r.status === 403) throw new ScanError('forbidden');
      if (r.status !== 200 || r.data === undefined) throw new ScanError('bad_response');
      return r.data;
    };
    const version = await get<{ Version?: unknown }>('/version');
    const list = await get<DockerListItem[]>('/containers/json');
    if (!Array.isArray(list)) throw new ScanError('bad_response');
    // Images are optional: a proxy that refuses IMAGES still gives the container checks.
    let times = new Map<string, number>();
    try {
      times = imageTimes(await get<unknown>('/images/json'));
    } catch (e) {
      if (!(e instanceof ScanError)) throw e;
    }
    const containers: ServiceContainer[] = [];
    for (const item of list.slice(0, MAX_CONTAINERS)) {
      const id = typeof item.Id === 'string' && /^[A-Za-z0-9]{1,128}$/.test(item.Id) ? item.Id : null;
      let inspect: DockerInspect | undefined;
      if (id) {
        const r = await this.d.egress.docker<DockerInspect>(`/containers/${id}/json`);
        inspect = r.status === 200 ? r.data : undefined;
      }
      const c = analyzeContainer(item, inspect, times, now);
      if (c) containers.push(c);
    }
    containers.sort((a, b) => b.issues.length - a.issues.length || a.name.localeCompare(b.name));
    return {
      dockerVersion: typeof version.Version === 'string' ? version.Version.slice(0, 40) : null,
      containers,
    };
  }

  /** Containers with issues, for the instance admins' findings. */
  async facts(): Promise<ServiceContainer[]> {
    if (!(await this.enabled())) return [];
    return (await this.snapshot()).containers.filter((c) => c.issues.length > 0);
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_SERVICES_SCAN]: async () => {
      if (await this.enabled()) await this.scan();
    },
  };

  /** Daily while configured and enabled. */
  readonly schedules: Schedule[] = [
    async (now) =>
      (await this.enabled())
        ? [
            {
              kind: JOB_SERVICES_SCAN,
              payload: {},
              dedupeKey: `${JOB_SERVICES_SCAN}:d${Math.floor(now / DAY)}`,
            },
          ]
        : [],
  ];
}

class ScanError extends Error {
  readonly code: 'forbidden' | 'bad_response';
  constructor(code: 'forbidden' | 'bad_response') {
    super(code);
    this.code = code;
  }
}
