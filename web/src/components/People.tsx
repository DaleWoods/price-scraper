import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { emailWith, linkFor } from '../access';
import { api, ApiError, formatDateTime, relativeTime, type ActivityLine, type ListedPerson, type Person } from '../api';
import { useSession } from '../session';
import { Alert, Card, EmptyState, TableSkeleton, useToast } from './ui';

interface MadeLink {
  person: Person;
  url: string;
  until: string;
  /** They have a password already, so this is for choosing another. */
  replaces: boolean;
  /** Just added at the top of the card, or asked for beside their name. */
  from: 'form' | 'row';
}

/** Who can use the app: add somebody, pass them their link, change what they can do, remove them. */
export function PeopleSection({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const { person: me } = useSession();
  const [people, setPeople] = useState<ListedPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', email: '', isAdmin: false });
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [link, setLink] = useState<MadeLink | null>(null);

  const load = useCallback(async () => {
    try {
      setPeople((await api.people()).people);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load who can use the app.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const showLink = (
    made: { person: Person; link: { token: string; expiresAt: string } },
    about: Pick<MadeLink, 'from' | 'replaces'>,
  ) =>
    setLink({
      person: made.person,
      url: linkFor(window.location.origin, made.link.token),
      until: formatDateTime(made.link.expiresAt),
      ...about,
    });

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setAdding(true);
    setError(null);
    try {
      showLink(await api.addPerson(form), { from: 'form', replaces: false });
      setForm({ name: '', email: '', isAdmin: false });
      await load();
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add them.');
    } finally {
      setAdding(false);
    }
  };

  /** One change to one person, then the list as it stands after it. */
  const change = async (person: ListedPerson, work: () => Promise<void>) => {
    setBusyId(person.id);
    try {
      await work();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'That did not work. Try again in a moment.', 'error');
    } finally {
      setBusyId(null);
      await load();
      onDone();
    }
  };

  const makeLink = (person: ListedPerson) =>
    change(person, async () =>
      showLink(await api.newLink(person.id), { from: 'row', replaces: person.state === 'active' }),
    );

  const setLevel = (person: ListedPerson) => {
    const question = person.isAdmin
      ? `Stop ${person.name} being an Admin?\n\nThey can still look, download and check prices.`
      : `Make ${person.name} an Admin?\n\nThey'll be able to change settings, delete things, and add or remove people, including you.`;
    if (!window.confirm(question)) return;
    void change(person, async () => {
      await api.setAdmin(person.id, !person.isAdmin);
      toast(person.isAdmin ? `${person.name} is no longer an Admin.` : `${person.name} is now an Admin.`, 'ok');
    });
  };

  const remove = (person: ListedPerson) => {
    if (!window.confirm(`Remove ${person.name}?\n\nThey're signed out straight away and can't sign in again.`)) return;
    void change(person, async () => {
      await api.removePerson(person.id);
      setLink((current) => (current?.person.id === person.id ? null : current));
      toast(`Removed ${person.name}.`, 'ok');
    });
  };

  if (!me) {
    return (
      <Card title="People">
        <p className="small muted" style={{ margin: 0 }}>
          Nobody has to sign in here, because no app password is set (APP_PASSWORD).
        </p>
      </Card>
    );
  }

  return (
    <Card title="People" subtitle="Who can use the app, and what they can do" bodyless>
      <div className="card__body">
        {error && (
          <div style={{ marginBottom: 'var(--sp-4)' }}>
            <Alert tone="danger">{error}</Alert>
          </div>
        )}
        {link?.from === 'form' ? (
          <LinkToSend link={link} onDone={() => setLink(null)} />
        ) : (
          <form onSubmit={add}>
            <div className="filter-bar">
              <div className="field field--grow">
                <label className="label" htmlFor="person-name">
                  Name
                </label>
                <input
                  id="person-name"
                  className="input"
                  autoComplete="off"
                  maxLength={80}
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                  required
                />
              </div>
              <div className="field field--grow">
                <label className="label" htmlFor="person-email">
                  Email address
                </label>
                <input
                  id="person-email"
                  className="input"
                  type="email"
                  autoComplete="off"
                  value={form.email}
                  onChange={(event) => setForm({ ...form, email: event.target.value })}
                  required
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="person-level">
                  Role
                </label>
                <select
                  id="person-level"
                  className="select"
                  value={form.isAdmin ? 'admin' : 'team'}
                  onChange={(event) => setForm({ ...form, isAdmin: event.target.value === 'admin' })}
                >
                  <option value="team">Team</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <button type="submit" className="btn btn--primary" disabled={adding}>
                {adding ? 'Adding…' : 'Add person'}
              </button>
            </div>
            <p className="field__hint" style={{ margin: 'var(--sp-3) 0 0' }}>
              <strong>Team</strong> can look at everything, download it, check prices and load feeds.{' '}
              <strong>Admins</strong> can also change settings, delete things, and add or remove people. You get a link
              to send them, and they choose their own password with it.
            </p>
          </form>
        )}
      </div>

      {!people ? (
        !error && <TableSkeleton rows={2} columns={4} />
      ) : (
        <ul className="people">
          {people.map((person) => (
            <li key={person.id} className="people__row">
              <div className="people__who">
                <div className="cell-primary">
                  {person.name}
                  {person.id === me.id && <span className="muted"> (you)</span>}
                </div>
                <div className="cell-secondary">{person.email}</div>
              </div>
              <span className={`badge badge--${person.isAdmin ? 'info' : 'neutral'}`}>
                {person.isAdmin ? 'Admin' : 'Team'}
              </span>
              <div className="people__seen small">
                <WhenLastHere person={person} />
              </div>
              {person.id !== me.id && (
                <div className="people__actions">
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={busyId === person.id}
                    onClick={() => void makeLink(person)}
                    title={person.state === 'active' ? 'For somebody who has forgotten their password' : undefined}
                  >
                    New link
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={busyId === person.id}
                    onClick={() => setLevel(person)}
                  >
                    {person.isAdmin ? 'Stop being Admin' : 'Make Admin'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm btn--danger"
                    disabled={busyId === person.id}
                    onClick={() => remove(person)}
                  >
                    Remove
                  </button>
                </div>
              )}
              {link?.from === 'row' && link.person.id === person.id && (
                <LinkToSend key={link.url} link={link} onDone={() => setLink(null)} />
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function WhenLastHere({ person }: { person: ListedPerson }) {
  if (person.state === 'active') return <span className="muted">Last here {relativeTime(person.lastSeenAt)}</span>;
  if (person.state === 'waiting') {
    return (
      <>
        Hasn't used their link yet
        <div className="xs muted">It works until {formatDateTime(person.linkExpiresAt)}</div>
      </>
    );
  }
  return (
    <>
      Never signed in
      <div className="xs muted">Their link has run out. Make a new one.</div>
    </>
  );
}

/** The link, once. The app keeps only a fingerprint of it, so this is the only time it can be shown. */
function LinkToSend({ link, onDone }: { link: MadeLink; onDone: () => void }) {
  const toast = useToast();
  const { person, url, until, replaces } = link;
  const box = useRef<HTMLDivElement>(null);

  // It opens above or below what was pressed, which on a long list can be off the screen.
  useEffect(() => {
    box.current?.querySelector('input')?.focus({ preventScroll: true });
    box.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied.', 'ok');
    } catch {
      toast('Your browser would not copy it. Click the link to select it, then copy it yourself.', 'error');
    }
  };
  return (
    <div className="one-time-link" ref={box}>
      <div className="cell-primary">Now send {person.name} this link</div>
      <p className="small muted">
        {replaces
          ? 'They choose a new password with it. The one they have works until they do.'
          : "They choose their own password with it, and they're in."}{' '}
        It works once, until {until}. The app doesn't send it for you, and can't show it again.
      </p>
      <div className="one-time-link__row">
        <input
          className="input"
          aria-label={`The link for ${person.name}`}
          value={url}
          readOnly
          onFocus={(event) => event.target.select()}
        />
        <button type="button" className="btn btn--primary" onClick={() => void copy()}>
          Copy link
        </button>
        <a className="btn" href={emailWith(url, person, until)}>
          Write an email
        </a>
        <button type="button" className="btn btn--ghost" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

/** What people did that anybody might later ask about. `version` changes when there may be more of it. */
export function ActivitySection({ version }: { version: number }) {
  const [lines, setLines] = useState<ActivityLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .activity()
      .then((response) => {
        setLines(response.activity);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load this.'));
  }, [version]);

  return (
    <Card
      title="Who did what"
      subtitle="The last 50: things deleted, settings changed, feeds loaded, full checks started, and people added or removed"
      bodyless
    >
      {error ? (
        <div className="card__body">
          <Alert tone="danger">{error}</Alert>
        </div>
      ) : !lines ? (
        <TableSkeleton rows={3} columns={3} />
      ) : lines.length === 0 ? (
        <EmptyState title="Nothing yet" />
      ) : (
        <div className="table-wrap table-wrap--short">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.id}>
                  <td className="xs muted nowrap">{formatDateTime(line.happenedAt)}</td>
                  <td className="small">{line.name}</td>
                  <td className="small">{line.what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
