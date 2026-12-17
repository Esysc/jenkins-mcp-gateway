import { randomUUID } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";

export interface AuditEvent {
  action: string;
  outcome: "success" | "failure" | "denied";
  subject?: string;
  server?: string;
  job?: string;
  durationMs?: number;
  reason?: string;
  correlationId?: string;
}

const sensitiveKey = /authorization|cookie|password|secret|token|credential/i;

export function redact(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(redact);
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      sensitiveKey.test(key) ? "[REDACTED]" : redact(child)
    ])
  );
}

export function correlationId(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{8,128}$/.test(value)
    ? value
    : randomUUID();
}

export function audit(logger: FastifyBaseLogger, event: AuditEvent): void {
  logger.info(
    { type: "security_audit", ...(redact(event) as Record<string, unknown>) },
    "gateway audit event"
  );
}
