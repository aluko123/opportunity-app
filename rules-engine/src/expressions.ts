// Jexl setup shared by every rule. Criteria and formulas in the rules tables use these transforms.
import jexlModule from 'jexl';

type Expression = ReturnType<InstanceType<typeof jexlModule.Jexl>['compile']>;

const norm = (v: unknown) => String(v).trim().toLowerCase();

/**
 * anyIn:   left (value or array) shares at least one value with `list`; case-insensitive; null left = false
 * pluck:   array of objects -> array of one property, nulls dropped
 * upper:   upper-case string; null stays null
 * round:   Math.round; null / NaN -> null
 * isEmpty: null, undefined, '' or [] -> true
 */
export function createJexl() {
  const jexl = new jexlModule.Jexl();
  jexl.addTransform('anyIn', (left: unknown, list: unknown) => {
    if (left == null || !Array.isArray(list)) return false;
    const set = new Set(list.map(norm));
    return (Array.isArray(left) ? left : [left]).some((x) => x != null && set.has(norm(x)));
  });
  jexl.addTransform('pluck', (arr: unknown, key: string) =>
    Array.isArray(arr) ? arr.map((x) => (x as Record<string, unknown> | null)?.[key]).filter((x) => x != null) : [],
  );
  jexl.addTransform('upper', (v: unknown) => (v == null ? v : String(v).toUpperCase()));
  jexl.addTransform('round', (v: unknown) => (typeof v !== 'number' || Number.isNaN(v) ? null : Math.round(v)));
  jexl.addTransform('isEmpty', (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0));
  return jexl;
}

/** Compiled expression plus the context paths and setting keys it reads (for validation and the audit). */
export interface CompiledExpression {
  source: string;
  expression: Expression;
  /** e.g. ["project.projectValue", "derived.client_relationship", "ref.enabled_states"] */
  paths: string[];
  settings: string[];
  derived: string[];
  usesScores: boolean;
}

const PATH = /\b(project|derived|scores|ref)\.[A-Za-z_]\w*(?:\[\d+\]|\.[A-Za-z_]\w*)*/g;
const SETTING = /\bsettings\.([A-Za-z_]\w*)/g;
const DERIVED = /\bderived\.([A-Za-z_]\w*)/g;

export function compileExpression(jexl: ReturnType<typeof createJexl>, source: string): CompiledExpression {
  return {
    source,
    expression: jexl.compile(source),
    paths: [...new Set(source.match(PATH) ?? [])],
    settings: [...new Set([...source.matchAll(SETTING)].map((m) => m[1]!))],
    derived: [...new Set([...source.matchAll(DERIVED)].map((m) => m[1]!))],
    usesScores: /\bscores\./.test(source),
  };
}
