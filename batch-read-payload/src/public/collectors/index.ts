import type { SourceKind } from '@opportunity-app/shared';
import { collectWithAgent } from '../agent/agent.js';
import type { Collector } from '../records.js';
import { collectEdgar, collectPageCheck, collectRss } from './feeds.js';
import { collectArcgis, collectSocrata } from './rows.js';
import { collectTabs } from './tabs.js';

/**
 * One collector per source kind. Structured APIs and feeds use code; `agent` lets Claude read pages with no fixed structure
 * (the hybrid). `legistar` has none: those sources are shipped disabled (the API answers 403 to a non-browser User-Agent).
 */
export const COLLECTORS: Partial<Record<SourceKind, Collector>> = {
  arcgis: collectArcgis,
  socrata: collectSocrata,
  edgar: collectEdgar,
  rss: collectRss,
  page_check: collectPageCheck,
  agent: collectWithAgent,
  tabs: collectTabs,
};
