import { z } from "zod";

const roleSchema = z.enum(["read", "write", "admin"]);
const envRefSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);

export const identityRuleSchema = z.object({
  sub: z.string().min(1),
  roles: z.array(roleSchema).min(1)
}).strict();

export const groupRuleSchema = z.object({
  claim: z.string().min(1),
  values: z.array(z.string().min(1)).min(1),
  roles: z.array(roleSchema).min(1)
}).strict();

export const credentialReferenceSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("api-token"),
    usernameEnvRef: envRefSchema,
    envRef: envRefSchema
  }).strict(),
  z.object({
    mode: z.literal("basic"),
    usernameEnvRef: envRefSchema,
    passwordEnvRef: envRefSchema
  }).strict()
]);

export const jenkinsServerSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
  baseUrl: z.string().url(),
  internal: z.boolean().default(false),
  allowPrivateNetwork: z.boolean().default(false),
  insecureSkipTlsVerify: z.boolean().default(false),
  credential: credentialReferenceSchema,
  policy: z.object({
    identities: z.array(identityRuleSchema).default([]),
    groups: z.array(groupRuleSchema).default([])
  }).strict().refine((policy) => policy.identities.length > 0 || policy.groups.length > 0, {
    message: "At least one identity or group authorization rule is required"
  })
}).strict().superRefine((server, context) => {
  const url = new URL(server.baseUrl);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && server.allowPrivateNetwork)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["baseUrl"],
      message: "HTTPS is required; HTTP is allowed only with allowPrivateNetwork explicitly enabled"
    });
  }
  if (url.username || url.password) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["baseUrl"],
      message: "Credentials must not be embedded in baseUrl"
    });
  }
});

export const gatewayConfigSchema = z.object({
  version: z.literal(1),
  jenkinsServers: z.array(jenkinsServerSchema).min(1),
  security: z.object({
    requestTimeoutMs: z.number().int().min(1000).max(300000).default(30000),
    rateLimit: z.object({
      max: z.number().int().min(1).max(10000).default(60),
      timeWindowMs: z.number().int().min(1000).default(60000)
    }).strict(),
    allowedReadRoles: z.array(roleSchema).default(["read", "write", "admin"]),
    allowedWriteRoles: z.array(roleSchema).default(["write", "admin"])
  }).strict()
}).strict().superRefine((config, context) => {
  const ids = new Set<string>();
  for (const server of config.jenkinsServers) {
    if (ids.has(server.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["jenkinsServers"],
        message: `Duplicate Jenkins server id: ${server.id}`
      });
    }
    ids.add(server.id);
  }
});

export type GatewayConfig = z.infer<typeof gatewayConfigSchema>;
export type JenkinsServerConfig = GatewayConfig["jenkinsServers"][number];
export type Role = z.infer<typeof roleSchema>;
