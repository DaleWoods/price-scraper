import { Router } from 'express';
import { query } from '../db/pool.js';
import { CHANGE_KINDS, downloadPriceChanges, getPriceChanges, type ChangeFilters, type ChangeKind } from '../services/priceChanges.js';
import { sendChangesReport } from '../services/changesReport.js';
import { getPositionAnalysis } from '../services/positionAnalysis.js';
import { getCoverageGaps } from '../services/coverageGaps.js';
import { getEvidenceBasis, getStockOpportunities } from '../services/evidenceBasis.js';

export const reportRouter = Router();

async function resolveFascia(raw: unknown): Promise<number | null> {
  if (raw) {
    const { rows } = await query<{ id: number }>('SELECT id FROM fascias WHERE code = $1', [
      String(raw),
    ]);
    if (rows[0]) return rows[0].id;
  }
  // Falling back to a site rather than erroring: the report is the first thing
  // someone opens in the morning and should show something useful without
  // having to pick anything first.
  const { rows } = await query<{ id: number }>(
    'SELECT id FROM fascias WHERE enabled ORDER BY code LIMIT 1',
  );
  return rows[0]?.id ?? null;
}

function changeFilters(params: Record<string, unknown>): ChangeFilters {
  const text = (name: string) => {
    const value = params[name];
    return typeof value === 'string' && value !== '' ? value : null;
  };
  const kind = text('kind');
  return {
    fasciaCode: text('fascia'),
    days: Number(params.days),
    brand: text('brand'),
    search: text('search'),
    competitor: text('competitor'),
    kind: kind && (CHANGE_KINDS as readonly string[]).includes(kind) ? (kind as ChangeKind) : null,
  };
}

/** What changed: prices now beside what they were. */
reportRouter.get('/changes', async (req, res, next) => {
  try {
    res.json(
      await getPriceChanges({
        ...changeFilters(req.query as Record<string, unknown>),
        limit: req.query.limit ? Number(req.query.limit) : 100,
        offset: req.query.offset ? Number(req.query.offset) : 0,
      }),
    );
  } catch (err) {
    next(err);
  }
});

/** The same as an Excel file: every change the filters select, not only the page on screen. */
reportRouter.get('/changes.xlsx', async (req, res, next) => {
  try {
    const filters = changeFilters(req.query as Record<string, unknown>);
    await sendChangesReport(res, await downloadPriceChanges(filters), filters);
  } catch (err) {
    next(err);
  }
});

/** Our prices against competitors' across the whole range, added up. */
reportRouter.get('/position', async (req, res, next) => {
  try {
    const fasciaId = await resolveFascia(req.query.fascia);
    if (fasciaId == null) {
      res.status(400).json({ error: 'No sites are configured, so there is nothing to compare against.' });
      return;
    }
    res.json(await getPositionAnalysis(fasciaId));
  } catch (err) {
    next(err);
  }
});

/** Products we price that no competitor does, and why. */
reportRouter.get('/gaps', async (req, res, next) => {
  try {
    const fasciaId = await resolveFascia(req.query.fascia);
    if (fasciaId == null) {
      res.status(400).json({ error: 'No sites are configured.' });
      return;
    }
    const windowDays = Number(req.query.windowDays);
    res.json(
      await getCoverageGaps({
        fasciaId,
        windowDays: Number.isFinite(windowDays) && windowDays > 0 ? windowDays : undefined,
      }),
    );
  } catch (err) {
    next(err);
  }
});

/**
 * What every figure in this app is based on.
 *
 * Separate from the analyses it qualifies, so any page can show the same
 * answer to "how much is this drawn from" without each recomputing it.
 */
reportRouter.get('/evidence', async (req, res, next) => {
  try {
    const fasciaId = await resolveFascia(req.query.fascia);
    if (fasciaId == null) {
      res.status(400).json({ error: 'No sites are configured.' });
      return;
    }
    res.json(await getEvidenceBasis(fasciaId));
  } catch (err) {
    next(err);
  }
});

/** Products a competitor is cheaper on, where every one that is cheaper is out of stock. */
reportRouter.get('/stock-opportunities', async (req, res, next) => {
  try {
    const fasciaId = await resolveFascia(req.query.fascia);
    if (fasciaId == null) {
      res.status(400).json({ error: 'No sites are configured.' });
      return;
    }
    res.json(await getStockOpportunities(fasciaId));
  } catch (err) {
    next(err);
  }
});
