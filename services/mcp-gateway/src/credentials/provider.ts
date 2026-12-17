export interface JenkinsCredential {
  kind: "api-token" | "basic";
  username: string;
  secret: string;
}

export interface CredentialProvider {
  resolve(serverId: string, subject: string): Promise<JenkinsCredential>;
}
