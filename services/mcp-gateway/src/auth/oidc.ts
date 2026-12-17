import { createRemoteJWKSet, jwtVerify } from "jose";
import { fetch, type Response } from "undici";
import { AuthenticationError, ConfigurationError } from "../errors.js";
import { readBoundedResponseBody, readBoundedResponseJson } from "../http/response-body.js";
import type { AuthenticatedIdentity } from "./authorization.js";

export interface OidcConfiguration {
  issuer: string;
  audience: string;
  jwksUri: string;
}

export interface GatewayVerifier {
  verify(header: string | undefined): Promise<AuthenticatedIdentity>;
  ready(): Promise<boolean>;
}

export type OidcVerifier = GatewayVerifier;

export interface OidcVerifierOptions {
  probe?: (url: URL, init: {
    method: "GET";
    headers: Record<string, string>;
    redirect: "error";
    signal: AbortSignal;
  }) => Promise<Response>;
  readinessCacheMs?: number;
  readinessTimeoutMs?: number;
  now?: () => number;
}

const MAX_JWKS_BYTES = 256 * 1024;
const OIDC_NETWORK_TIMEOUT_MS = 15000;

export function oidcConfigurationFromEnvironment(environment: NodeJS.ProcessEnv): OidcConfiguration {
  const issuer = environment.OIDC_ISSUER;
  const audience = environment.OIDC_AUDIENCE;
  const jwksUri = environment.OIDC_JWKS_URI ?? (issuer ? `${issuer.replace(/\/$/, "")}/.well-known/jwks.json` : undefined);
  if (!issuer || !audience || !jwksUri) {
    throw new ConfigurationError("OIDC_ISSUER and OIDC_AUDIENCE are required");
  }
  return { issuer, audience, jwksUri };
}

export class RemoteJwksOidcVerifier implements GatewayVerifier {
  private readonly remoteJwks;
  private readiness: { checkedAt: number; value: boolean } | undefined;
  private readinessProbe: Promise<boolean> | undefined;
  private readonly readinessCacheMs: number;
  private readonly readinessTimeoutMs: number;
  private readonly now: () => number;
  private readonly probe: NonNullable<OidcVerifierOptions["probe"]>;

  constructor(
    private readonly configuration: OidcConfiguration,
    options: OidcVerifierOptions = {}
  ) {
    this.remoteJwks = createRemoteJWKSet(new URL(configuration.jwksUri), {
      timeoutDuration: OIDC_NETWORK_TIMEOUT_MS,
      cacheMaxAge: 600000
    });
    this.probe = options.probe ?? ((url, init) => fetch(url, init));
    this.readinessCacheMs = options.readinessCacheMs ?? 30000;
    this.readinessTimeoutMs = options.readinessTimeoutMs ?? OIDC_NETWORK_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }

  async verify(header: string | undefined): Promise<AuthenticatedIdentity> {
    const [scheme, token, ...extra] = header?.trim().split(/\s+/) ?? [];
    if (scheme?.toLowerCase() !== "bearer" || !token || extra.length) {
      throw new AuthenticationError();
    }
    try {
      const result = await jwtVerify(token, this.remoteJwks, {
        issuer: this.configuration.issuer,
        audience: this.configuration.audience,
        algorithms: ["RS256", "RS384", "RS512", "ES256", "ES384", "ES512"]
      });
      if (typeof result.payload.sub !== "string" || !result.payload.sub) {
        throw new AuthenticationError();
      }
      return { subject: result.payload.sub, claims: result.payload as Record<string, unknown> };
    } catch (error) {
      if (error instanceof AuthenticationError) throw error;
      throw new AuthenticationError("The bearer token could not be validated");
    }
  }

  async ready(): Promise<boolean> {
    if (this.readiness && this.now() - this.readiness.checkedAt < this.readinessCacheMs) {
      return this.readiness.value;
    }
    if (this.readinessProbe) return this.readinessProbe;

    const probe = this.probeReadiness();
    this.readinessProbe = probe;
    try {
      const value = await probe;
      this.readiness = { checkedAt: this.now(), value };
      return value;
    } finally {
      if (this.readinessProbe === probe) this.readinessProbe = undefined;
    }
  }

  private async probeReadiness(): Promise<boolean> {
    try {
      const response = await this.probe(new URL(this.configuration.jwksUri), {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(this.readinessTimeoutMs)
      });
      if (!response.ok) {
        await readBoundedResponseBody(response, MAX_JWKS_BYTES);
        return false;
      }
      const body = await readBoundedResponseJson<{ keys?: unknown }>(response, MAX_JWKS_BYTES);
      return Array.isArray(body.keys) && body.keys.length > 0;
    } catch {
      return false;
    }
  }
}
