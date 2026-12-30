import {
  CalculatedFieldEntity,
  OfficeLocationEntity,
  ProjectTypeMappingEntity,
  QualificationRuleEntity,
  RuleSettingEntity,
  ScoringRuleEntity,
  TerritoryStateEntity,
  createDataSource,
  createLogger,
  type CcpiProject,
} from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import { describe, expect, it } from 'vitest';
import { RuleEvaluationError, RuleSetError, evaluateProject, loadRuleSet, normalizeClientName, selectEffective, type EvaluationInput } from '../src/index.js';

const log = createLogger('test', 'silent');
const NOW = new Date('2026-12-14T12:00:00Z');

/** Missouri project that passes every screen; scores depend on the facts given. */
const BASE: CcpiProject = {
  projectId: 1,
  ccpiProjectId: 333_444,
  title: 'Test project',
  projectValue: 25_000_000,
  projectStatus: 'Bidding',
  ownership: 'Private',
  contractType: 'Negotiated GC/CM',
  stage: 'Design',
  categories: [{ Name: 'Retail', Rank: 1 }],
  address: [{ AddressLine1: '1 Main St', City: 'Kansas City', StateProvince: 'MO', PostalCode: '64105' }],
  location: { latitude: 39.0997, longitude: -94.5786 },
};
/** Facts that make BASE a Tier 1 retail project near an office, so only the fact under test changes the outcome. */
const NEAR_RETAIL = { market_sub_sectors: ['Strip Center & Malls'], market_sectors: ['Retail'], project_tier: 1, distance_miles: 5 };

async function setup(): Promise<DataSource> {
  return createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log);
}
async function evaluate(ds: DataSource, project: CcpiProject, facts: Record<string, unknown> = {}, extra: Partial<EvaluationInput> = {}) {
  const ruleSet = await loadRuleSet(ds, log, NOW);
  return evaluateProject(ruleSet, { project, source: 'cc', sourceSeenAt: NOW, now: NOW, facts: { ...NEAR_RETAIL, ...facts }, ...extra }, log);
}

describe('loadRuleSet', () => {
  it('loads db/rules_data.sql and validates every expression and reference', async () => {
    const rs = await loadRuleSet(await setup(), log, NOW);
    expect(rs.fields).toHaveLength(33);
    expect(rs.scoringRules).toHaveLength(43);
    expect(rs.preScoreRules).toHaveLength(13);
    expect(rs.gateRules.map((r) => r.name)).toEqual(['p1_lead_score_below_min', 'p1_confidence_below_min', 'p1_push']);
    expect(rs.settingKeysUsed).toContain('min_lead_score');
    expect(rs.fields.map((f) => f.executionOrder)).toEqual([...rs.fields.map((f) => f.executionOrder)].sort((a, b) => a - b));
  });

  it('uses the highest effective version and skips inactive or expired rows', () => {
    const row = (version: number, active = true, effectiveFrom: string | null = null, effectiveTo: string | null = null) => ({ id: 1, version, active, effectiveFrom, effectiveTo });
    expect(selectEffective([row(1), row(2)], (r) => r.id, '2026-12-14')[0]!.version).toBe(2);
    expect(selectEffective([row(1), row(2, false)], (r) => r.id, '2026-12-14')[0]!.version).toBe(1);
    expect(selectEffective([row(1), row(2, true, '2027-01-01')], (r) => r.id, '2026-12-14')[0]!.version).toBe(1);
    expect(selectEffective([row(1, true, null, '2026-12-01')], (r) => r.id, '2026-12-14')).toHaveLength(0);
  });

  it('rejects an expression that does not compile', async () => {
    const ds = await setup();
    await ds.getRepository(ScoringRuleEntity).update({ name: 's2_size_unknown' }, { criteria: 'project.projectValue ==' });
    await expect(loadRuleSet(ds, log, NOW)).rejects.toThrow(RuleSetError);
  });

  it('rejects a criteria that reads a missing setting or an unknown derived field', async () => {
    const ds = await setup();
    await ds.getRepository(ScoringRuleEntity).update({ name: 's2_size_unknown' }, { criteria: 'project.projectValue < settings.no_such_setting' });
    await expect(loadRuleSet(ds, log, NOW)).rejects.toThrow(/no_such_setting/);
    await ds.getRepository(ScoringRuleEntity).update({ name: 's2_size_unknown' }, { criteria: 'derived.no_such_field == 1' });
    await expect(loadRuleSet(ds, log, NOW)).rejects.toThrow(/derived.no_such_field is not a calculated_field/);
  });

  it('rejects a rule that reads scores before scoring, and a formula that reads a later field', async () => {
    const ds = await setup();
    await ds.getRepository(QualificationRuleEntity).update({ name: 's1_direct_federal' }, { criteria: 'derived.lead_score > 0' });
    await expect(loadRuleSet(ds, log, NOW)).rejects.toThrow(/only available after scoring/);
    const ds2 = await setup();
    await ds2.getRepository(CalculatedFieldEntity).update({ name: 'state_code' }, { expression: 'derived.is_multi_family' });
    await expect(loadRuleSet(ds2, log, NOW)).rejects.toThrow(/calculated later/);
  });

  it('tells you to run rules_data.sql when the rules tables are empty', async () => {
    const ds = await setup();
    await ds.query('DELETE FROM qualification_rule');
    await expect(loadRuleSet(ds, log, NOW)).rejects.toThrow(/run db\/rules_data.sql/);
  });

  it('rejects a rule set without score gates', async () => {
    const ds = await setup();
    await ds.getRepository(QualificationRuleEntity).update({ ruleGroup: 'score_gate' }, { active: false });
    await expect(loadRuleSet(ds, log, NOW)).rejects.toThrow(/no effective score_gate/);
  });
});

