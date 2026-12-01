import { z } from 'zod';

/** Data brokers: registries, curated list, deletion letters and follow-ups (PLAN §2.9, ADR 0033). */

export const BROKER_REGIONS = ['us', 'uk', 'eu'] as const;
export type BrokerRegion = (typeof BROKER_REGIONS)[number];
export const BROKER_LAWS = ['gdpr', 'uk_gdpr', 'ccpa', 'other'] as const;
export type BrokerLaw = (typeof BROKER_LAWS)[number];
export const BROKER_REQUEST_STATUSES = ['sent', 'confirmed', 'refused', 'cancelled'] as const;
export type BrokerRequestStatus = (typeof BROKER_REQUEST_STATUSES)[number];

/** The law a request to a broker in this region usually relies on. */
export const DEFAULT_LAW: Record<BrokerRegion, BrokerLaw> = { us: 'ccpa', uk: 'uk_gdpr', eu: 'gdpr' };
/** Days a broker has to answer before Hirz suggests a reminder (GDPR Art. 12(3); CCPA §1798.130). */
export const REPLY_DAYS: Record<BrokerLaw, number> = { gdpr: 30, uk_gdpr: 30, ccpa: 45, other: 30 };
/** California's one-stop deletion for every registered broker (residents only). */
export const CA_DROP_URL = 'https://privacy.ca.gov/drop/';

export const brokerSchema = z.object({
  /** "ca:<Broker ID>" (California registry), "cur:<slug>" (curated list). */
  key: z.string(),
  source: z.enum(['ca_registry', 'curated']),
  region: z.enum(BROKER_REGIONS),
  name: z.string(),
  dba: z.string().nullable(),
  website: z.string().nullable(),
  email: z.string().nullable(),
  /** The broker's page on exercising privacy rights / opting out. */
  rightsUrl: z.string().nullable(),
  country: z.string().nullable(),
});
export type Broker = z.infer<typeof brokerSchema>;

export const brokerListSchema = z.object({
  brokers: z.array(brokerSchema),
  total: z.number(),
  registry: z.object({ enabled: z.boolean(), syncedAt: z.number().nullable(), count: z.number() }),
});
export type BrokerList = z.infer<typeof brokerListSchema>;
export const brokerQuerySchema = z.object({
  region: z.enum(BROKER_REGIONS).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const companyName = z.string().trim().min(1).max(200);

export const brokerRequestCreateSchema = z
  .object({
    /** A listed broker, or `custom` for a company the user names. */
    brokerKey: z.string().max(80).optional(),
    custom: z
      .object({ name: companyName, website: z.string().trim().max(200).optional() })
      .strict()
      .optional(),
    law: z.enum(BROKER_LAWS),
  })
  .strict()
  .refine((b) => !!b.brokerKey !== !!b.custom, 'brokerKey or custom, not both');
export type BrokerRequestCreate = z.infer<typeof brokerRequestCreateSchema>;

export const brokerRequestUpdateSchema = z
  .object({
    status: z.enum(BROKER_REQUEST_STATUSES).optional(),
    /** Sent again: restarts the reply clock. */
    resent: z.literal(true).optional(),
  })
  .strict();

export const brokerRequestSchema = z.object({
  id: z.string(),
  brokerKey: z.string().nullable(),
  brokerName: z.string(),
  website: z.string().nullable(),
  law: z.enum(BROKER_LAWS),
  status: z.enum(BROKER_REQUEST_STATUSES),
  sentAt: z.number(),
  followUpAt: z.number(),
  overdue: z.boolean(),
  updatedAt: z.number(),
});
export type BrokerRequest = z.infer<typeof brokerRequestSchema>;
export const brokerRequestListSchema = z.object({ requests: z.array(brokerRequestSchema) });
export type BrokerRequestList = z.infer<typeof brokerRequestListSchema>;

// ---- Letters, generated in the browser: the person's details never reach the server ----

export interface LetterPerson {
  name: string;
  email: string;
  /** Extra identifiers the user chooses to give (address, phone, usernames), one per line. */
  extra?: string;
}

const LAW_TEXT: Record<BrokerLaw, { subject: string; body: string[] }> = {
  gdpr: {
    subject: 'Request for erasure and objection to processing (GDPR Articles 17 and 21)',
    body: [
      'Under Article 17 of the General Data Protection Regulation (GDPR), I ask you to erase all personal data you hold about me, and under Article 21 I object to any processing of my personal data for direct marketing, profiling or sale to third parties.',
      'Please also tell every recipient to whom you have disclosed my data about this erasure, as required by Article 19, and confirm in writing once it is done.',
      'Under Article 12(3) you must act on this request without undue delay and within one month of receipt. If you need to verify my identity, please ask only for the information strictly necessary for that.',
    ],
  },
  uk_gdpr: {
    subject: 'Request for erasure and objection to processing (UK GDPR Articles 17 and 21)',
    body: [
      'Under Article 17 of the UK General Data Protection Regulation, I ask you to erase all personal data you hold about me, and under Article 21 I object to any processing of my personal data for direct marketing, profiling or sale to third parties.',
      'Please also tell every recipient to whom you have disclosed my data about this erasure, as required by Article 19, and confirm in writing once it is done.',
      'You must respond without undue delay and within one month of receipt (Article 12(3)). If I do not receive a satisfactory reply, I may complain to the Information Commissioner’s Office.',
    ],
  },
  ccpa: {
    subject: 'Request to delete and to opt out of sale and sharing (CCPA)',
    body: [
      'Under the California Consumer Privacy Act, as amended by the California Privacy Rights Act (Cal. Civ. Code §1798.105), I request that you delete all personal information you have collected about me and direct your service providers and contractors to do the same.',
      'Under §1798.120 I also direct you not to sell or share my personal information, and under §1798.121 to limit the use of any sensitive personal information.',
      'Please confirm receipt within 10 business days and complete this request within 45 calendar days, as required by §1798.130 and its regulations.',
    ],
  },
  other: {
    subject: 'Request to delete my personal data',
    body: [
      'Under the data protection law that applies to you and to me, I ask you to delete all personal data you hold about me, to stop processing it for marketing, profiling or sale, and to tell anyone you have shared it with to do the same.',
      'Please confirm in writing once this is done, within 30 days. If you need to verify my identity, please ask only for the information strictly necessary for that.',
    ],
  },
};

/** The letter in English (brokers' working language); plain text for email or a web form. */
export function brokerLetter(
  law: BrokerLaw,
  brokerName: string,
  person: LetterPerson,
  date: Date,
): { subject: string; body: string } {
  const t = LAW_TEXT[law];
  const extra = (person.extra ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const lines = [
    `To: ${brokerName}`,
    `Date: ${date.toISOString().slice(0, 10)}`,
    '',
    'Dear Data Protection Officer,',
    '',
    ...t.body.flatMap((p) => [p, '']),
    'To help you find my records, these are the identifiers I use:',
    `- Name: ${person.name}`,
    `- Email: ${person.email}`,
    ...extra.map((l) => `- ${l}`),
    '',
    'Please do not use these details for any purpose other than this request.',
    '',
    'Kind regards,',
    person.name,
  ];
  return { subject: t.subject, body: lines.join('\n') };
}
