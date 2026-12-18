// Checks Worker responses against openapi/v2.yaml: the status must be declared
// for the operation, declared headers must be present, and the JSON body must
// match the response schema. Uses @cfworker/json-schema because workerd forbids
// the code generation (eval) that most validators rely on.
import { Validator } from "@cfworker/json-schema";
import { parse } from "yaml";
import specText from "../../openapi/v2.yaml?raw";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const METHODS = ["get", "put", "post", "patch", "delete"] as const;
export type Method = (typeof METHODS)[number];

const spec = parse(specText) as JsonObject;

function resolve(value: Json): Json {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const ref = value.$ref;
    if (typeof ref === "string") {
      let target: Json = spec;
      for (const key of ref.replace(/^#\//, "").split("/")) {
        target = (target as JsonObject)[key];
      }
      return resolve(target);
    }
  }
  return value;
}

// OpenAPI 3.0 schema → JSON Schema: inline $refs and turn `nullable: true`
// into a "null" type. The spec has no recursive schemas.
function toJsonSchema(value: Json): Json {
  const resolved = resolve(value);
  if (Array.isArray(resolved)) return resolved.map(toJsonSchema);
  if (!resolved || typeof resolved !== "object") return resolved;
  const out: JsonObject = {};
  for (const [key, child] of Object.entries(resolved)) {
    if (key === "nullable" || key === "example") continue;
    out[key] =
      key === "enum" || key === "required" ? child : toJsonSchema(child);
  }
  if (resolved.nullable === true && typeof out.type === "string") {
    out.type = [out.type, "null"];
  }
  return out;
}

export type Operation = {
  method: Method;
  path: string;
  operationId: string;
  isPublic: boolean;
};

/** Every operation in the spec. */
export function operations(): Operation[] {
  const paths = spec.paths as JsonObject;
  return Object.entries(paths).flatMap(([path, item]) =>
    METHODS.filter((method) => (item as JsonObject)[method]).map((method) => {
      const op = (item as JsonObject)[method] as JsonObject;
      const security = (op.security ?? spec.security) as Json[];
      return {
        method,
        path,
        operationId: String(op.operationId),
        isPublic: security.length === 0,
      };
    }),
  );
}

/** Fills each `{param}` in an OpenAPI path with a placeholder ID. */
export function concretePath(path: string): string {
  return path.replace(/\{[^}]+\}/g, "contract-test-id");
}

function validate(schema: Json, body: unknown): string[] {
  const result = new Validator(
    toJsonSchema(schema) as object,
    // OpenAPI 3.0 schemas follow draft 4 (e.g. boolean exclusiveMinimum).
    "4",
    false,
  ).validate(body);
  return result.errors.map((e) => `${e.instanceLocation}: ${e.error}`);
}

/**
 * Lists how `res` departs from what the spec declares for `method path`
 * (an empty list means it conforms), with its parsed JSON body, or null when
 * the declared response has no content.
 */
export async function checkResponse(
  res: Response,
  method: Method,
  path: string,
): Promise<{ problems: string[]; body: unknown }> {
  const item = (spec.paths as JsonObject)[path] as JsonObject | undefined;
  const op = item?.[method] as JsonObject | undefined;
  if (!op)
    return { problems: [`${method} ${path} is not in the spec`], body: null };
  const declared = resolve(
    (op.responses as JsonObject)[String(res.status)] ?? null,
  ) as JsonObject | null;
  if (!declared) {
    return {
      problems: [`${res.status} is not declared for ${op.operationId}`],
      body: null,
    };
  }

  const problems: string[] = [];
  for (const [name, header] of Object.entries(
    (declared.headers ?? {}) as JsonObject,
  )) {
    if ((resolve(header) as JsonObject).required && !res.headers.has(name)) {
      problems.push(`missing required header ${name}`);
    }
  }

  const content = declared.content as JsonObject | undefined;
  if (!content) return { problems, body: null };
  const schema = (content["application/json"] as JsonObject).schema;
  const body = await res.json();
  problems.push(...validate(schema, body));
  return { problems, body };
}

/** Validates a body against a named component schema, e.g. "Error". */
export function checkSchema(name: string, body: unknown): string[] {
  return validate({ $ref: `#/components/schemas/${name}` }, body);
}
