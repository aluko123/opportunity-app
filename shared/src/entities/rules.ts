import { EntitySchema } from 'typeorm';

// Rules engine configuration tables (db/schema.sql, data in db/rules_data.sql). Read-only for the app.
// Keep in sync with db/schema.sql; TypeORM never changes the tables (synchronize is off).

/** Columns shared by the versioned tables. */
interface Versioned {
  version: number;
  active: boolean;
  effectiveFrom: string | null; // date columns are YYYY-MM-DD strings
  effectiveTo: string | null;
  createdBy: string | null;
  createdAt: Date;
}
const versionedColumns = {
  version: { type: 'integer' as const, primary: true },
  active: { type: 'boolean' as const },
  effectiveFrom: { name: 'effective_from', type: 'date' as const, nullable: true },
  effectiveTo: { name: 'effective_to', type: 'date' as const, nullable: true },
  createdBy: { name: 'created_by', type: 'text' as const, nullable: true },
  createdAt: { name: 'created_at', type: 'timestamptz' as const },
};

export interface TerritoryState {
  stateCode: string;
  /** 'cc', 'public' or 'cc,public' (both; ConstructConnect first). */
  source: 'cc' | 'public' | 'cc,public';
  enabled: boolean;
}

/** True when the territory row covers `source`: 'cc,public' covers both, otherwise the value must match. */
export function territoryCovers(rowSource: string, source: 'cc' | 'public'): boolean {
  return rowSource.split(',').some((s) => s.trim() === source);
}
export const TerritoryStateEntity = new EntitySchema<TerritoryState>({
  name: 'TerritoryState',
  tableName: 'territory_state',
  columns: {
    stateCode: { name: 'state_code', type: 'char', length: 2, primary: true },
    source: { type: 'text', primary: true },
    enabled: { type: 'boolean' },
  },
});

export interface OfficeLocation {
  id: number;
  officeName: string;
  city: string;
  stateCode: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  active: boolean;
}
export const OfficeLocationEntity = new EntitySchema<OfficeLocation>({
  name: 'OfficeLocation',
  tableName: 'office_location',
  columns: {
    id: { type: 'integer', primary: true },
    officeName: { name: 'office_name', type: 'text' },
    city: { type: 'text' },
    stateCode: { name: 'state_code', type: 'char', length: 2 },
    address: { type: 'text' },
    latitude: { type: 'double precision', nullable: true },
    longitude: { type: 'double precision', nullable: true },
    active: { type: 'boolean' },
  },
});

export interface RuleSetting extends Versioned {
  settingKey: string;
  value: unknown;
  valueType: 'number' | 'text' | 'list';
  description: string | null;
}
export const RuleSettingEntity = new EntitySchema<RuleSetting>({
  name: 'RuleSetting',
  tableName: 'rule_setting',
  columns: {
    settingKey: { name: 'setting_key', type: 'text', primary: true },
    value: { type: 'jsonb' },
    valueType: { name: 'value_type', type: 'text' },
    description: { type: 'text', nullable: true },
    ...versionedColumns,
  },
});

export interface ProjectTypeTier {
  marketSector: string;
  marketSubSector: string;
  tier: number;
  notes: string | null;
}
export const ProjectTypeTierEntity = new EntitySchema<ProjectTypeTier>({
  name: 'ProjectTypeTier',
  tableName: 'project_type_tier',
  columns: {
    marketSector: { name: 'market_sector', type: 'text', primary: true },
    marketSubSector: { name: 'market_sub_sector', type: 'text', primary: true },
    tier: { type: 'smallint' },
    notes: { type: 'text', nullable: true },
  },
});

export interface MarketSectorTier {
  marketSector: string;
  defaultTier: number;
}
export const MarketSectorTierEntity = new EntitySchema<MarketSectorTier>({
  name: 'MarketSectorTier',
  tableName: 'market_sector_tier',
  columns: {
    marketSector: { name: 'market_sector', type: 'text', primary: true },
    defaultTier: { name: 'default_tier', type: 'smallint' },
  },
});

export interface ProjectTypeMapping {
  source: 'cc' | 'public';
  sourceValue: string;
  marketSector: string;
  marketSubSector: string;
}
export const ProjectTypeMappingEntity = new EntitySchema<ProjectTypeMapping>({
  name: 'ProjectTypeMapping',
  tableName: 'project_type_mapping',
  columns: {
    source: { type: 'text', primary: true },
    sourceValue: { name: 'source_value', type: 'text', primary: true },
    marketSector: { name: 'market_sector', type: 'text' },
    marketSubSector: { name: 'market_sub_sector', type: 'text' },
  },
});

