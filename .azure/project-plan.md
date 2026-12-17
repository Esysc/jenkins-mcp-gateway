# Project Plan

**Status**: Approved
**Created**: 2026-12-16
**Mode**: NEW

---

## 1. Project Overview

**Goal**: Build a secure, independently testable, custom streamable-HTTP MCP gateway that lets authorized VS Code clients operate across multiple locally configured Jenkins servers using only supported Jenkins REST APIs, with no Jenkins plugins or Jenkins-side software installation. Gateway client sign-in and Jenkins authentication are separate: OIDC/SSO or explicit loopback-local identity establishes the gateway identity, while each Jenkins request resolves an independent per-user/per-server Jenkins API token or username/password credential from local configuration and/or process environment.

**App Type**: API only

**API Login**: Yes

**Mode**: NEW

**Deployment Plan**: Required initial deployment is local/self-hosted. Azure or another cloud may be evaluated later as an optional deployment target, but no cloud service or cloud-managed configuration is required.

---

## 2. Backend - Custom Node.js Streamable-HTTP MCP Gateway

The backend exposes the MCP endpoint through a custom TypeScript/Node.js HTTP process. It validates or establishes the configured gateway identity, authorizes every tool invocation, and permits only locally allowlisted Jenkins origins. Supported operations retrieve job or pipeline configuration, logs, and status, and create or modify jobs or pipelines. Jenkins API tokens are preferred; username/password is a controlled alternative. OIDC bearer tokens are never forwarded to Jenkins. Local mode is restricted to loopback binding and request sources. Local server definitions, authorization mappings, and credential references come from versionable non-secret configuration plus process environment and a secure local credential-provider abstraction. Secrets are never logged, and missing or unresolved credentials fail closed. Jenkins CSRF crumbs are obtained and attached when required.

| Component | Technology |
|-----------|-----------|
| **Language** | TypeScript |
| **Runtime** | Node.js 22 |
| **Framework** | Custom Fastify + MCP SDK Streamable HTTP transport |
| **Package Manager** | npm |
| **Test Runner** | Vitest |
| **Mocking Library** | vi.mock |
| **Test Command** | npm test |
| **Orchestration** | Local Node.js process or Docker |
| **Configuration** | Local config files plus process environment |
| **Credential Provider** | Local, pluggable provider; environment-backed implementation first |
| **Persistent Datastore** | None |

---

## 3. Services Required

| Service / Component | Role in App | Environment Variable | Default Value (Local) | Classification |
|--------------------|-------------|----------------------|------------------------|----------------|
| Custom Fastify MCP gateway | Host the streamable-HTTP MCP endpoint and enforce gateway authentication, authorization, rate limits, and Jenkins-origin allowlisting. | `PORT` | `8080` | Essential |
| Authentication | OIDC mode authenticates VS Code MCP clients through corporate SSO. Loopback-only local mode is available for a single local developer and requires an explicit subject plus a loopback bind. | `GATEWAY_AUTH_MODE`, `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URI`, `LOCAL_AUTH_SUBJECT`, `HOST` | OIDC mode; local mode is opt-in | Essential |
| Local configuration loader | Load Jenkins server definitions, identity-to-server policy, and credential references from a strict local non-secret YAML file. | `GATEWAY_CONFIG_PATH` | `./config/gateway.local.yaml` | Essential |
| Local credential provider | Resolve Jenkins API tokens or username/password per authenticated user and Jenkins server from the exact environment references in local configuration or an injected secure local provider; never persist or return secret values. | Configured `envRef`, `usernameEnvRef`, or `passwordEnvRef` | unset | Essential |
| Structured logging | Emit redacted security/audit events, request correlation, metrics, and errors to stdout/stderr or a configured local collector; no persistent gateway database is required. | `LOG_LEVEL` | `info` | Essential |
| Jenkins servers | Existing, externally managed Jenkins installations accessed only through supported REST endpoints. | Configured per server | Locally configured HTTPS URL | External dependency |
| Optional future observability/cloud hosting | Azure Container Apps, Azure Monitor/Application Insights, or another platform may be documented later as an optional adapter. They are not required by the architecture or local deployment. | not required | none | Optional future |

No Azure Key Vault, cloud configuration store, database, Blob Storage, or other cloud-managed data service is required. Configuration and required secret resolution remain local unless a future deployment explicitly replaces the provider.

---

## 4. Prerequisites

