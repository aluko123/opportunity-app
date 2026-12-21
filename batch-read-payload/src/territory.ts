import { TerritoryStateEntity, methodLogger, territoryCovers, type Logger } from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';

/** The enabled states of each source. A state that is not enabled is never called. */
export interface Territory {
  /** States to ask ConstructConnect for, in one call. */
  ccStates: string[];
  /** States whose public sources run. */
  publicStates: string[];
}

/**
 * territory_state.source says where a state is read from: 'cc' = ConstructConnect only, 'public' = public sources only,
 * 'cc,public' = both (ConstructConnect first).
 */
export async function loadTerritory(ds: DataSource, baseLog: Logger, onlyStates?: string[]): Promise<Territory> {
  const log = methodLogger(baseLog, 'Territory', 'loadTerritory');
  const rows = await ds.getRepository(TerritoryStateEntity).find({ where: { enabled: true } });
  const wanted = onlyStates?.length ? new Set(onlyStates.map((s) => s.toUpperCase())) : null;
  const states = (source: 'cc' | 'public') =>
    [...new Set(rows.filter((r) => territoryCovers(r.source, source)).map((r) => r.stateCode.trim().toUpperCase()))].filter((s) => !wanted || wanted.has(s)).sort();
  const territory = { ccStates: states('cc'), publicStates: states('public') };
  log.info(
    { ...territory, onlyStates: onlyStates ?? null },
    'Territory loaded: ConstructConnect is asked for ccStates in one call, public sources run for publicStates; states that are not enabled are not called',
  );
  return territory;
}
