import type { JenkinsServerConfig, Role } from "../config/schema.js";
import { AuthorizationError } from "../errors.js";

export interface AuthenticatedIdentity {
  subject: string;
  claims: Record<string, unknown>;
}

export function rolesFor(
  identity: AuthenticatedIdentity,
  server: JenkinsServerConfig
): Set<Role> {
  const roles = new Set<Role>();
  for (const rule of server.policy.identities) {
    if (rule.sub === identity.subject) rule.roles.forEach((role) => roles.add(role));
  }
  for (const rule of server.policy.groups) {
    const value = identity.claims[rule.claim];
    const values = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
    if (values.some((candidate) => typeof candidate === "string" && rule.values.includes(candidate))) {
      rule.roles.forEach((role) => roles.add(role));
    }
  }
  return roles;
}

export function authorize(
  identity: AuthenticatedIdentity,
  server: JenkinsServerConfig,
  operation: "read" | "write",
  allowedReadRoles: Role[],
  allowedWriteRoles: Role[]
): void {
  const roles = rolesFor(identity, server);
  const allowed = operation === "read" ? allowedReadRoles : allowedWriteRoles;
  if (!allowed.some((role) => roles.has(role))) {
    throw new AuthorizationError();
  }
}
