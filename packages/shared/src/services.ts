import { z } from 'zod';

/** Self-hosted services check through a read-only Docker socket proxy (PLAN §2.6, ADR 0031). */

export const SERVICE_ISSUES = [
  'admin_exposed',
  'db_exposed',
  'docker_socket',
  'privileged',
  'host_network',
  'image_old',
] as const;
export type ServiceIssue = (typeof SERVICE_ISSUES)[number];

/** The finding each issue raises. */
export const SERVICE_ISSUE_KIND = {
  admin_exposed: 'svc_admin_exposed',
  db_exposed: 'svc_db_exposed',
  docker_socket: 'svc_docker_socket',
  privileged: 'svc_privileged',
  host_network: 'svc_host_network',
  image_old: 'svc_image_old',
} as const satisfies Record<ServiceIssue, string>;

/** An image built longer ago than this is probably missing security fixes (ADR 0031). */
export const IMAGE_OLD_DAYS = 180;

export const servicePortSchema = z.object({
  /** Host address it's published on; "0.0.0.0" / "::" = every interface. */
  ip: z.string(),
  hostPort: z.number(),
  containerPort: z.number(),
  proto: z.enum(['tcp', 'udp', 'sctp']),
});
export type ServicePort = z.infer<typeof servicePortSchema>;

export const serviceContainerSchema = z.object({
  /** Container name without the leading slash: stable across re-creation, used as the finding subject. */
  name: z.string(),
  image: z.string(),
  imageCreatedAt: z.number().nullable(),
  state: z.string(),
  ports: z.array(servicePortSchema),
  privileged: z.boolean(),
  dockerSocket: z.boolean(),
  hostNetwork: z.boolean(),
  /** Recognised product (e.g. "portainer", "postgres"); null when unknown. */
  product: z.string().nullable(),
  issues: z.array(z.enum(SERVICE_ISSUES)),
});
export type ServiceContainer = z.infer<typeof serviceContainerSchema>;

export const servicesStatusSchema = z.object({
  /** HIRZ_DOCKER_PROXY_URL is set. */
  configured: z.boolean(),
  /** The docker_proxy provider is on (Privacy page). */
  enabled: z.boolean(),
  checkedAt: z.number().nullable(),
  /** Last failure ("unreachable", "forbidden", "bad_response"); null after a good check. */
  error: z.string().nullable(),
  dockerVersion: z.string().nullable(),
  containers: z.array(serviceContainerSchema),
});
export type ServicesStatus = z.infer<typeof servicesStatusSchema>;
