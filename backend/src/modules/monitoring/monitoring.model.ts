import {
  ALERT_SEVERITIES,
  ALERT_SOURCES,
  ALERT_STATUSES,
  PROBE_TARGETS,
} from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

/** How long a resolved alert is kept. */
const RESOLVED_ALERT_TTL_SECONDS = 90 * 24 * 60 * 60;
/** How long the hourly probe totals are kept: the month's availability needs one month. */
const PROBE_TOTALS_TTL_SECONDS = 120 * 24 * 60 * 60;

/**
 * Something BillingSoft's operators were, or are being, alerted to (implementation plan 12.1).
 * One document per `key`, reused each time that condition returns. Global, not tenant-owned: it
 * concerns the platform, across Organizations (alerts about one name it in their text).
 */
const alertSchema = new Schema(
  {
    key: { type: String, required: true },
    source: { type: String, enum: ALERT_SOURCES, required: true },
    severity: { type: String, enum: ALERT_SEVERITIES, required: true },
    title: { type: String, required: true, maxlength: 200 },
    detail: { type: String, required: true, maxlength: 1000 },
    status: { type: String, enum: ALERT_STATUSES, required: true, default: 'open' },
    openedAt: { type: Date, required: true },
    resolvedAt: { type: Date },
    /** When, and at which severity, the operators were last e-mailed about it. */
    lastNotifiedAt: { type: Date },
    notifiedSeverity: { type: String, enum: ALERT_SEVERITIES },
  },
  { timestamps: true },
);
alertSchema.index({ key: 1 }, { unique: true });
alertSchema.index({ source: 1, status: 1 });
// Only resolved alerts carry `resolvedAt`, so only they expire.
alertSchema.index({ resolvedAt: 1 }, { expireAfterSeconds: RESOLVED_ALERT_TTL_SECONDS });

export type OperationalAlertAttributes = InferSchemaType<typeof alertSchema>;
export const OperationalAlertRecord = model('OperationalAlert', alertSchema);

/** The latest probe of each target, and how the last few went. */
const probeStateSchema = new Schema({
  target: { type: String, enum: PROBE_TARGETS, required: true },
  ok: { type: Boolean, required: true },
  checkedAt: { type: Date, required: true },
  latencyMs: { type: Number, required: true },
  /** The outcomes of the last probes, oldest first. */
  recent: { type: [Boolean], default: [] },
});
probeStateSchema.index({ target: 1 }, { unique: true });

export const ProbeState = model('ProbeState', probeStateSchema);

/** Probes of one target in one hour: the month's availability is summed from these. */
const probeTotalsSchema = new Schema({
  target: { type: String, enum: PROBE_TARGETS, required: true },
  hour: { type: Date, required: true },
  checks: { type: Number, required: true, default: 0 },
  failures: { type: Number, required: true, default: 0 },
});
probeTotalsSchema.index({ target: 1, hour: 1 }, { unique: true });
probeTotalsSchema.index({ hour: 1 }, { expireAfterSeconds: PROBE_TOTALS_TTL_SECONDS });

export const ProbeTotals = model('ProbeTotals', probeTotalsSchema);
