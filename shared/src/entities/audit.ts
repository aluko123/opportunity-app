import { EntitySchema } from 'typeorm';
import type { RuleAction, RuleOutcome } from './rules.js';

// Rules audit tables (db/schema.sql). Written by processLead; rows are never updated.

export interface RuleEvaluation {
  id: number;
  leadId: number | null;
  payloadId: number;
  ccpiProjectId: number | null;
  source: 'cc' | 'public';
  transmissionId: string | null;
  trigger: 'new' | 'recheck' | 'manual';
  evaluationStatus: 'completed' | 'failed';
  action: RuleAction | null;
  outcome: RuleOutcome | null;
  reason: string | null;
  decisionRuleId: number | null;
  decisionRuleVersion: number | null;
  leadScore: number | null;
  confidenceScore: number | null;
  factorPoints: Record<string, number> | null;
  flags: string[] | null;
  derivedValues: Record<string, unknown> | null;
  settingsUsed: Record<string, { version: number; value: unknown }> | null;
  lookupValues: Record<string, unknown> | null;
  factsChanged: boolean | null;
  engineVersion: string | null;
  durationMs: number | null;
  error: string | null;
  evaluatedAt: Date;
}
const json = (name: string) => ({ name, type: 'jsonb' as const, nullable: true });
const nullable = (name: string, type: 'integer' | 'text' | 'boolean') => ({ name, type, nullable: true });

export const RuleEvaluationEntity = new EntitySchema<RuleEvaluation>({
  name: 'RuleEvaluation',
  tableName: 'rule_evaluation',
  columns: {
    id: { type: 'integer', primary: true },
    leadId: nullable('lead_id', 'integer'),
    payloadId: { name: 'payload_id', type: 'integer' },
    ccpiProjectId: { name: 'ccpi_project_id', type: 'integer' },
    source: { type: 'text' },
    transmissionId: nullable('transmission_id', 'text'),
    trigger: { type: 'text' },
    evaluationStatus: { name: 'evaluation_status', type: 'text' },
    action: nullable('action', 'text'),
    outcome: nullable('outcome', 'text'),
    reason: nullable('reason', 'text'),
    decisionRuleId: nullable('decision_rule_id', 'integer'),
    decisionRuleVersion: nullable('decision_rule_version', 'integer'),
    leadScore: nullable('lead_score', 'integer'),
    confidenceScore: nullable('confidence_score', 'integer'),
    factorPoints: json('factor_points'),
    flags: json('flags'),
    derivedValues: json('derived_values'),
    settingsUsed: json('settings_used'),
    lookupValues: json('lookup_values'),
    factsChanged: nullable('facts_changed', 'boolean'),
    engineVersion: nullable('engine_version', 'text'),
    durationMs: nullable('duration_ms', 'integer'),
    error: nullable('error', 'text'),
    evaluatedAt: { name: 'evaluated_at', type: 'timestamptz' },
  },
});

export type RuleKind = 'calculated_field' | 'qualification_rule' | 'scoring_rule';

export interface RuleEvaluationDetail {
  id?: string; // BIGSERIAL, assigned by the database (pg returns bigint as a string)
  evaluationId: number;
  ruleKind: RuleKind;
  calculatedFieldId: number | null;
  calculatedFieldVersion: number | null;
  qualificationRuleId: number | null;
  qualificationRuleVersion: number | null;
  scoringRuleId: number | null;
  scoringRuleVersion: number | null;
  ruleName: string;
  executionOrder: number;
  matched: boolean | null;
  result: unknown;
  inputs: Record<string, unknown> | null;
  error: string | null;
}
export const RuleEvaluationDetailEntity = new EntitySchema<RuleEvaluationDetail>({
  name: 'RuleEvaluationDetail',
  tableName: 'rule_evaluation_detail',
  columns: {
    id: { type: 'bigint', primary: true, generated: 'increment' },
    evaluationId: { name: 'evaluation_id', type: 'integer' },
    ruleKind: { name: 'rule_kind', type: 'text' },
    calculatedFieldId: nullable('calculated_field_id', 'integer'),
    calculatedFieldVersion: nullable('calculated_field_version', 'integer'),
    qualificationRuleId: nullable('qualification_rule_id', 'integer'),
    qualificationRuleVersion: nullable('qualification_rule_version', 'integer'),
    scoringRuleId: nullable('scoring_rule_id', 'integer'),
    scoringRuleVersion: nullable('scoring_rule_version', 'integer'),
    ruleName: { name: 'rule_name', type: 'text' },
    executionOrder: { name: 'execution_order', type: 'integer' },
    matched: nullable('matched', 'boolean'),
    result: json('result'),
    inputs: json('inputs'),
    error: nullable('error', 'text'),
  },
});

export const RULE_AUDIT_ENTITIES = [RuleEvaluationEntity, RuleEvaluationDetailEntity];