export interface CalculatedField extends Versioned {
  id: number;
  name: string;
  valueSource: 'formula' | 'engine' | 'ai';
  expression: string | null;
  defaultValue: unknown;
  evaluationPhase: 'before_rules' | 'after_scoring';
  executionOrder: number;
  description: string;
}
export const CalculatedFieldEntity = new EntitySchema<CalculatedField>({
  name: 'CalculatedField',
  tableName: 'calculated_field',
  columns: {
    id: { type: 'integer', primary: true },
    name: { type: 'text' },
    valueSource: { name: 'value_source', type: 'text' },
    expression: { type: 'text', nullable: true },
    defaultValue: { name: 'default_value', type: 'jsonb', nullable: true },
    evaluationPhase: { name: 'evaluation_phase', type: 'text' },
    executionOrder: { name: 'execution_order', type: 'integer' },
    description: { type: 'text' },
    ...versionedColumns,
  },
});

export interface ScoringFactor {
  code: string;
  scoreType: 'lead' | 'confidence';
  maxPoints: number;
  aggregation: 'max' | 'sum';
  displayOrder: number;
  description: string;
}
export const ScoringFactorEntity = new EntitySchema<ScoringFactor>({
  name: 'ScoringFactor',
  tableName: 'scoring_factor',
  columns: {
    code: { type: 'text', primary: true },
    scoreType: { name: 'score_type', type: 'text' },
    maxPoints: { name: 'max_points', type: 'integer' },
    aggregation: { type: 'text' },
    displayOrder: { name: 'display_order', type: 'integer' },
    description: { type: 'text' },
  },
});

export interface ScoringRule extends Versioned {
  id: number;
  name: string;
  stepCode: string;
  factorCode: string;
  criteria: string;
  points: number;
  description: string;
  executionOrder: number;
}
export const ScoringRuleEntity = new EntitySchema<ScoringRule>({
  name: 'ScoringRule',
  tableName: 'scoring_rule',
  columns: {
    id: { type: 'integer', primary: true },
    name: { type: 'text' },
    stepCode: { name: 'step_code', type: 'text' },
    factorCode: { name: 'factor_code', type: 'text' },
    criteria: { type: 'text' },
    points: { type: 'integer' },
    description: { type: 'text' },
    executionOrder: { name: 'execution_order', type: 'integer' },
    ...versionedColumns,
  },
});

export type RuleAction = 'exclude' | 'keep';
export type RuleOutcome = 'stop' | 'research' | 'early_stage' | 'push';
export type RuleGroup = 'quick_exclusion' | 'unknown_check' | 'early_stage' | 'hard_stop' | 'score_gate';

export interface QualificationRule extends Versioned {
  id: number;
  name: string;
  stepCode: string;
  ruleGroup: RuleGroup;
  criteria: string;
  action: RuleAction;
  outcome: RuleOutcome;
  stopOnMatch: boolean;
  reason: string;
  description: string;
  executionOrder: number;
}
export const QualificationRuleEntity = new EntitySchema<QualificationRule>({
  name: 'QualificationRule',
  tableName: 'qualification_rule',
  columns: {
    id: { type: 'integer', primary: true },
    name: { type: 'text' },
    stepCode: { name: 'step_code', type: 'text' },
    ruleGroup: { name: 'rule_group', type: 'text' },
    criteria: { type: 'text' },
    action: { type: 'text' },
    outcome: { type: 'text' },
    stopOnMatch: { name: 'stop_on_match', type: 'boolean' },
    reason: { type: 'text' },
    description: { type: 'text' },
    executionOrder: { name: 'execution_order', type: 'integer' },
    ...versionedColumns,
  },
});

export const RULE_CONFIG_ENTITIES = [
  TerritoryStateEntity,
  OfficeLocationEntity,
  RuleSettingEntity,
  ProjectTypeTierEntity,
  MarketSectorTierEntity,
  ProjectTypeMappingEntity,
  CalculatedFieldEntity,
  ScoringFactorEntity,
  ScoringRuleEntity,
  QualificationRuleEntity,
];
