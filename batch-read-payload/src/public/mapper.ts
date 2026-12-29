// Claude maps raw records to ConstructConnect-shaped project JSON (CcpiProject). Records are batched; each answer is checked
// against the schema generated from the API definition. An invalid answer is retried once, with the errors in the prompt,
// on the larger model. Whatever the model returns, the fields ConstructConnect assigns stay null.
import { leadKey, methodLogger, type CcpiProject, type Logger, type PublicSource } from '@opportunity-app/shared';
import type { LlmClient } from '../llm/types.js';
import type { RawRecord } from './records.js';
import type { OutputSchema } from './schema.js';
import type { Skill } from './skill.js';
import type { Tracer } from './tracer.js';

export interface Example {
  name: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
}

export interface MapperContext {
  llm: LlmClient;
  schema: OutputSchema;
  skill: Skill;
  examples: Example[];
  models: { default: string; escalate: string };
  maxOutputTokens: number;
  batchSize: number;
  tracer: Tracer;
  log: Logger;
}

/** Tokens one source may use in one run. */
export class TokenBudget {
  used = 0;
  inputTokens = 0;
  outputTokens = 0;
  constructor(readonly limit: number) {}
  add(input: number, output: number) {
    this.inputTokens += input;
    this.outputTokens += output;
    this.used += input + output;
  }
}

export class TokenBudgetExceeded extends Error {
  constructor(limit: number, used: number) {
    super(`Token cap reached: ${used} of ${limit} tokens used (LLM_MAX_TOKENS_PER_RUN); the source is aborted, the run continues`);
  }
}

export interface MapResult {
  projects: { record: RawRecord; project: CcpiProject }[];
  failures: { record: RawRecord; error: string }[];
  /** The token cap was reached: the records not mapped yet are listed in `failures`, and what was mapped is kept. */
  budgetExceeded: boolean;
}

/** ConstructConnect assigns these; a public source never provides them. */
const CC_ASSIGNED = ['ccpiProjectId', 'projectId', 'projectUrl', 'projectUpdates', 'materialDemand', 'documentAcqAvailabilityName', 'documentAcqAvailabilityId'] as const;

export function systemPrompt(source: PublicSource, ctx: Pick<MapperContext, 'schema' | 'skill' | 'examples'>): string {
  const skill = ctx.skill.textFor(source.kind, source.stateCode);
  const examples = ctx.examples
    .map((e) => `Example "${e.name}"\nInput record:\n${JSON.stringify(e.input)}\nOutput project:\n${JSON.stringify(e.output)}`)
    .join('\n\n');
  return `You convert records from public construction data sources into project JSON in the ConstructConnect Project Intelligence format ("CcpiProject"), for VCC Construction, a general contractor looking for early construction leads.

How to answer:
1. Answer with ONLY a JSON array: one object per input record, in the same order as the records. No prose, no code fences.
2. Use only what the record states. If the record does not state a field, use null (or [] for a list). Never guess, never invent.
3. Dates are YYYY-MM-DD. listDate is the record's date.
4. address is a list with one object (AddressLine1, City, StateProvince as two letters, PostalCode), or [] when the record has no address.
5. These fields are assigned by ConstructConnect and must be null: ${CC_ASSIGNED.join(', ')}. documentCount and addendaCount are 0.
6. details is a list of { "Type": "Scope" | "Notes", "Details": text }. Put the work description in Scope. Put the source link, the permit number and the parcel in Notes.
7. ownership is one of: ${ctx.schema.ownership.join(' | ')}. contractType is one of: ${ctx.schema.contractType.join(' | ')} (use "None Specified" when the record does not say).
8. categories[].Name is a building use such as Warehouse (Rank 1 = primary use). projectTypes[].projectTypeName is a project type such as New Construction.

Fields of a project:
${ctx.schema.fieldGuide}

VCC rules for this source (from the skill file):
${skill || '(none)'}
${examples ? `\n${examples}\n` : ''}`;
}

const recordForPrompt = (r: RawRecord, index: number) => ({ index, ...r });

function userPrompt(source: PublicSource, records: RawRecord[]): string {
  return `Source: ${source.name} (${source.sourceType}; kind ${source.kind}; area ${source.area ?? source.stateCode}).\nConvert these ${records.length} record(s). Answer with a JSON array of ${records.length} project(s) in the same order.\n\n${JSON.stringify({ records: records.map(recordForPrompt) })}`;
}

function parseJsonArray(text: string): unknown[] {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = trimmed.indexOf('[');
  const end = trimmed.lastIndexOf(']');
  if (start < 0 || end < start) throw new Error('the answer has no JSON array');
  const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
  if (!Array.isArray(parsed)) throw new Error('the answer is not a JSON array');
  return parsed;
}

