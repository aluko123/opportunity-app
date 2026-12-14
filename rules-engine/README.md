# rules-engine

Runs VCC's qualification and scoring rules against one ConstructConnect project and returns the decision with everything needed for the audit tables. Used by `processLead`.

The rules are data, not code: `db/rules_data.sql` fills the rules tables in `db/schema.sql`, and criteria are [Jexl](https://github.com/TomFrost/Jexl) expressions.

## Evaluation order (`evaluateProject`)

1. **Calculated fields** (`calculated_field`, phase `before_rules`) in `execution_order`:
   - `formula`: the expression is evaluated
   - `engine`: built-in calculation in `src/facts.ts` (market sub-sectors, tier, owner, distance, days since seen), unless the caller supplies a value
   - `ai`: the caller's value, otherwise `default_value` (no AI extraction yet)
2. **Qualification rules** before scoring (F3, F4, F5, S1). The first matching rule with `stop_on_match` decides; other matches are recorded as flags.
3. **Scoring rules**: each factor takes the MAX or SUM of its matching points, capped at `max_points`. Always calculated, so stopped projects still show scores.
4. **Calculated fields** (phase `after_scoring`): `lead_score`, `confidence_score`.
5. **Score gates** (P1), unless step 2 already decided.

If no rule decides, or any expression fails, it throws (`RuleEvaluationError`). `processLead` lets that error reach the queue, so the message is retried and then dead-lettered.

## Loading (`loadRuleSet`, `getRuleSet`)

- Picks the active row of each rule effective today, highest version first.
- Validates before anything runs: every expression compiles, every `settings.*` exists, every `derived.*` exists and is calculated before it is read, scores are only read after scoring, and score gates exist. A bad configuration throws `RuleSetError`.
- `getRuleSet` caches the rule set per database connection for 5 minutes (the Function sets `RULES_CACHE_SECONDS`), so admin changes apply without a restart.

## Expression context and transforms

`project` (ConstructConnect JSON), `derived` (calculated fields), `settings`, `ref.enabled_states`, `scores` (`lead_raw`, `lead_raw_max`, `similar_to_wins`, `confidence_raw`).
Transforms: `anyIn` (case-insensitive, value or array on the left), `pluck`, `upper`, `round`, `isEmpty`. In Jexl `null < 5` is true, so numeric criteria check for null first.

## Not built yet

Client list match (M3), AI fact extraction (M2), similar-to-wins learning (L4), office geocoding, the real ConstructConnect category mapping, and parking-structure detection. Until then those fields use the caller's facts or their defaults.
