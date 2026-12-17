import { ConfigurationError } from "../errors.js";
import type { AuthenticatedIdentity } from "./authorization.js";
import type { GatewayVerifier } from "./oidc.js";

export type GatewayAuthMode = "oidc" | "local";

export class LocalIdentityVerifier implements GatewayVerifier {
  constructor(private readonly subject: string) {}

  async verify(_header: string | undefined): Promise<AuthenticatedIdentity> {
    return { subject: this.subject, claims: { sub: this.subject } };
  }

  async ready(): Promise<boolean> {
    return true;
  }
}

export function gatewayAuthMode(environment: NodeJS.ProcessEnv): GatewayAuthMode {
  const mode = environment.GATEWAY_AUTH_MODE ?? "oidc";
  if (mode !== "oidc" && mode !== "local") {
    throw new ConfigurationError("GATEWAY_AUTH_MODE must be either 'oidc' or 'local'");
  }
  return mode;
}

export function localAuthSubject(environment: NodeJS.ProcessEnv): string {
  const subject = environment.LOCAL_AUTH_SUBJECT?.trim();
  if (!subject) {
    throw new ConfigurationError("LOCAL_AUTH_SUBJECT is required when GATEWAY_AUTH_MODE=local");
  }
  return subject;
}

export function assertLocalOnlyBinding(environment: NodeJS.ProcessEnv): void {
  const host = environment.HOST ?? "0.0.0.0";
  if (!["127.0.0.1", "::1", "localhost"].includes(host)) {
    throw new ConfigurationError(
      "HOST must be 127.0.0.1, ::1, or localhost when GATEWAY_AUTH_MODE=local"
    );
  }
}

export function isLoopbackAddress(address: string): boolean {
  return address === "::1"
    || address === "127.0.0.1"
    || address.startsWith("::ffff:127.");
}
