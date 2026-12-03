/**
 * Test helper: the JSON Schema subset docs/passport.schema.json uses (type, const, enum, required,
 * properties, additionalProperties, items, bounds, pattern, local $ref). Returns the errors found.
 */
export function validateSchema(v: unknown, s: any, root: any = s, path = "$", errs: string[] = []): string[] {
  if (s.$ref) return validateSchema(v, s.$ref.split("/").slice(1).reduce((o: any, k: string) => o[k], root), root, path, errs);
  const types: string[] | undefined = s.type ? [].concat(s.type) : undefined;
  const typeOf = (x: unknown) => (x === null ? "null" : Array.isArray(x) ? "array" : typeof x);
  if (types && !types.some((t) => (t === "integer" ? Number.isInteger(v) : t === "number" ? typeof v === "number" && Number.isFinite(v) : typeOf(v) === t))) { errs.push(`${path}: ${typeOf(v)} is not ${types.join("|")}`); return errs; }
  if ("const" in s && v !== s.const) errs.push(`${path}: not ${s.const}`);
  if (s.enum && !s.enum.includes(v)) errs.push(`${path}: ${String(v)} not in enum`);
  if (typeof v === "number") {
    if (s.minimum !== undefined && v < s.minimum) errs.push(`${path}: < minimum`);
    if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) errs.push(`${path}: ≤ exclusiveMinimum`);
    if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) errs.push(`${path}: ≥ exclusiveMaximum`);
  }
  if (typeof v === "string" && s.pattern && !new RegExp(s.pattern).test(v)) errs.push(`${path}: pattern`);
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) errs.push(`${path}: too few items`);
    if (s.maxItems !== undefined && v.length > s.maxItems) errs.push(`${path}: too many items`);
    if (s.items) v.forEach((x, i) => validateSchema(x, s.items, root, `${path}[${i}]`, errs));
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    for (const k of s.required ?? []) if (!(k in o)) errs.push(`${path}: missing ${k}`);
    for (const [k, x] of Object.entries(o)) {
      if (s.properties?.[k]) validateSchema(x, s.properties[k], root, `${path}.${k}`, errs);
      else if (s.additionalProperties === false) errs.push(`${path}: unexpected ${k}`);
      else if (typeof s.additionalProperties === "object") validateSchema(x, s.additionalProperties, root, `${path}.${k}`, errs);
    }
  }
  return errs;
}
