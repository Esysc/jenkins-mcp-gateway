# Integration Handoff

## Backend

- Project: `services/mcp-gateway`
- Runtime: Node.js 22.12+
- Build: `npm run build`
- Test: `npm test`
- Run: `npm start`
- Port: `PORT` (default `8080`), bind `HOST` (default `0.0.0.0`)
- Health: `GET /api/health`
- Required local runtime config: `GATEWAY_CONFIG_PATH` (default
  `./config/gateway.local.yaml`); file must be mode `0600` on POSIX
- OIDC env: `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URI`
- Credential env: references named by YAML; optional subject-scoped
  `__SUBJECT` variants

## Frontend

- None. This is an API/MCP-only project.
- Skip frontend API seam, mock deletion, browser preview, and live-data wiring.

## API routes

- `GET /api/health` — local liveness/readiness
- `GET /api/jenkins-servers` — authenticated, authorized non-internal aliases
- `POST /mcp` — authenticated stateful Streamable HTTP MCP JSON-RPC
- `GET /mcp` — authenticated session SSE stream
- `DELETE /mcp` — authenticated session termination

## MCP tool inventory

- `jenkins_get_job_status`
- `jenkins_get_job_config`
- `jenkins_get_build_log`
- `jenkins_create_job`
- `jenkins_update_job`
- `jenkins_create_pipeline`
- `jenkins_update_pipeline`

## Database and migrations

- No database or persistent datastore is required.
- Do not create schema, migrations, seed data, or cloud persistence.

## Shared types and validation

- Shared code is local to `services/mcp-gateway/src`; there is no cross-service
  package.
- Validate the strict YAML schema in `src/config/schema.ts`, the JSON guide in
  `config/gateway.schema.json`, and `config/gateway.example.yaml`.

## Services

- Essential: Fastify/Node.js MCP gateway
- Essential: corporate OIDC/OIDC-SSO token validation
- Essential: local YAML authorization/config provider
- Essential: environment-backed Jenkins credential provider
- Essential: structured/redacted audit logging
- External: operator-managed Jenkins servers
- No Azure or other cloud dependency is required

## Verification checklist

- Smoke-test `/api/health` with a valid mode-0600 local config and OIDC env.
- Smoke-test protected routes with valid and invalid bearer tokens.
- Verify MCP initialize, tools/list, tool invocation, and session identity binding.
- Verify allowlisted multi-server Jenkins status/config/log reads.
- Verify create/update job and pipeline REST calls, including crumbs and redirects.
- Verify missing credentials fail closed and secrets never appear in logs.
- Verify `npm run build`, `npm test`, `npm audit`, and Docker build.
