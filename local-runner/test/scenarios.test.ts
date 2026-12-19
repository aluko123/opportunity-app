import { LeadEntity, PayloadEntity, RuleEvaluationEntity, createDataSource, createLogger } from '@opportunity-app/shared';
import { processLead } from 'process-lead-function';
import { describe, expect, it } from 'vitest';
import { SCENARIOS, buildRecord, mockFactsFor } from '../mock/mock-data.js';
import { MOCK_RULES_SEED_PATH } from '../src/runLocal.js';

const log = createLogger('test', 'silent');

describe('mock scenarios cover the rules', () => {
  it('each scenario ends with the rule and lead status it was built for', async () => {
    const ds = await createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log, { extraSqlFiles: [MOCK_RULES_SEED_PATH] });
    const now = new Date();
    await ds.getRepository(PayloadEntity).insert({
      id: 1, payload: { totalRowCount: 0, rowsReturned: 0, results: [] }, source: 'cc', status: 'Published',
      creationDate: now, lastUpdateDate: now, batchStartTime: now, batchEndTime: now,
    } as never);
    const got: Record<string, { rule: string; status: string }> = {};
    for (const [i, scenario] of SCENARIOS.entries()) {
      const rec = buildRecord(i);
      const project = { ...rec.project, projectRoles: rec.expanded.projectRoles };
      await processLead(ds, { payloadId: 1, project }, log, { facts: (p) => mockFactsFor(p.ccpiProjectId) });
      const lead = await ds.getRepository(LeadEntity).findOneByOrFail({ ccpiProjectId: project.ccpiProjectId as number });
      const ev = await ds.getRepository(RuleEvaluationEntity).findOneByOrFail({ id: lead.ruleDecisionId! });
      got[scenario.name] = { rule: await ruleName(ds, ev.decisionRuleId!), status: lead.status };
    }
    for (const s of SCENARIOS.filter((x) => x.name !== 'random')) {
      expect(got[s.name], s.name).toEqual(s.expect);
    }
    // lead.nearest_office holds the office the rules found (audit lookup), and is set for some scenario.
    const leads = await ds.getRepository(LeadEntity).find();
    let withOffice = 0;
    for (const l of leads) {
      const ev = await ds.getRepository(RuleEvaluationEntity).findOneByOrFail({ id: l.ruleDecisionId! });
      const office = (ev.lookupValues as { nearest_office?: { office: string } } | null)?.nearest_office?.office ?? null;
      expect(l.nearestOffice, `lead ${l.ccpiProjectId}`).toBe(office);
      if (office) withOffice++;
    }
    expect(withOffice).toBeGreaterThan(0);
    // Every qualification rule is reached by at least one scenario (as decision or flag).
    const decided = new Set(Object.values(got).map((g) => g.rule));
    const flagged = new Set((await ds.getRepository(RuleEvaluationEntity).find()).flatMap((e) => e.flags ?? []));
    const all = (await ds.query(`SELECT name FROM qualification_rule WHERE active`)) as { name: string }[];
    expect(all.filter((r) => !decided.has(r.name) && !flagged.has(r.name)).map((r) => r.name)).toEqual([]);
  });
});

async function ruleName(ds: Awaited<ReturnType<typeof createDataSource>>, id: number): Promise<string> {
  const [row] = (await ds.query(`SELECT name FROM qualification_rule WHERE id = $1`, [id])) as { name: string }[];
  return row!.name;
}
