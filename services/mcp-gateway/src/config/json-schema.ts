import { z } from "zod";
import { gatewayConfigSchema } from "./schema.js";

type JsonSchemaObject = Record<string, unknown>;

function object(value: unknown): JsonSchemaObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Generated JSON schema has an unexpected shape");
  }
  return value as JsonSchemaObject;
}

function property(schema: JsonSchemaObject, name: string): JsonSchemaObject {
  return object(object(schema.properties)[name]);
}

export function gatewayConfigJsonSchema(): JsonSchemaObject {
  const schema = object(z.toJSONSchema(gatewayConfigSchema, {
    io: "input",
    target: "draft-2020-12"
  }));
  const server = object(property(schema, "jenkinsServers").items);
  const policy = property(server, "policy");

  policy.anyOf = [
    { properties: { identities: { type: "array", minItems: 1 } }, required: ["identities"] },
    { properties: { groups: { type: "array", minItems: 1 } }, required: ["groups"] }
  ];
  server.allOf = [
    {
      properties: {
        baseUrl: { type: "string", pattern: "^https?://[^/?#@]+(?:[/?#]|$)" }
      }
    },
    {
      if: {
        properties: { allowPrivateNetwork: { const: false } }
      },
      then: {
        properties: { baseUrl: { type: "string", pattern: "^https://" } }
      }
    }
  ];
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Jenkins MCP Gateway configuration",
    ...schema
  };
}
