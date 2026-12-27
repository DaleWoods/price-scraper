import { Router, type Request } from 'express';
import { handle } from '../middleware/auth.js';
import { record, recentActivity } from '../services/activity.js';
import { addPerson, listPeople, newLinkFor, PeopleError, removePerson, setAdmin } from '../services/people.js';

/** Who may use the app. For Admins only: see middleware/permissions.ts. */
export const peopleRouter: Router = Router();

/** The Admin asking. Without sign-in there is nobody to be one, and nobody to add. */
function actingAdmin(req: Request): number {
  if (!req.who || req.who === 'anyone') {
    throw new PeopleError(400, 'Nobody has to sign in here, because no app password is set (APP_PASSWORD).');
  }
  return req.who.id;
}

function idFrom(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new PeopleError(400, 'Which person?');
  return id;
}

peopleRouter.get(
  '/',
  handle(async (_req, res) => {
    res.json({ people: await listPeople() });
  }),
);

peopleRouter.get(
  '/activity',
  handle(async (_req, res) => {
    res.json({ activity: await recentActivity() });
  }),
);

peopleRouter.post(
  '/',
  handle(async (req, res) => {
    actingAdmin(req);
    const added = await addPerson({ name: req.body?.name, email: req.body?.email, isAdmin: req.body?.isAdmin });
    await record(req, `Added ${added.person.name} (${added.person.email})${added.person.isAdmin ? ' as an Admin' : ''}`);
    res.status(201).json(added);
  }),
);

peopleRouter.post(
  '/:id/link',
  handle(async (req, res) => {
    actingAdmin(req);
    const made = await newLinkFor(idFrom(req));
    await record(req, `Made a new link for ${made.person.name} (${made.person.email})`);
    res.status(201).json(made);
  }),
);

peopleRouter.patch(
  '/:id',
  handle(async (req, res) => {
    const acting = actingAdmin(req);
    if (typeof req.body?.isAdmin !== 'boolean') throw new PeopleError(400, 'Say whether they should be an Admin.');
    const person = await setAdmin(acting, idFrom(req), req.body.isAdmin);
    await record(req, person.isAdmin ? `Made ${person.name} an Admin` : `Took Admin away from ${person.name}`);
    res.json({ person });
  }),
);

peopleRouter.delete(
  '/:id',
  handle(async (req, res) => {
    const person = await removePerson(actingAdmin(req), idFrom(req));
    await record(req, `Removed ${person.name} (${person.email})`);
    res.json({ removed: person });
  }),
);
