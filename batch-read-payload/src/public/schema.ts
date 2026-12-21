// The JSON Schema of a mapped project is generated from the ConstructConnect API definition (project-intelligence-v2-api.yaml),
// never copied by hand. Three value rules from the ProjectLeads v2 customer guide are applied on top:
//   ownership and contractType take only the values of the API's own filters; listDate is YYYY-MM-DD.
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';

// An OpenAPI document is free-form JSON; its parts are read by name below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

export interface OutputSchema {
  /** Checks one mapped project. */
  validate(project: unknown): { ok: boolean; errors: string[] };
  /** Top-level properties whose schema does not allow null: a null answer is dropped, not an error (e.g. the expandable sections). */
  nonNullable: ReadonlySet<string>;
  /** One line per field: name, type and the API's description. Goes into the prompt. */
  fieldGuide: string;
  ownership: string[];
  contractType: string[];
}

const KEEP_FORMATS = new Set(['date', 'date-time', 'uri']);

/** OpenAPI 3.0 schema -> JSON Schema: refs point to $defs, nullable becomes a type list, unknown formats (int32) are dropped. */
function convert(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(convert);
  if (!node || typeof node !== 'object') return node;
  const src = node as Json;
  const out: Json = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'nullable' || k === 'example' || k === 'examples' || k === 'description') continue;
    if (k === '$ref' && typeof v === 'string') out.$ref = v.replace('#/components/schemas/', '#/$defs/');
    else if (k === 'format') {
      if (typeof v === 'string' && KEEP_FORMATS.has(v)) out.format = v;
    } else out[k] = convert(v);
  }
  if (src.nullable === true) {
    if (typeof out.type === 'string') out.type = [out.type, 'null'];
    if (Array.isArray(out.enum) && !out.enum.includes(null)) out.enum = [...out.enum, null];
  }
  return out;
}

function refsOf(node: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach((n) => refsOf(n, found));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') found.add(v.replace('#/components/schemas/', '').replace('#/$defs/', ''));
      else refsOf(v, found);
    }
  }
  return found;
}

export function buildOutputSchema(yamlText: string): OutputSchema {
  const api = parse(yamlText) as Json;
  const schemas = api?.components?.schemas as Json | undefined;
  if (!schemas?.CcpiProject) throw new Error('The API definition has no components.schemas.CcpiProject');

  // CcpiProject and everything it refers to
  const needed = new Set<string>(['CcpiProject']);
  for (const name of needed) for (const r of refsOf(schemas[name])) if (schemas[r]) needed.add(r);
  const defs: Json = {};
  for (const name of needed) defs[name] = convert(schemas[name]);

  // Value rules from the customer guide: the API's own filter values, and the date format.
  const filters = schemas.ProjectLeadsFilters?.properties ?? {};
  const ownership = (filters.ownership?.enum ?? []) as string[];
  const contractType = (filters.contractType?.enum ?? []) as string[];
  const props = defs.CcpiProject.properties as Json;
  if (ownership.length) props.ownership = { type: ['string', 'null'], enum: [...ownership, null] };
  if (contractType.length) props.contractType = { type: ['string', 'null'], enum: [...contractType, null] };
  props.listDate = { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' };

  const ajv = new (Ajv as unknown as typeof Ajv.default)({ allErrors: true, strict: false });
  (addFormats as unknown as (a: unknown) => void)(ajv);
  const check = ajv.compile({ $ref: '#/$defs/CcpiProject', $defs: defs });

  const fieldGuide = Object.entries((schemas.CcpiProject.properties ?? {}) as Json)
    .map(([name, p]) => {
      const ref = typeof p.$ref === 'string' ? p.$ref.split('/').pop() : null;
      const type = ref ?? (p.type === 'array' ? `array of ${p.items?.$ref?.split('/').pop() ?? p.items?.type ?? 'object'}` : (p.type ?? 'any'));
      const desc = String(p.description ?? '').replace(/\s+/g, ' ').trim();
      return `- ${name} (${type}${p.nullable ? ', null if not stated' : ''})${desc ? `: ${desc}` : ''}`;
    })
    .join('\n');

  const nonNullable = new Set(
    Object.entries(props)
      .filter(([, p]) => !(Array.isArray((p as Json).type) && (p as Json).type.includes('null')))
      .map(([name]) => name),
  );

  return {
    ownership,
    contractType,
    nonNullable,
    fieldGuide,
    validate(project) {
      const ok = check(project) as boolean;
      return { ok, errors: ok ? [] : (check.errors ?? []).map((e) => `${e.instancePath || '(project)'} ${e.message}`) };
    },
  };
}
