import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gatewayConfigJsonSchema } from "../src/config/json-schema.js";

const target = resolve(dirname(fileURLToPath(import.meta.url)), "../../../config/gateway.schema.json");
await writeFile(target, `${JSON.stringify(gatewayConfigJsonSchema(), null, 2)}\n`, "utf8");
