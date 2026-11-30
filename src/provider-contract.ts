/** Small, explicit JSON Schema subset for provider request/response conformance.
 * It intentionally rejects unsupported schema keywords instead of silently ignoring them.
 */
export type JsonSchema = {
  type: "object" | "string" | "number" | "integer" | "boolean" | "array";
  required?: string[]; properties?: Record<string, JsonSchema>; items?: JsonSchema;
  enum?: unknown[]; minLength?: number; maxLength?: number; minimum?: number; maximum?: number;
  minItems?: number; maxItems?: number; additionalProperties?: boolean;
};
const allowed = new Set(["type", "required", "properties", "items", "enum", "minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "additionalProperties"]);
export function validateSchemaDefinition(schema: unknown, depth = 0): string | null {
  if (depth > 8 || !schema || typeof schema !== "object" || Array.isArray(schema)) return "schema must be an object (maximum nesting depth 8)";
  const s = schema as any;
  for (const k of Object.keys(s)) if (!allowed.has(k)) return `unsupported schema keyword: ${k}`;
  if (!["object", "string", "number", "integer", "boolean", "array"].includes(s.type)) return "schema type is invalid";
  if (s.type === "object") {
    if (s.required !== undefined && (!Array.isArray(s.required) || s.required.some((x: unknown) => typeof x !== "string"))) return "required must be a string array";
    if (s.properties !== undefined) {
      if (!s.properties || typeof s.properties !== "object" || Array.isArray(s.properties)) return "properties must be an object";
      for (const [k, v] of Object.entries(s.properties)) { if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k)) return "property name is invalid"; const e = validateSchemaDefinition(v, depth + 1); if (e) return `${k}: ${e}`; }
    }
  }
  if (s.type === "array") { if (!s.items) return "array schema requires items"; const e = validateSchemaDefinition(s.items, depth + 1); if (e) return `items: ${e}`; }
  for (const k of ["minLength", "maxLength", "minItems", "maxItems", "minimum", "maximum"]) if (s[k] !== undefined && !Number.isFinite(s[k])) return `${k} must be finite`;
  return null;
}
export function validateAgainstSchema(value: unknown, schema: JsonSchema, path = "$", depth = 0): string | null {
  if (depth > 8) return `${path}: maximum data depth exceeded`;
  const fail = (m: string) => `${path}: ${m}`;
  const t = schema.type;
  if (t === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail("expected object");
    const v = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (!(k in v)) return fail(`missing required property ${k}`);
    for (const [k, x] of Object.entries(v)) {
      const child = schema.properties?.[k];
      if (!child) { if (schema.additionalProperties === false) return fail(`unexpected property ${k}`); continue; }
      const e = validateAgainstSchema(x, child, `${path}.${k}`, depth + 1); if (e) return e;
    }
  } else if (t === "string") {
    if (typeof value !== "string") return fail("expected string");
    if (schema.minLength !== undefined && value.length < schema.minLength) return fail("string too short");
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return fail("string too long");
  } else if (t === "number" || t === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value) || (t === "integer" && !Number.isInteger(value))) return fail(`expected ${t}`);
    if (schema.minimum !== undefined && value < schema.minimum) return fail("number below minimum");
    if (schema.maximum !== undefined && value > schema.maximum) return fail("number above maximum");
  } else if (t === "boolean") { if (typeof value !== "boolean") return fail("expected boolean"); }
  else if (t === "array") {
    if (!Array.isArray(value)) return fail("expected array");
    if (schema.minItems !== undefined && value.length < schema.minItems) return fail("array too short");
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return fail("array too long");
    for (let i = 0; i < value.length; i++) { const e = validateAgainstSchema(value[i], schema.items!, `${path}[${i}]`, depth + 1); if (e) return e; }
  }
  if (schema.enum && !schema.enum.some((x) => Object.is(x, value))) return fail("value is not in enum");
  return null;
}
export type FunctionalCase = { name: string; input: unknown; expected: JsonSchema };
export async function runFunctionalTests(cases: FunctionalCase[], invoke: (input: unknown) => Promise<unknown>): Promise<{ passed: number; failed: number; results: { name: string; ok: boolean; error?: string }[] }> {
  if (!Array.isArray(cases) || cases.length < 1 || cases.length > 20) throw new Error("functional test suite must contain 1 to 20 cases");
  const results = [];
  for (const c of cases) {
    const schemaError = validateSchemaDefinition(c.expected);
    if (schemaError) throw new Error(`invalid expected schema for ${c.name}: ${schemaError}`);
    try { const output = await invoke(c.input); const error = validateAgainstSchema(output, c.expected); results.push({ name: c.name.slice(0, 100), ok: !error, ...(error ? { error } : {}) }); }
    catch (e) { results.push({ name: c.name.slice(0, 100), ok: false, error: (e as Error).message.slice(0, 180) }); }
  }
  return { passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}
