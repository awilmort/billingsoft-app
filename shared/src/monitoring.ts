import { z } from 'zod';

/**
 * Operations monitoring (implementation plan 12.1): what BillingSoft's operators are alerted to and
 * what the admin console shows of it.
 */

export const ALERT_SEVERITIES = ['warning', 'critical'] as const;
export const alertSeveritySchema = z.enum(ALERT_SEVERITIES);
export type AlertSeverity = z.infer<typeof alertSeveritySchema>;

/**
 * What raised an alert: each source is checked as a whole, so an alert is resolved when its source
 * is checked and no longer reports it.
 */
export const ALERT_SOURCES = [
  'dgii',
  'surfaces',
  'api',
  'sla',
  'sequences',
  'certificates',
  'webhooks',
] as const;
export const alertSourceSchema = z.enum(ALERT_SOURCES);
export type AlertSource = z.infer<typeof alertSourceSchema>;

/**
 * The sources about one customer's own affairs (its e-NCF ranges, its certificate), which only it can
 * put right: it, or its partner, is told. The console lists them apart, for support, and the
 * operators are not e-mailed: nothing is wrong with BillingSoft.
 */
export const CUSTOMER_ALERT_SOURCES = ['sequences', 'certificates'] as const;
export const isCustomerAlertSource = (source: AlertSource): boolean =>
  (CUSTOMER_ALERT_SOURCES as readonly AlertSource[]).includes(source);

export const ALERT_STATUSES = ['open', 'resolved'] as const;

export const operationalAlertSchema = z.object({
  key: z.string(),
  source: alertSourceSchema,
  severity: alertSeveritySchema,
  title: z.string(),
  detail: z.string(),
  status: z.enum(ALERT_STATUSES),
  openedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().optional(),
});
export type OperationalAlert = z.infer<typeof operationalAlertSchema>;

/**
 * What is probed every minute: the browser-to-database chain (`api`: the dashboard host's
 * `/api/health`, which reaches the API and MongoDB through the frontend's forwarding), the three
 * surfaces' pages, and DGII's authentication service.
 */
export const PROBE_TARGETS = ['api', 'dashboard', 'admin', 'marketing', 'dgii'] as const;
export const probeTargetSchema = z.enum(PROBE_TARGETS);
export type ProbeTarget = z.infer<typeof probeTargetSchema>;

export const serviceStatusSchema = z.object({
  target: probeTargetSchema,
  ok: z.boolean(),
  checkedAt: z.iso.datetime(),
  latencyMs: z.number(),
  /** The last probes that failed in a row, up to the few kept. */
  failingFor: z.number().int().min(0),
});
export type ServiceStatus = z.infer<typeof serviceStatusSchema>;

/**
 * BillingSoft's committed availability (BILLINGSOFT_ARCHITECTURE.md §3.8: DGII requires a
 * commitment and names no number): the share of a calendar month, in Dominican time, in which the
 * `api` probe succeeds. 99.5% allows about 3.6 hours of downtime in a 30-day month.
 */
export const SLA_TARGET_AVAILABILITY = 0.995;

export const slaStatusSchema = z.object({
  /** `YYYY-MM`, Dominican time. */
  month: z.string(),
  targetAvailability: z.number(),
  /** The downtime the target allows in the whole month, and what the failed probes add up to. */
  budgetMinutes: z.number(),
  downtimeMinutes: z.number(),
  /** Of the month's probes so far; none before the first. */
  availability: z.number().nullable(),
});
export type SlaStatus = z.infer<typeof slaStatusSchema>;

/** The API's own traffic over the last few minutes, from the requests it served. */
export const apiTrafficSchema = z.object({
  windowMinutes: z.number(),
  requests: z.number().int(),
  serverErrors: z.number().int(),
  /** Of the requests in the window; none when there were none. */
  errorRate: z.number().nullable(),
  p95Ms: z.number().nullable(),
});
export type ApiTraffic = z.infer<typeof apiTrafficSchema>;

/** `GET /api/platform/monitoring`. */
export const monitoringResponseSchema = z.object({
  /** Open ones, critical first. */
  alerts: z.array(operationalAlertSchema),
  /** Resolved in the last 7 days, newest first. */
  resolved: z.array(operationalAlertSchema),
  services: z.array(serviceStatusSchema),
  sla: slaStatusSchema,
  traffic: apiTrafficSchema,
});
export type MonitoringResponse = z.infer<typeof monitoringResponseSchema>;
