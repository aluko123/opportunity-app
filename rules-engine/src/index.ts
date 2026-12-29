export { createJexl, compileExpression, type CompiledExpression } from './expressions.js';
export { ENGINE_FACTS, normalizeClientName, type FactContext, type FactOverrides } from './facts.js';
export { loadRuleSet, getRuleSet, selectEffective, RuleSetError, type RuleSet } from './ruleSet.js';
export {
  evaluateProject,
  ENGINE_VERSION,
  RuleEvaluationError,
  type Decision,
  type EvaluationInput,
  type EvaluationResult,
  type RuleRun,
} from './evaluate.js';
