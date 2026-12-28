import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type RunProgress, type RunProgressCompetitor } from '../api';
import { describeProgress, duration, fractionDone, secondsLeft, workOf } from '../runProgress';
import { useToast } from './ui';

/**
 * Starts a check of every product. It cannot be pressed again while it is being
 * started, which takes a while when the app itself is only just starting.
 */
export function CheckEverything({ className = 'btn', onStarted }: { className?: string; onStarted: () => void }) {
  const toast = useToast();
  const [starting, setStarting] = useState(false);
  const start = async () => {
    setStarting(true);
    try {
      await api.startRun({ mode: 'both' });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not start the check', 'error');
    }
    setStarting(false);
    // It may be going even so: started by somebody else, or by a press whose answer was lost.
    onStarted();
  };
  return (
    <button type="button" className={className} disabled={starting} onClick={() => void start()}>
      {starting ? 'Starting…' : 'Check every product now'}
    </button>
  );
}

/** Live progress of a check of every product, or of a list, competitor by competitor. */
export function RunProgressPanel({
  watch,
  onChange,
  runId,
}: {
  /** A particular run, such as a list being checked; otherwise the latest check of every product. */
  runId?: number | null;
  /** Bumped when a check has just been started, so the panel looks straight away. */
  watch?: number;
  /** Called every so often while it runs, and once when it finishes, to refresh results. */
  onChange?: () => void;
}) {
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [running, setRunning] = useState(false);
  const wasRunning = useRef(false);
  const ticks = useRef(0);
  // The one from the latest drawing, which knows what has been chosen on the page since. Following the check with
  // the first one put the table back to no filters every half minute, under menus that still showed them.
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  });

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    const look = async () => {
      try {
        const next = await api.runProgress(runId);
        if (cancelled) return;
        setProgress(next.progress);
        setRunning(next.running);
        ticks.current += 1;
        // Fresh results every half minute while it works, and once at the end.
        if (next.running && ticks.current % 10 === 0) changed.current?.();
        if (wasRunning.current && !next.running) changed.current?.();
        wasRunning.current = next.running;
        timer = window.setTimeout(look, next.running ? 3000 : 15000);
      } catch {
        if (!cancelled) timer = window.setTimeout(look, 15000);
      }
    };
    void look();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [watch, runId]);

  if (!progress) return null;
  // A finished check stays on screen for a while, then gets out of the way.
  if (!running && progress.finishedAt && Date.now() - new Date(progress.finishedAt).getTime() > 30 * 60_000) return null;

  const list = progress.kind === 'list';
  const entries = progress.competitors;
  // Weighted by pages: a competitor with 8,000 pages to read is most of the
  // work, and one with a few hundred finishing first says little about the rest.
  // One still finding its pages counts as an average-sized one meanwhile.
  const known = entries.filter((entry) => entry.pagesTotal > 0);
  const typical = known.length > 0 ? known.reduce((sum, entry) => sum + entry.pagesTotal, 0) / known.length : 1;
  // A competitor that finished with nothing to read was no work at all.
  const weight = (entry: RunProgressCompetitor) =>
    entry.pagesTotal > 0
      ? workOf(entry)
      : entry.stage === 'done' || entry.stage === 'failed'
        ? (entry.pricesTotal ?? 0)
        : typical + (entry.pricesTotal ?? 0);
  const totalWeight = entries.reduce((sum, entry) => sum + weight(entry), 0);
  const overall =
    totalWeight === 0 ? 0 : entries.reduce((sum, entry) => sum + weight(entry) * fractionDone(entry, list), 0) / totalWeight;
  const elapsed = (Date.now() - new Date(progress.startedAt).getTime()) / 1000;
  // Every competitor reads at the same time, so the check ends when the
  // slowest one does: the time left is the longest of theirs, each from its
  // own pace. Shown once every one still reading has a pace to judge by.
  const reading = entries.filter(
    (entry) =>
      entry.stage === 'reading' || entry.stage === 'searching' || entry.stage === 'waiting' || entry.stage === 'repricing',
  );
  const lefts = reading.map(secondsLeft);
  const remaining =
    running && reading.length > 0 && lefts.every((left) => left != null)
      ? Math.max(...(lefts as number[]))
      : running && reading.length === 0
        ? 60
        : null;
  const priced = entries.reduce((sum, entry) => sum + entry.priced, 0);

  return (
    <div className="run-progress" role="status" aria-live="polite">
      <div className="feed-progress__head">
        <strong>
          {running
            ? `${list ? 'Checking your list' : 'Checking every product'} — ${Math.round(overall * 100)}% done`
            : progress.competitors.some((entry) => entry.stage === 'failed')
              ? list
                ? 'The check of this list stopped before finishing'
                : 'The last check of every product stopped before finishing'
              : list
                ? 'Check of this list finished'
                : 'Check of every product finished'}
        </strong>
        <span className="small muted">
          {running ? `${duration(elapsed)} so far` : `took ${duration((new Date(progress.finishedAt!).getTime() - new Date(progress.startedAt).getTime()) / 1000)}`}
          {remaining !== null && ` · about ${duration(remaining)} left`}
          {priced > 0 && ` · ${priced.toLocaleString('en-GB')} ${priced === 1 ? 'price' : 'prices'} read`}
        </span>
      </div>
      <div className="feed-progress__bar feed-progress__bar--main">
        <span style={{ width: `${(running ? overall : 1) * 100}%` }} />
      </div>
      <ul className="feed-progress__sites">
        {entries.map((entry) => (
          <li key={entry.slug}>
            <span className="feed-progress__site">{entry.name}</span>
            <div className={`feed-progress__bar${entry.stage === 'failed' ? ' feed-progress__bar--failed' : ''}`}>
              <span style={{ width: `${fractionDone(entry, list) * 100}%` }} />
            </div>
            <span className="small muted">
              {describeProgress(entry, list)}
              {entry.note && <> · {entry.note}</>}
            </span>
          </li>
        ))}
      </ul>
      {running && list && (
        <p className="xs muted" style={{ margin: 0 }}>
          Products already matched have their prices read first. For the rest, every page the competitor has for each
          brand on your list is read, then matched exactly by barcode or reference. Pages are kept, so the next list
          with the same brands is much quicker. You can leave this page and come back — but on the free hosting plan the
          app goes to sleep once nobody has had it open for 15 minutes, and the list then waits until it is next opened.
        </p>
      )}
      {running && !list && (
        <>
          <p className="small" style={{ margin: 0 }}>
            <strong>Leave this page open on a computer that stays awake.</strong> On the free hosting plan the app goes
            to sleep once nobody has had it open for 15 minutes, and the check waits. Open it again and the check
            carries on by itself from where it had got to.
          </p>
          <p className="xs muted" style={{ margin: 0 }}>
            Each competitor starts with today's price of every product already matched there, so overnight changes show
            first. Then it reads the rest of their range for products not yet found, which appear once that competitor
            is done. That is slow the first time and much quicker after, when only their new pages and a seventh of the
            rest are read.
          </p>
        </>
      )}
    </div>
  );
}