describe('evaluateProject: qualification rules', () => {
  const cases: [string, CcpiProject, Record<string, unknown>, string, string, string][] = [
    // [label, project, facts, expected rule, action, outcome]
    ['state not enabled', { ...BASE, address: [{ StateProvince: 'TX' }] }, {}, 'f3_state_not_enabled', 'exclude', 'stop'],
    ['no address', { ...BASE, address: [] }, {}, 'f3_state_not_enabled', 'exclude', 'stop'],
    ['excluded work type', { ...BASE, categories: [{ Name: 'single-family HOMES' }] }, {}, 'f3_excluded_work_type', 'exclude', 'stop'],
    ['canceled', { ...BASE, projectStatus: 'Canceled' }, {}, 'f3_inactive_status', 'exclude', 'stop'],
    ['suppliers only', BASE, { seeks_suppliers_only: true }, 'f3_suppliers_or_vendors_only', 'exclude', 'stop'],
    ['below $2M', { ...BASE, projectValue: 1_500_000 }, {}, 'f3_below_min_construction_value', 'exclude', 'stop'],
    ['general market news', BASE, { is_general_market_news: true }, 'f5_no_named_project', 'exclude', 'stop'],
    ['GC selected', BASE, { gc_selected: true }, 's1_gc_selected', 'keep', 'stop'],
    ['direct federal', { ...BASE, ownership: 'Public - Federal' }, {}, 's1_direct_federal', 'keep', 'stop'],
    ['anchor', { ...BASE, projectValue: 1_500_000_000 }, { market_sub_sectors: ['Data Centers'] }, 's1_anchor_only', 'keep', 'stop'],
    ['no build intent', BASE, { item_type: 'land sale', build_intent: false }, 's1_no_build_intent', 'keep', 'stop'],
    ['needs recheck', BASE, { days_since_confirmed: 31 }, 's1_needs_recheck', 'keep', 'stop'],
    ['lead score below 75', { ...BASE, stage: 'Bidding', contractType: 'Open GC Bidding' }, { project_tier: 3 }, 'p1_lead_score_below_min', 'keep', 'stop'],
    ['confidence below 75', BASE, { client_relationship: 'active', independent_sources_agreeing: 0, conflict_level: 'major' }, 'p1_confidence_below_min', 'keep', 'research'],
    ['qualified', BASE, { client_relationship: 'active' }, 'p1_push', 'keep', 'push'],
  ];
  it.each(cases)('%s -> %s', async (_label, project, facts, rule, action, outcome) => {
    const r = await evaluate(await setup(), project, facts);
    expect(r.decision).toMatchObject({ ruleName: rule, action, outcome });
  });

  it('lets an existing client through the size check', async () => {
    const r = await evaluate(await setup(), { ...BASE, projectValue: 1_500_000 }, { client_relationship: 'past' });
    expect(r.decision.ruleName).not.toBe('f3_below_min_construction_value');
  });

  it('records non-stopping matches as flags and keeps evaluating', async () => {
    const ds = await setup();
    const unknown = await evaluate(ds, { ...BASE, projectValue: null });
    expect(unknown.flags).toContain('f4_value_or_type_unknown');
    const early = await evaluate(ds, BASE, { item_type: 'Zoning Case', names_specific_site: true, client_relationship: 'active' });
    expect(early.flags).toEqual(['f5_early_stage_named_item']);
    expect(early.decision.ruleName).toBe('p1_push');
  });

  it('stops at the first matching rule in execution order', async () => {
    const r = await evaluate(await setup(), { ...BASE, address: [{ StateProvince: 'TX' }], projectStatus: 'Canceled' });
    expect(r.decision.ruleName).toBe('f3_state_not_enabled');
    expect(r.runs.filter((x) => x.ruleKind === 'qualification_rule').map((x) => x.ruleName)).toEqual(['f3_state_not_enabled']);
  });
});

