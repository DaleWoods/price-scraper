import { Router } from 'express';
import multer from 'multer';
import { nameOf } from '../services/activity.js';
import { getLookup, LookupError, recentLookups, startLookup } from '../services/lookup.js';
import { getBatch, recentBatches, startBatch } from '../services/lookupBatch.js';
import { valuesFromFile } from '../services/listFile.js';
import { linesFromLookups, sendPriceReport } from '../services/priceReport.js';

export const lookupRouter: Router = Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

/**
 * Read the values out of an uploaded spreadsheet, for the page to show and
 * then check. Excel files come here: they are binary, and the browser can only
 * read text.
 */
lookupRouter.post('/read-list', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'No file was uploaded.' });
      return;
    }
    const values = await valuesFromFile(req.file.buffer, req.file.originalname);
    res.json({ values });
  } catch (err) {
    res.status(400).json({ error: `Could not read that file: ${(err as Error).message}` });
  }
});

/** Start checking one product against every enabled competitor. */
lookupRouter.post('/', async (req, res, next) => {
  try {
    const input = typeof req.body?.query === 'string' ? req.body.query : '';
    const fascia = typeof req.body?.fascia === 'string' ? req.body.fascia : null;
    res.status(202).json(await startLookup(input, fascia, nameOf(req)));
  } catch (err) {
    if (err instanceof LookupError) {
      res.status(404).json({ error: err.message });
      return;
    }
    next(err);
  }
});

/** Check a list of products: SKUs, references or barcodes, read from an uploaded file. */
lookupRouter.post('/batch', async (req, res, next) => {
  try {
    const values: string[] = Array.isArray(req.body?.values)
      ? req.body.values.filter((value: unknown): value is string => typeof value === 'string')
      : [];
    const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.slice(0, 200) : null;
    res.status(202).json(await startBatch(values, fileName, nameOf(req)));
  } catch (err) {
    if (err instanceof LookupError) {
      res.status(400).json({ error: err.message });
      return;
    }
    next(err);
  }
});

lookupRouter.get('/batches', async (_req, res, next) => {
  try {
    res.json({ batches: await recentBatches() });
  } catch (err) {
    next(err);
  }
});

lookupRouter.get('/batch/:id', async (req, res, next) => {
  try {
    const batch = await getBatch(Number(req.params.id));
    if (!batch) {
      res.status(404).json({ error: 'No such list.' });
      return;
    }
    res.json(batch);
  } catch (err) {
    next(err);
  }
});

/** A checked list as an Excel file, in the same layout as All products. */
lookupRouter.get('/batch/:id/export.xlsx', async (req, res, next) => {
  try {
    const batch = await getBatch(Number(req.params.id));
    if (!batch) {
      res.status(404).json({ error: 'No such list.' });
      return;
    }
    await sendPriceReport(res, {
      lines: linesFromLookups(batch.products),
      total: batch.products.length,
      competitors: batch.products[0]?.competitors ?? [],
      title: batch.fileName ?? 'List of products',
      showing: ['Every product on the list that we sell'],
      notFound: batch.unresolved,
    });
  } catch (err) {
    next(err);
  }
});

lookupRouter.get('/recent', async (_req, res, next) => {
  try {
    res.json({ recent: await recentLookups() });
  } catch (err) {
    next(err);
  }
});

/** The product and what each competitor has for it; polled while a check runs. */
lookupRouter.get('/:productId', async (req, res, next) => {
  try {
    const result = await getLookup(Number(req.params.productId));
    if (!result) {
      res.status(404).json({ error: 'No such product.' });
      return;
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
});
