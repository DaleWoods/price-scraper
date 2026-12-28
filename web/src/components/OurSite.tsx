import type { Fascia } from '../api';

/** Prices are per site, so every page of prices has this menu, for whose prices it compares. */
export function OurSiteField({
  sites,
  site,
  choose,
  error,
}: {
  sites: Fascia[] | null;
  site: string;
  choose: (code: string) => void;
  error: string | null;
}) {
  return (
    <div className="field">
      <label className="label" htmlFor="fascia">
        Our site
      </label>
      <select id="fascia" className="select" value={site} onChange={(event) => choose(event.target.value)}>
        {!sites && <option value="">{error ? "Couldn't be loaded. Trying again…" : 'Loading…'}</option>}
        {(sites ?? []).map((option) => (
          <option key={option.code} value={option.code}>
            {option.name}
            {option.priced === 0 ? ' — no prices loaded' : ''}
          </option>
        ))}
      </select>
    </div>
  );
}
