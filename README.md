# Jenkins MCP Gateway

A self-hosted TypeScript/Node.js gateway that exposes selected Jenkins operations to
remote VS Code clients over the MCP Streamable HTTP protocol. It requires no Jenkins
plugin or Jenkins-side installation.

## Security model

- Gateway users authenticate with an OIDC/OIDC-SSO bearer token. The token is
  validated against the configured issuer, audience, and JWKS and is **never** sent
  to Jenkins.
- Each Jenkins request resolves an independent API-token or username/password
  credential from the process environment (or an injected local provider). Missing
  credentials fail closed.
- Jenkins origins and identities come from a local, owner-readable YAML file. Public
  and private URLs are strict allowlist entries. Private or special-purpose DNS
  answers are rejected unless that server explicitly opts in to local networking.
  DNS results are pinned for the outbound connection and redirects are disabled.
- All write requests use Jenkins CSRF crumb support when available.
- MCP sessions are bounded, expire after 30 minutes of inactivity, and are bound to
  the authenticated subject that initialized them.
- Requests are rate-limited. Audit records contain operational context and are
  structurally redacted; authorization headers, cookies, credentials, passwords,
  secrets, and tokens are not logged.
- No database, Azure service, Key Vault, Blob Storage, cloud configuration, or
  cloud-managed secret store is used or required.

## Requirements

- Node.js 22 or later and npm
- A corporate OIDC provider with an RS/ES signing JWKS endpoint for OIDC mode
- Jenkins REST access from the gateway host
- Docker is optional

The security-patched dependencies require Node.js 22. The repository's CI and
Docker image use Node.js 22.

## Local setup

```bash
npm ci
cp config/gateway.example.yaml config/gateway.local.yaml
chmod 600 config/gateway.local.yaml
cp .env.example .env
```

Edit the local YAML to add exact Jenkins origins and subject/group policy. Never put
credentials in that file. The repository example enables loopback-only local mode:

```dotenv
HOST=127.0.0.1
GATEWAY_AUTH_MODE=local
LOCAL_AUTH_SUBJECT=local-vscode
```

The configured policy must contain the same `LOCAL_AUTH_SUBJECT`. Local mode accepts
no gateway bearer token, binds only to a loopback host, and rejects requests whose
socket source is not loopback. Do not expose it through a proxy or use it as a
multi-user deployment mode.

For networked or multi-user deployments, use OIDC mode:

```bash
export OIDC_ISSUER=https://login.example.com/tenant
export OIDC_AUDIENCE=jenkins-mcp-gateway
export OIDC_JWKS_URI=https://login.example.com/tenant/.well-known/jwks.json
export GATEWAY_AUTH_MODE=oidc
export JENKINS_MCP_CREDENTIAL_corporate_USER=svc-user
export JENKINS_MCP_CREDENTIAL_corporate=jenkins-api-token
npm start
```

The server port is 8080. The unauthenticated `GET /api/live`
endpoint reports process/configuration liveness. `GET /api/ready` and the compatible
`GET /api/health` alias probe the configured JWKS with a timeout, bound the response,
cache the result briefly, and return 503 while it is unusable in OIDC mode. Readiness
reports the mode-neutral `checks.authentication` value. The legacy `checks.oidc`
field remains present only in OIDC mode and is omitted in local mode. `GET /api/jenkins-servers`
and `/mcp` require `Authorization: Bearer <OIDC access token>` in OIDC mode.

API-token credentials require both `envRef` and `usernameEnvRef`; basic credentials
require `usernameEnvRef` and `passwordEnvRef`. The gateway does not infer a username
environment variable name.

Credentials can be shared per server by using the configured environment reference,
or scoped by subject. Subject-specific values use a `__<SHA256>` suffix:

```text
JENKINS_MCP_CREDENTIAL_corporate__<UPPERCASE_SHA256_OF_UTF8_SUBJECT>
JENKINS_MCP_CREDENTIAL_corporate_USER__<UPPERCASE_SHA256_OF_UTF8_SUBJECT>
```

The suffix is the full uppercase hexadecimal SHA-256 digest of the exact UTF-8 subject
and avoids collisions between subjects such as `user-a` and `user_a`. If a scoped
variable is absent, the configured unscoped variable remains the intentional shared
fallback. Prefer subject-scoped values where Jenkins issues user-specific tokens.

## Jenkins tools

| Tool | Operation |
|---|---|
| `jenkins_get_job_status` | Job/pipeline status and latest-build metadata |
| `jenkins_get_job_config` | Read `config.xml` |
| `jenkins_get_build_log` | Paged build or pipeline log |
| `jenkins_create_job` | Create a job from `config.xml` |
| `jenkins_update_job` | Modify a job's `config.xml` |
| `jenkins_create_pipeline` | Create a pipeline from `config.xml` |
| `jenkins_update_pipeline` | Modify a pipeline's `config.xml` |

Each tool accepts a configured server alias plus a Jenkins job path. Nested job
segments are encoded for Jenkins folder paths. XML declarations/entities and
oversized documents are rejected.

## VS Code

Configure the MCP server in VS Code with a Streamable HTTP client. The checked-in
example points to `http://127.0.0.1:8080/mcp` and uses local mode, so Copilot needs no
unsupported `${input:...}` prompt or authorization header.

In OIDC mode, point the client at the deployed gateway and supply
`Authorization: Bearer <OIDC access token>` using the client’s supported
environment-variable configuration. The gateway validates a supplied token; it does
not implement an interactive login page.

Example launch and task definitions are in `.vscode/`. They do not contain secrets.
The launch configuration targets Node.js 22 and loads `.env`; the Docker build task
uses the root `Dockerfile`.

## Docker

```bash
cp config/gateway.example.yaml config/gateway.local.yaml
chmod 600 config/gateway.local.yaml
cp .env.example .env
# Set GATEWAY_AUTH_MODE=oidc and provide OIDC_ISSUER, OIDC_AUDIENCE,
# OIDC_JWKS_URI, plus Jenkins credentials in .env.
docker compose up --build
```

Docker Compose explicitly overrides `GATEWAY_AUTH_MODE` and `HOST` for networked
container access. The loopback-only local mode cannot be reached through a published
container port, so it is intended for a gateway run directly on the host. Supply OIDC
and Jenkins credentials through `.env` or your container supervisor.
The mounted YAML remains read-only in the container. Do not commit `.env` or the
local YAML.

## Validation

```bash
npm ci
npm run build
npm test
npm audit
```

Install and run the repository checks before committing:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install pre-commit
.venv/bin/pre-commit install
.venv/bin/pre-commit run --all-files
```

The hooks also reject private keys, local credential files, and common embedded
Jenkins/OAuth credential forms.

Tests cover configuration validation, OIDC-protected routes, stateful MCP transport,
authorization, API-token/basic credential modes, fail-closed credentials, redaction,
SSRF/private-address blocking (including IPv4-mapped IPv6), bounded Jenkins and JWKS
responses, readiness, correlation IDs, and alias-only server discovery.

## Production notes

- Terminate TLS at a trusted reverse proxy or load balancer. Restrict direct network
  access to the gateway port.
- Rotate Jenkins API tokens and use dedicated least-privilege identities.
- Store the local configuration and process secrets with the operating system's
  normal permissions/service manager controls.
- Ship structured stdout/stderr logs to an operator-controlled audit sink if
  retention is required.
- Do not enable `allowPrivateNetwork` for an Internet-facing Jenkins origin unless
  private DNS access is an explicit, reviewed deployment requirement.
