import { Router, type RequestHandler } from 'express';

/**
 * What everybody who is signed in may do, and what only an Admin may.
 *
 * Everybody can look at everything outside Admin, download it, check prices,
 * collect the feeds and start any check. Settings and deleting are for an Admin.
 *
 * It is a list of what is allowed. Anything else that changes something needs an
 * Admin, so a new route is closed to everybody else until it is added here.
 */
export const permissions: Router = Router();

/** Done with this list: carry on to the route itself. */
const everybody: RequestHandler = (_req, _res, next) => next('router');

const adminOnly: RequestHandler = (req, res, next) => {
  if (req.who === 'anyone' || req.who?.isAdmin) {
    next('router');
    return;
  }
  res.status(403).json({ error: 'Only an Admin can do that.' });
};

/* Our sites, and how a collection of the feeds is getting on, are read by everyday pages too. */
permissions.get('/admin/fascias', everybody);
permissions.get('/admin/fetch-feeds', everybody);
permissions.post('/admin/fetch-feeds', everybody);

permissions.use('/admin', adminOnly);
permissions.use('/people', adminOnly);

/* Looking at anything else. */
permissions.get('*', everybody);

/* Checking prices. */
permissions.post('/lookup', everybody);
permissions.post('/lookup/read-list', everybody);
permissions.post('/lookup/batch', everybody);
permissions.post('/runs', everybody);

/* Bringing products in. */
permissions.post('/products', everybody);
permissions.post('/products/import-feed', everybody);

/* Marking an alert as seen. */
permissions.post('/alerts/acknowledge-all', everybody);
permissions.post('/alerts/:id/acknowledge', everybody);

permissions.use(adminOnly);