/** Fixes what is not up to the model: ConstructConnect-assigned fields, counts, the source link, and the stable dedupe key. */
export function normalizeProject(raw: unknown, record: RawRecord, source: PublicSource, nonNullable: ReadonlySet<string> = new Set()): CcpiProject {
  const p: Record<string, unknown> = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
  // A property the schema does not allow to be null (the expandable sections, for example) is left out when the model answers null.
  for (const name of nonNullable) if (p[name] === null) delete p[name];
  for (const f of CC_ASSIGNED) p[f] = null;
  p.documentCount = Number.isInteger(p.documentCount) ? p.documentCount : 0;
  p.addendaCount = Number.isInteger(p.addendaCount) ? p.addendaCount : 0;
  if (!Array.isArray(p.details)) p.details = [];
  const details = p.details as { Type?: string; Details?: string }[];
  const notes = details.find((d) => d?.Type === 'Notes');
  const link = `Source: ${source.name} (item ${record.id}). Source link: ${record.url}`;
  if (!notes) details.push({ Type: 'Notes', Details: link });
  else if (record.url && !String(notes.Details ?? '').includes(record.url)) notes.Details = `${notes.Details ?? ''} ${link}`.trim();
  // The owner the source states goes into projectRoles, where the rules read it (owner_name, then the client match), whatever
  // the skill file says. An Owner role that Claude already wrote is kept. The source field can be a contact or applicant rather
  // than the owner (a permit's "Contact"), so this is the source's word, not a verified owner.
  const owner = record.owner.trim();
  if (owner) {
    const roles = Array.isArray(p.projectRoles) ? (p.projectRoles as Record<string, unknown>[]) : [];
    if (!roles.some((r) => /owner/i.test(String(r?.roleName ?? '')))) p.projectRoles = [...roles, { roleName: 'Owner', companyName: owner }];
  }
  // The key comes from the raw record, which is the same every run; Claude's wording of the title is not.
  const key = leadKey({ street: record.street, city: record.city, state: record.state, title: record.title });
  if (key) p.dedupeKey = key.dedupeKey;
  return p as CcpiProject;
}

/** Sends the records to Claude in batches and returns valid projects and per-record failures. */
export async function mapRecords(source: PublicSource, records: RawRecord[], ctx: MapperContext, budget: TokenBudget): Promise<MapResult> {
  const log = methodLogger(ctx.log, 'Mapper', 'mapRecords');
  const result: MapResult = { projects: [], failures: [], budgetExceeded: false };
  const system = systemPrompt(source, ctx);

  const ask = async (model: string, messages: { role: 'user' | 'assistant'; content: string }[], size: number) => {
    if (budget.used >= budget.limit) throw new TokenBudgetExceeded(budget.limit, budget.used);
    return ctx.tracer.span('llm.call', { source: source.name, model, records: size }, async (set) => {
      const res = await ctx.llm.complete({ model, system, messages, maxTokens: ctx.maxOutputTokens });
      budget.add(res.inputTokens, res.outputTokens);
      set({ tokensIn: res.inputTokens, tokensOut: res.outputTokens });
      log.debug({ source: source.name, model: res.model, records: size, tokensIn: res.inputTokens, tokensOut: res.outputTokens, tokensUsed: budget.used }, 'Claude answered');
      return res.text;
    });
  };

  /** Checks an answer: valid projects, and the records that need another try with the reason. */
  const check = (answer: string, batch: RawRecord[]) => {
    const ok: { record: RawRecord; project: CcpiProject }[] = [];
    const bad: { record: RawRecord; error: string; answer: unknown }[] = [];
    let items: unknown[];
    try {
      items = parseJsonArray(answer);
      if (items.length !== batch.length) throw new Error(`expected ${batch.length} project(s), the answer has ${items.length}`);
    } catch (err) {
      const error = `${err instanceof Error ? err.message : String(err)}`;
      return { ok, bad: batch.map((record) => ({ record, error, answer: null })) };
    }
    batch.forEach((record, i) => {
      const project = normalizeProject(items[i], record, source, ctx.schema.nonNullable);
      const v = ctx.schema.validate(project);
      if (v.ok) ok.push({ record, project });
      else bad.push({ record, error: v.errors.join('; '), answer: items[i] });
    });
    return { ok, bad };
  };

  /** The token cap ended the source: everything not mapped yet becomes a failure, what is mapped stays. */
  const abort = (err: TokenBudgetExceeded, pending: RawRecord[]) => {
    result.budgetExceeded = true;
    for (const record of pending) result.failures.push({ record, error: err.message });
  };

  for (let i = 0; i < records.length; i += ctx.batchSize) {
    const batch = records.slice(i, i + ctx.batchSize);
    const rest = records.slice(i + ctx.batchSize);
    let answer: string;
    try {
      answer = await ask(ctx.models.default, [{ role: 'user', content: userPrompt(source, batch) }], batch.length);
    } catch (err) {
      if (err instanceof TokenBudgetExceeded) return abort(err, [...batch, ...rest]), result;
      throw err;
    }
    const { ok, bad } = check(answer, batch);
    result.projects.push(...ok);
    if (bad.length === 0) continue;

    // One retry: the invalid records only, the errors in the prompt, the larger model.
    log.warn({ source: source.name, invalid: bad.length, errors: bad.map((b) => b.error.slice(0, 200)) }, 'Answer failed validation: retrying once with the errors and the larger model');
    const retryRecords = bad.map((b) => b.record);
    const feedback = bad.map((b, n) => `Record ${n} was not valid: ${b.error}`).join('\n');
    let retry: string;
    try {
      retry = await ask(
        ctx.models.escalate,
        [
          { role: 'user', content: userPrompt(source, retryRecords) },
          { role: 'assistant', content: JSON.stringify(bad.map((b) => b.answer)) },
          { role: 'user', content: `${feedback}\nFix these problems and answer again with the JSON array of ${retryRecords.length} project(s), in the same order.\n\n${JSON.stringify({ records: retryRecords.map(recordForPrompt) })}` },
        ],
        retryRecords.length,
      );
    } catch (err) {
      if (err instanceof TokenBudgetExceeded) return abort(err, [...retryRecords, ...rest]), result;
      throw err;
    }
    const again = check(retry, retryRecords);
    result.projects.push(...again.ok);
    for (const b of again.bad) result.failures.push({ record: b.record, error: `validation failed after one retry: ${b.error}` });
  }
  return result;
}
