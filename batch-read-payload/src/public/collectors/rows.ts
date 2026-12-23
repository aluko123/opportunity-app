// Collectors for sources that answer with rows of data: ArcGIS feature services and Socrata open-data tables.
import { addDays, configOf, formatDay, isoDay, mapRow, type CollectContext, type CollectResult, type Collector } from '../records.js';
import type { PublicSource } from '@opportunity-app/shared';

const errorText = (e: unknown) => `${e instanceof Error ? e.name : 'Error'}: ${e instanceof Error ? e.message : String(e)}`;

/** ArcGIS: `where <date_field> >= timestamp '<start>'`, paged by resultOffset. */
export const collectArcgis: Collector = async (source: PublicSource, ctx: CollectContext): Promise<CollectResult> => {
  const cfg = configOf(source);
  const items: CollectResult['items'] = [];
  const failures: string[] = [];
  let offset = 0;
  try {
    for (;;) {
      const res = await ctx.fetcher.get(source.url!, {
        accept: 'application/json',
        params: {
          where: `${cfg.date_field} >= timestamp '${isoDay(ctx.window.start)} 00:00:00'`,
          outFields: '*',
          returnGeometry: 'false',
          f: 'json',
          orderByFields: 'ObjectId',
          resultOffset: offset,
          resultRecordCount: 1000,
        },
      });
      const data = JSON.parse(res.body) as { error?: { message?: string }; features?: { attributes: Record<string, unknown> }[]; exceededTransferLimit?: boolean };
      if (data.error) throw new Error(data.error.message ?? 'ArcGIS error');
      const features = data.features ?? [];
      for (const ft of features) {
        const it = mapRow(cfg, ft.attributes);
        it.url ||= source.url!.split('/query')[0]!;
        items.push(it);
      }
      if (!data.exceededTransferLimit || features.length === 0) break;
      offset += features.length;
    }
  } catch (e) {
    failures.push(errorText(e));
  }
  return { items, failures };
};

/**
 * Socrata: `$where <date_field> >= '<start>T00:00:00'`, or an `in(...)` of day texts when the date is stored as text,
 * AND the source's own `where` setting when it has one.
 */
export const collectSocrata: Collector = async (source, ctx) => {
  const cfg = configOf(source);
  const items: CollectResult['items'] = [];
  const failures: string[] = [];
  const textFormat = typeof cfg.date_text_format === 'string' ? cfg.date_text_format : null;
  let where: string;
  if (textFormat) {
    const days: string[] = [];
    for (let d = ctx.window.start; d <= ctx.window.end; d = addDays(d, 1)) days.push(`'${formatDay(d, textFormat)}'`);
    where = `${cfg.date_field} in(${days.join(',')})`;
  } else {
    where = `${cfg.date_field} >= '${isoDay(ctx.window.start)}T00:00:00'`;
  }
  // config.where narrows the rows at the source (e.g. only commercial building permits), as SoQL.
  if (typeof cfg.where === 'string' && cfg.where.trim()) where = `(${where}) AND (${cfg.where.trim()})`;
  const limit = 5000;
  let offset = 0;
  try {
    for (;;) {
      const res = await ctx.fetcher.get(source.url!, { accept: 'application/json', params: { $where: where, $limit: limit, $offset: offset, $order: ':id' } });
      const rows = JSON.parse(res.body) as unknown;
      if (!Array.isArray(rows)) throw new Error((rows as { message?: string })?.message ?? 'Socrata error');
      for (const r of rows as Record<string, unknown>[]) {
        const it = mapRow(cfg, r);
        it.url ||= `${source.url!.replace('.json', '')}?permit=${it.id}`;
        items.push(it);
      }
      if (rows.length < limit) break;
      offset += rows.length;
    }
  } catch (e) {
    failures.push(errorText(e));
  }
  return { items, failures };
};