describe('evaluateProject: territory by source', () => {
  const inState = (state: string): CcpiProject => ({ ...BASE, address: [{ AddressLine1: '1 Main St', City: 'X', StateProvince: state }] });
  const ruleOf = async (ds: DataSource, project: CcpiProject, source: 'cc' | 'public') =>
    (await evaluate(ds, project, {}, { source })).decision.ruleName;

  it("a 'cc,public' state is enabled for a ConstructConnect project and for a public project", async () => {
    const ds = await setup();
    expect(await ruleOf(ds, inState('MO'), 'cc')).not.toBe('f3_state_not_enabled');
    expect(await ruleOf(ds, inState('MO'), 'public')).not.toBe('f3_state_not_enabled');
  });

  it("a 'cc' row enables the state only for ConstructConnect, a 'public' row only for public sources", async () => {
    const ds = await setup();
    const states = ds.getRepository(TerritoryStateEntity);
    await states.update({ stateCode: 'AR' }, { source: 'cc' });
    await states.update({ stateCode: 'TN' }, { source: 'public' });
    expect(await ruleOf(ds, inState('AR'), 'cc')).not.toBe('f3_state_not_enabled');
    expect(await ruleOf(ds, inState('AR'), 'public')).toBe('f3_state_not_enabled');
    expect(await ruleOf(ds, inState('TN'), 'cc')).toBe('f3_state_not_enabled');
    expect(await ruleOf(ds, inState('TN'), 'public')).not.toBe('f3_state_not_enabled');
  });

  it('a state that is not enabled (TX) is outside the territory for both sources', async () => {
    const ds = await setup();
    expect(await ruleOf(ds, inState('TX'), 'cc')).toBe('f3_state_not_enabled');
    expect(await ruleOf(ds, inState('TX'), 'public')).toBe('f3_state_not_enabled');
  });

  it('records the states used for the project\'s source in the audit lookups', async () => {
    const ds = await setup();
    await ds.getRepository(TerritoryStateEntity).update({ stateCode: 'AR' }, { source: 'cc' });
    const states = async (source: 'cc' | 'public') => [...((await evaluate(ds, BASE, {}, { source })).lookupValues.enabled_states as string[])].sort();
    expect(await states('public')).toEqual(['MO', 'TN']);
    expect(await states('cc')).toEqual(['AR', 'MO', 'TN']);
  });
});

describe('evaluateProject: scoring', () => {
  it('reproduces the PDF example: Tier 1, design no GC, sweet spot, active client = 90 of 90 within 250 miles', async () => {
    const r = await evaluate(await setup(), BASE, { client_relationship: 'active' });
    expect(r.factorPoints).toMatchObject({ project_type: 25, stage_timing: 20, size: 15, client_relationship: 20, distance: 10 });
    expect(r.leadScore).toBe(100);
  });

  it('PDF example at 900 miles: 81 of 90 = 90', async () => {
    const r = await evaluate(await setup(), BASE, { client_relationship: 'active', distance_miles: 900 });
    expect(r.factorPoints.distance).toBe(1);
    expect(r.leadScore).toBe(90);
  });

  it('takes the highest stage rule (MAX) and adds key facts (SUM)', async () => {
    const r = await evaluate(await setup(), BASE, { owner_name: 'Acme' });
    expect(r.factorPoints.stage_timing).toBe(20); // design 20 and negotiated 14 both match
    expect(r.factorPoints.key_facts).toBe(15); // owner, address, type, value, stage
    expect(r.confidenceScore).toBe(25 + 10 + 20 + 15 + 10);
  });

  it('gives unknown values modest points', async () => {
    const r = await evaluate(await setup(), { ...BASE, projectValue: null, stage: null, contractType: null }, { project_tier: null });
    expect(r.factorPoints).toMatchObject({ project_type: 8, size: 6, stage_timing: 6 });
  });
});

