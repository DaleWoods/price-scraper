import { ScrapeError } from './errors.js';

/**
 * Knowing when to stop asking.
 *
 * A site that turns away several requests in a row is telling us something,
 * and pressing on is how a temporary refusal becomes a permanent one. One of
 * these is kept for each competitor for the length of a check and shared by
 * everything in it that asks them for a page: reading their range, searching
 * for a product, re-reading known prices. Five refusals are then five in all,
 * and none of the three starts again where another was told to stop.
 */
export const REFUSALS_BEFORE_STOPPING = 5;

export class Refusals {
  private inARow = 0;

  /** Note how a request went: null when it was answered, or the error it failed with. */
  note(err: unknown): void {
    if (this.stopped) return;
    this.inARow = err instanceof ScrapeError && err.kind === 'blocked' ? this.inARow + 1 : 0;
  }

  /** They have turned away so many in a row that nothing more is asked of them in this check. */
  get stopped(): boolean {
    return this.inARow >= REFUSALS_BEFORE_STOPPING;
  }
}