The gateway requires Node.js, npm, and the Node TypeScript toolchain. Networked deployments require an OIDC client configuration. Local mode is explicitly selected with `GATEWAY_AUTH_MODE=local`, requires a configured `LOCAL_AUTH_SUBJECT`, and refuses non-loopback `HOST` values and non-loopback request sources. Local mode must not be exposed through a proxy or used for multi-user access. Corporate OIDC does not provide Jenkins credentials. No installation or plugin change is required on Jenkins.

### Run

| Tool | Service(s) | Installed | Version |
|------|------------|-----------|---------|
| Node.js | mcp-gateway | ✅ | 22 |
| npm | mcp-gateway | ✅ | bundled with Node.js 22 |

### Debug

| Tool | Service(s) | Installed | Version |
|------|------------|-----------|---------|
| Docker | Optional containerized local gateway | ✅ | 29.2.0 |
| Docker Compose | Optional local gateway orchestration | ✅ | v5.0.2 |

---

## 5. Project Structure

```
jenkins-mcp-gateway/
├── .azure/
│   ├── requirements.json
│   └── project-plan.md
├── .github/
│   └── workflows/
│       └── ci.yml
├── config/
│   ├── gateway.example.yaml
│   └── gateway.schema.json
├── services/
│   └── mcp-gateway/
│       ├── package.json
│       ├── tsconfig.json
│       ├── src/
│       │   ├── server.ts
│       │   ├── config/
│       │   │   ├── loader.ts
│       │   │   └── schema.ts
│       │   ├── transport/
│       │   ├── auth/
│       │   │   ├── oidc.ts
│       │   │   └── authorization.ts
│       │   ├── mcp/
│       │   │   └── tools/
│       │   ├── jenkins/
│       │   │   ├── client.ts
│       │   │   ├── crumb.ts
│       │   │   └── allowlist.ts
│       │   ├── credentials/
│       │   │   ├── provider.ts
│       │   │   └── environment-provider.ts
│       │   ├── audit/
│       │   ├── errors/
│       │   └── middleware/
│       └── tests/
│           ├── unit/
│           ├── integration/
│           ├── contract/
│           └── security/
├── Dockerfile
├── docker-compose.yml
├── package.json
└── README.md
```

---

## 6. Route Definitions

| # | Method | Path | Description | Request Body | Response Body | Status Codes |
|---|--------|------|-------------|--------------|--------------|-------------|
| 1 | GET | `/api/live` | Report process and local-configuration liveness without making a network request. | — | `{ status, checks }` | 200 |
| 2 | GET | `/api/ready`, `/api/health` | Report readiness. OIDC mode probes JWKS with a bounded, cached request; every mode reports `checks.authentication`. Unusable authentication returns 503. | — | `{ status, checks }` | 200, 503 |
| 3 | POST | `/mcp` | Streamable-HTTP MCP JSON-RPC endpoint for OIDC or explicitly configured loopback-local clients. Tools permit reading job/pipeline configuration, logs, and status and creating or modifying jobs and pipelines. Every invocation enforces identity-to-server authorization, rate limits, origin allowlisting, DNS/IP validation, credential resolution, redaction, and Jenkins crumb handling. | MCP JSON-RPC request | Streamable MCP JSON-RPC responses and events | 200, 400, 401, 403, 404, 409, 422, 429, 500, 502, 503 |
| 4 | GET | `/api/jenkins-servers` | Return locally configured Jenkins server aliases visible to the authenticated identity, excluding URLs marked internal where policy requires and excluding all credentials. Configuration changes require an operator-managed local edit and process reload/restart, not a public mutation API. | — | `{ servers }` | 200, 401, 403 |

---

## 7. Next Steps

1. Use **azure-project-scaffold** only as the workflow hand-off mechanism if approved; scaffold the required local TypeScript/Node.js architecture without generating cloud infrastructure, databases, Key Vault, Blob Storage, or cloud deployment dependencies.
2. Implement and validate local configuration loading, strict schema checks, secure file permissions, and a pluggable local credential provider using explicitly configured environment references.
3. Build the MCP Streamable HTTP transport and focused Jenkins REST tools, including config/log/status reads and create/modify operations with CSRF crumb handling.
4. Add unit, contract, integration, and security tests for SSRF defenses, allowlisting, OIDC validation, authorization, redaction, credential failure behavior, and username/password or API-token modes.
5. Add local Docker and VS Code debugging instructions for the gateway only. No Jenkins-side deployment or installation step is permitted.
6. Treat any later Azure/cloud deployment as a separate optional plan and approval; it is not an implementation dependency of the approved local architecture.