describe('evaluateProject: engine facts', () => {
  it('maps categories, picks the tier, finds the owner and the nearest office', async () => {
    const ds = await setup();
    await ds.getRepository(ProjectTypeMappingEntity).insert({ source: 'cc', sourceValue: 'Retail', marketSector: 'Retail', marketSubSector: 'Strip Center & Malls' });
    await ds.getRepository(OfficeLocationEntity).update({ officeName: 'Kansas City, MO' }, { latitude: 39.1031, longitude: -94.5844 });
    const project = { ...BASE, projectRoles: [{ roleName: 'Owner', companyName: 'Acme Holdings' }] };
    const ruleSet = await loadRuleSet(ds, log, NOW);
    const r = evaluateProject(ruleSet, { project, source: 'cc', sourceSeenAt: new Date('2026-12-10T00:00:00Z'), now: NOW }, log);
    expect(r.derived).toMatchObject({
      state_code: 'MO',
      work_types: ['Retail'],
      market_sub_sectors: ['Strip Center & Malls'],
      market_sectors: ['Retail'],
      project_tier: 1,
      owner_name: 'Acme Holdings',
      client_relationship: 'none',
      days_since_confirmed: 4,
      best_source_type: 'ConstructConnect',
    });
    expect(r.derived.distance_miles).toBeLessThan(1);
    expect(r.lookupValues).toMatchObject({ enabled_states: ['MO', 'AR', 'TN'], nearest_office: { office: 'Kansas City, MO' } });
  });

  it('uses the mixed use tier and the sector default', async () => {
    const ds = await setup();
    expect((await evaluate(ds, BASE, { project_tier: undefined, market_sub_sectors: ['Mixed Use - Retail Dominant'], market_sectors: [] })).derived.project_tier).toBe(1);
    const r = evaluateProject(await loadRuleSet(ds, log, NOW), { project: BASE, source: 'cc', now: NOW, facts: { market_sub_sectors: [], market_sectors: ['Healthcare'] } }, log);
    expect(r.derived.project_tier).toBe(3);
  });
});

describe('evaluateProject: audit data', () => {
  it('returns one run per calculated field and scoring rule, and each qualification rule up to the decision', async () => {
    const r = await evaluate(await setup(), BASE, { client_relationship: 'active' });
    expect(r.runs.filter((x) => x.ruleKind === 'calculated_field')).toHaveLength(33);
    expect(r.runs.filter((x) => x.ruleKind === 'scoring_rule')).toHaveLength(43);
    expect(r.runs.filter((x) => x.ruleKind === 'qualification_rule')).toHaveLength(16);
    const size = r.runs.find((x) => x.ruleName === 's2_size_commercial_in_sweet_spot')!;
    expect(size).toMatchObject({ matched: true, result: 15 });
    expect(size.inputs).toMatchObject({ 'project.projectValue': 25_000_000, 'derived.is_multi_family': false });
    expect(r.runs.find((x) => x.ruleName === 'client_relationship')!.inputs).toEqual({ value_source: 'engine', from: 'override' });
    expect(r.settingsUsed.min_lead_score).toEqual({ version: 1, value: 75 });
  });

  it('throws RuleEvaluationError naming the rule when an expression fails at run time', async () => {
    const ds = await setup();
    await ds.getRepository(ScoringRuleEntity).update({ name: 's2_size_unknown' }, { criteria: 'project.title|noSuchTransform' });
    await expect(evaluate(ds, BASE)).rejects.toThrow(RuleEvaluationError);
    await expect(evaluate(ds, BASE)).rejects.toThrow(/s2_size_unknown/);
  });

  it('reads changed settings on the next load', async () => {
    const ds = await setup();
    await ds.getRepository(RuleSettingEntity).update({ settingKey: 'min_construction_value' }, { value: 30_000_000 });
    const r = await evaluate(ds, BASE);
    expect(r.decision.ruleName).toBe('f3_below_min_construction_value');
  });
});

