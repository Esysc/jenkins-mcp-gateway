import { createHash } from "node:crypto";
import type { JenkinsServerConfig } from "../config/schema.js";
import { CredentialError } from "../errors.js";
import type { CredentialProvider, JenkinsCredential } from "./provider.js";

export function credentialSubjectSuffix(subject: string): string {
  return createHash("sha256").update(subject, "utf8").digest("hex").toUpperCase();
}

export class EnvironmentCredentialProvider implements CredentialProvider {
  constructor(
    private readonly servers: ReadonlyMap<string, JenkinsServerConfig>,
    private readonly environment: NodeJS.ProcessEnv = process.env
  ) {}

  async resolve(serverId: string, subject: string): Promise<JenkinsCredential> {
    if (!subject) throw new CredentialError();
    const server = this.servers.get(serverId);
    if (!server) throw new CredentialError();

    const reference = server.credential;
    const subjectSuffix = credentialSubjectSuffix(subject);
    const value = (base: string): string | undefined =>
      this.environment[`${base}__${subjectSuffix}`] ?? this.environment[base];

    if (reference.mode === "api-token") {
      const secret = value(reference.envRef);
      const username = value(reference.usernameEnvRef);
      if (!secret || !username) throw new CredentialError();
      return { kind: "api-token", username, secret };
    }

    const username = value(reference.usernameEnvRef);
    const secret = value(reference.passwordEnvRef);
    if (!username || !secret) throw new CredentialError();
    return { kind: "basic", username, secret };
  }
}