describe('client relationship (match against the client_list setting)', () => {
  // Made-up names only: real client names never go into a committed file.
  const owned = (companyName: string): CcpiProject => ({ ...BASE, projectRoles: [{ roleName: 'Owner', companyName }] }) as CcpiProject;
  async function withList(list: unknown = [
    { name: 'Example Active Developers, LLC', type: 'active' },
    { name: 'Example Past Holdings Inc.', type: 'past' },
    { name: 'Example Partner Group', type: 'known_partner' },
  ]) {
    const ds = await setup();
    await ds.getRepository(RuleSettingEntity).insert({
      settingKey: 'client_list', version: 1, value: list as object, valueType: 'list', description: 'test', active: true,
      effectiveFrom: null, effectiveTo: null, createdBy: 'test', createdAt: new Date(),
    });
    return ds;
  }

  it('normalizes names: case, punctuation, accents, "&" and company suffixes', () => {
    expect(normalizeClientName('Example Active Developers, LLC')).toBe('example active developers');
    expect(normalizeClientName('  EXAMPLE   active developers L.L.C. ')).toBe('example active developers');
    expect(normalizeClientName('Smith & Sons, Inc.')).toBe('smith and sons');
    expect(normalizeClientName('Café Brüne Corp')).toBe('cafe brune');
    expect(normalizeClientName('LLC')).toBe('llc');
    expect(normalizeClientName('')).toBe('');
  });

  it('gives the listed type and points when the owner matches, however the name is written', async () => {
    const ds = await withList();
    for (const [owner, type, points] of [
      ['example active developers llc', 'active', 20],
      ['EXAMPLE ACTIVE DEVELOPERS', 'active', 20],
      ['Example Past Holdings, Inc', 'past', 15],
      ['Example Partner Group LLC', 'known_partner', 8],
    ] as const) {
      const r = await evaluate(ds, owned(owner));
      expect(r.derived.client_relationship, owner).toBe(type);
      expect(r.factorPoints.client_relationship, owner).toBe(points);
    }
  });

  it('records only the type and the similarity in the audit, not the owner name', async () => {
    const r = await evaluate(await withList(), owned('Example Active Developers LLC'));
    expect(r.lookupValues.client_match).toEqual({ clientType: 'active', similarity: 1 });
    expect(JSON.stringify(r.lookupValues)).not.toMatch(/example active/i);
  });

  describe('type from latestWonTime, and name similarity', () => {
    // NOW is 2026-12-14, so "within 5 years" means a win on or after 2021-12-14.
    const entry = (name: string, latestWonTime: string, address = '1 Example Street, Example City, TN 00000') => ({ name, address, latestWonTime });
    async function withSettings(list: unknown, extra: Record<string, number> = {}) {
      const ds = await withList(list);
      for (const [settingKey, value] of Object.entries(extra)) {
        await ds.getRepository(RuleSettingEntity).insert({
          settingKey, version: 2, value: value as unknown as object, valueType: 'number', description: 'test (the seed holds version 1)', active: true,
          effectiveFrom: null, effectiveTo: null, createdBy: 'test', createdAt: new Date(),
        });
      }
      return ds;
    }
    const clientOf = async (ds: DataSource, owner: string) => (await evaluate(ds, owned(owner))).derived.client_relationship;

    it('is "active" within 5 years of the latest win and "past" after that, at the day', async () => {
      const ds = await withList([
        entry('Example Edge Builders', '12/14/2021'),
        entry('Example Late Builders', '12/13/2021'),
        entry('Example Future Builders', '12/23/2026'),
        entry('Example Iso Builders', '2024-01-15'),
        entry('Example Old Builders', '3/5/2015'),
      ]);
      expect(await clientOf(ds, 'Example Edge Builders')).toBe('active');
      expect(await clientOf(ds, 'Example Late Builders')).toBe('past');
      expect(await clientOf(ds, 'Example Future Builders')).toBe('active');
      expect(await clientOf(ds, 'Example Iso Builders')).toBe('active');
      expect(await clientOf(ds, 'Example Old Builders')).toBe('past');
    });

    it('skips an entry whose date cannot be read, and keeps an explicit type over the date', async () => {
      const ds = await withList([entry('Example Broken Builders', 'sometime'), { ...entry('Example Typed Builders', '3/5/2015'), type: 'known_partner' }]);
      expect(await clientOf(ds, 'Example Broken Builders')).toBe('none');
      expect(await clientOf(ds, 'Example Typed Builders')).toBe('known_partner');
    });

    it('matches a name that is close but not equal, and not one that differs', async () => {
      const ds = await withList([entry('Example Active Developers', '1/10/2026')]);
      for (const owner of ['Example Active Developers LLC', 'Example Active Developer', 'Exampel Active Developers']) {
        expect(await clientOf(ds, owner), owner).toBe('active');
      }
      for (const owner of ['Example Active Holdings', 'Another Developers Group', 'Example']) {
        expect(await clientOf(ds, owner), owner).toBe('none');
      }
    });

    it('uses the first entry of a client listed more than once and ignores the address', async () => {
      const first = entry('Example Repeat Builders', '1/10/2020', '1 First Street, Example City, TN 00000');
      const second = entry('Example Repeat Builders LLC', '1/10/2026', '2 Second Street, Other City, OH 11111');
      expect(await clientOf(await withList([first, second]), 'Example Repeat Builders')).toBe('past');
      expect(await clientOf(await withList([second, first]), 'Example Repeat Builders')).toBe('active');
    });

    it('picks the closest of two listed names', async () => {
      const ds = await withList([entry('Example Harbor Group', '1/10/2020'), entry('Example Harbour Group', '1/10/2026')]);
      expect(await clientOf(ds, 'Example Harbour Group LLC')).toBe('active');
      expect(await clientOf(ds, 'Example Harbor Group Inc')).toBe('past');
    });

    it('reads client_active_years and client_match_threshold from the settings', async () => {
      const list = [entry('Example Active Developers', '6/1/2024')];
      expect(await clientOf(await withSettings(list, { client_active_years: 1 }), 'Example Active Developers')).toBe('past');
      expect(await clientOf(await withSettings(list, { client_match_threshold: 1 }), 'Example Active Developer')).toBe('none');
      expect(await clientOf(await withSettings(list, { client_match_threshold: 1 }), 'Example Active Developers LLC')).toBe('active');
    });

    it('records the similarity of a close match in the audit', async () => {
      const r = await evaluate(await withList([entry('Example Active Developers', '1/10/2026')]), owned('Example Active Developer'));
      expect(r.lookupValues.client_match).toMatchObject({ clientType: 'active' });
      expect((r.lookupValues.client_match as { similarity: number }).similarity).toBeGreaterThanOrEqual(0.85);
      expect((r.lookupValues.client_match as { similarity: number }).similarity).toBeLessThan(1);
    });
  });

  it('is "none" (0 points) when the owner is not listed, missing or blank', async () => {
    const ds = await withList();
    for (const project of [owned('Somebody Else Construction LLC'), BASE, owned('   ')]) {
      const r = await evaluate(ds, project);
      expect(r.derived.client_relationship).toBe('none');
      expect(r.factorPoints.client_relationship).toBe(0);
    }
  });

  it('is "none" when there is no client_list setting, or it is empty or malformed', async () => {
    expect((await evaluate(await setup(), owned('Example Active Developers LLC'))).derived.client_relationship).toBe('none');
    for (const bad of [[], 'not a list', [{ name: 'Example Active Developers' }], [{ name: 'Example Active Developers', type: 'vip' }], [null, 3]]) {
      const r = await evaluate(await withList(bad), owned('Example Active Developers LLC'));
      expect(r.derived.client_relationship, JSON.stringify(bad)).toBe('none');
    }
  });

  it('keeps a value passed by the caller over the list (local mock scenarios depend on this)', async () => {
    const r = await evaluate(await withList(), owned('Example Active Developers LLC'), { client_relationship: 'past' });
    expect(r.derived.client_relationship).toBe('past');
  });
});
