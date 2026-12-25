import { formatMoney, type LookupStanding } from '../api';
import { against, type OurOffer, type PriceLine, type TheirOffer } from '../priceLine';
import { STANDING_HELP, STANDING_ORDER, STANDING_WORDS } from '../standing';
import { CompetitorLogo } from './CompetitorLogo';
import { ProductImage } from './ProductImage';
import { PriceAge } from './ui';

/**
 * Our price beside each competitor's: the table, tiles and small parts that
 * All products, a checked list and a single result all share, so the same
 * product reads the same way wherever it is looked at.
 */

/** Their price against ours: minus when they charge less. */
export const signedPct = (pct: number) => `${pct > 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%`;

/**
 * How soon a product arrives. Against ours, a competitor's is marked slower or
 * quicker: a cheaper price that takes weeks longer is not the same offer.
 */
export function LeadTime({ text, days, ourDays }: { text: string | null; days?: number | null; ourDays?: number | null }) {
  if (!text) return null;
  const tone = days == null || ourDays == null ? '' : days > ourDays ? 'slower' : days < ourDays ? 'quicker' : '';
  const title =
    tone === 'slower' ? 'Slower than ours' : tone === 'quicker' ? 'Quicker than ours' : 'Delivery, as the product page states it';
  return (
    <span className={`lead${tone ? ` lead--${tone}` : ''}`} title={title}>
      {text}
    </span>
  );
}

function Was({ price }: { price: number | null }) {
  if (price == null) return null;
  return (
    <span className="xs muted">
      was <s>{formatMoney(price)}</s>
    </span>
  );
}

/** What we charge, and everything about it worth knowing at a glance. */
export function OurPrice({ ours }: { ours: OurOffer }) {
  return (
    <span className="price-cell">
      {ours.price != null && <span className="price">{formatMoney(ours.price)}</span>}
      {ours.onSale && (
        <>
          <span className="tag tag--sale tag--sm">Our sale</span>
          <Was price={ours.wasPrice} />
        </>
      )}
      {ours.inStock === false && <span className="tag tag--oos tag--sm">Out of stock</span>}
      <LeadTime text={ours.leadText} />
      {ours.price == null && ours.inStock !== false && (
        <span className="xs muted" title={STANDING_HELP.no_price}>
          No price in our feed
        </span>
      )}
    </span>
  );
}

/** What one competitor has for a product: their price, or why there is none. */
export function TheirPrice({ offer, ours }: { offer: TheirOffer | undefined; ours: OurOffer }) {
  if (!offer) return <span className="muted">—</span>;
  const note = offer.note ?? undefined;
  switch (offer.state) {
    case 'checking':
      return <span className="spinner" role="status" aria-label="Checking" />;
    case 'not_checked':
      return <span className="xs muted">Not checked yet</span>;
    case 'could_not_check':
      return (
        <span className="xs muted" title={note}>
          Couldn't check
        </span>
      );
    case 'not_sold':
      return (
        <span className="xs muted" title="Looked for: nothing they list has the same barcode or reference.">
          Not sold here
        </span>
      );
    case 'listed':
      return (
        <span className="price-cell">
          {offer.url ? (
            <a className="xs" href={offer.url} target="_blank" rel="noreferrer" title={note}>
              Listed, no price read ↗
            </a>
          ) : (
            <span className="xs muted" title={note}>
              Listed, no price read
            </span>
          )}
          {offer.inStock === false && <span className="tag tag--oos tag--sm">Out of stock</span>}
        </span>
      );
    case 'priced': {
      const gap = against(offer, ours);
      const tone = gap && gap.tone !== 'equal' ? ` price--${gap.tone}` : '';
      return (
        <span className="price-cell">
          <a className={`price price--link${tone}`} href={offer.url ?? undefined} target="_blank" rel="noreferrer">
            {formatMoney(offer.price)} ↗
          </a>
          {gap && (
            <span className={`gap gap--${gap.tone}`} title="Their price against ours">
              {gap.tone === 'equal' ? 'Same' : signedPct(gap.pct)}
            </span>
          )}
          {offer.onSale && (
            <>
              <span className="tag tag--sale tag--sm">Sale</span>
              <Was price={offer.wasPrice} />
            </>
          )}
          {offer.inStock === false && <span className="tag tag--oos tag--sm">Out of stock</span>}
          <LeadTime text={offer.leadText} days={offer.leadDays} ourDays={ours.leadDays} />
          {offer.seenAt && (
            <span className="xs muted">
              <PriceAge observedAt={offer.seenAt} label="Seen" />
            </span>
          )}
        </span>
      );
    }
  }
}

/** One line on where a product stands. */
export function WhereWeStand({ line }: { line: PriceLine }) {
  const { standing, cheapest } = line;
  if (cheapest?.deltaAbs != null && (standing === 'higher' || standing === 'lower' || standing === 'equal')) {
    const gap = formatMoney(Math.abs(cheapest.deltaAbs));
    const share = `(${Math.abs(cheapest.deltaPct ?? 0).toFixed(1)}%)`;
    return (
      <span className={`gap gap--words gap--${standing}`} title={STANDING_HELP[standing]}>
        {standing === 'higher'
          ? `${gap} cheaper at ${cheapest.name} ${share}`
          : standing === 'lower'
            ? `We're ${gap} cheaper ${share}`
            : `Same price as ${cheapest.name}`}
      </span>
    );
  }
  return (
    <span className="small muted" title={STANDING_HELP[standing]}>
      {STANDING_WORDS[standing]}
    </span>
  );
}

/** Products a fresh check might say more about, and what its button is called. */
const CHECK_LABEL: Partial<Record<LookupStanding, string>> = {
  not_checked: 'Check now',
  not_sold: 'Check again',
  listed: 'Check again',
};

/** Our products down the side, every competitor across the top. */
export function PriceTable({
  lines,
  competitors,
  onOpen,
  hrefFor,
  onCheck,
  checking,
}: {
  lines: PriceLine[];
  competitors: { slug: string; name: string; hasLogo?: boolean }[];
  /** Clicking a product: open it here… */
  onOpen?: (line: PriceLine) => void;
  /** …or go to its own address. */
  hrefFor?: (line: PriceLine) => string;
  /** Offered on the products a check would say more about. */
  onCheck?: (line: PriceLine) => void;
  /** The product whose check is being started. */
  checking?: number | null;
}) {
  // On a wide screen three competitors always fit, so the page scrolls rather
  // than the table, and the headings stay in view. More than that may need to
  // scroll sideways, which only works inside a box of its own.
  return (
    <div className={`table-wrap${competitors.length <= 3 ? ' table-wrap--page' : ''}`}>
      <table className="table price-table">
        <thead>
          <tr>
            <th>Product</th>
            <th className="num">Our price</th>
            <th>Where we stand</th>
            {competitors.map((competitor) => (
              <th key={competitor.slug} className="num">
                <span className="th-competitor">
                  <CompetitorLogo slug={competitor.slug} displayName={competitor.name} hasLogo={competitor.hasLogo} size="sm" />
                  {competitor.name}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => {
            const checkLabel = onCheck && CHECK_LABEL[line.standing];
            return (
              <tr key={line.id}>
                <td>
                  <div className="list-product">
                    <ProductImage className="thumb" imageUrl={line.imageUrl} sku={line.sku} width={52} />
                    <div className="list-product__text">
                      <div className="xs list-product__brand">{line.brand}</div>
                      {hrefFor ? (
                        <a className="cell-primary list-product__name" href={hrefFor(line)}>
                          {line.name}
                        </a>
                      ) : (
                        <button type="button" className="cell-primary list-product__name" onClick={() => onOpen?.(line)}>
                          {line.name}
                        </button>
                      )}
                      <div className="cell-secondary xs">
                        <span className="mono">{line.sku}</span>
                        {line.url && (
                          <>
                            {' · '}
                            <a href={line.url} target="_blank" rel="noreferrer">
                              View on {line.siteName ?? 'our site'} ↗
                            </a>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="num">
                  <OurPrice ours={line.ours} />
                </td>
                <td>
                  <span className="standing">
                    <WhereWeStand line={line} />
                    {checkLabel && (
                      <button
                        type="button"
                        className="btn btn--sm"
                        disabled={checking === line.id}
                        onClick={() => onCheck(line)}
                      >
                        {checking === line.id ? 'Starting…' : checkLabel}
                      </button>
                    )}
                  </span>
                </td>
                {competitors.map((competitor) => (
                  <td key={competitor.slug} className="num">
                    <TheirPrice offer={line.theirs.get(competitor.slug)} ours={line.ours} />
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const TILE_TONE: Partial<Record<LookupStanding, string>> = {
  higher: 'higher',
  lower: 'lower',
  not_checked: 'pending',
  checking: 'pending',
  could_not_check: 'pending',
};

/**
 * How many products are in each state, each one a filter.
 *
 * The five or six people ask about are tiles; the rest are a line of small
 * buttons under them, shown only when there are any. Together they always add
 * up to the first tile, so nothing is left unaccounted for.
 */
export function StandingTiles({
  total,
  allLabel,
  counts,
  main,
  selected,
  onSelect,
  wide = false,
}: {
  total: number | undefined;
  allLabel: string;
  counts: Partial<Record<LookupStanding, number>> | undefined;
  main: LookupStanding[];
  selected: LookupStanding | null;
  onSelect: (standing: LookupStanding | null) => void;
  /** Standing on the page itself rather than inside a card. */
  wide?: boolean;
}) {
  const others = STANDING_ORDER.filter(
    (standing) => !main.includes(standing) && ((counts?.[standing] ?? 0) > 0 || standing === selected),
  );
  const count = (value: number | undefined) => (value == null ? '—' : value.toLocaleString('en-GB'));

  return (
    <div className={`standings${wide ? ' standings--wide' : ''}`}>
      <div className="tallies">
        {[null, ...main].map((standing) => (
          <button
            key={standing ?? 'all'}
            type="button"
            className={`tally${selected === standing ? ' tally--active' : ''}${standing && TILE_TONE[standing] ? ` tally--${TILE_TONE[standing]}` : ''}`}
            onClick={() => onSelect(standing)}
            aria-pressed={selected === standing}
            title={standing ? STANDING_HELP[standing] : undefined}
          >
            <span className="tally__value">{count(standing ? counts && (counts[standing] ?? 0) : total)}</span>
            <span className="tally__label">{standing ? STANDING_WORDS[standing] : allLabel}</span>
          </button>
        ))}
      </div>
      {others.length > 0 && (
        <div className="standings__more">
          <span className="small muted">Also:</span>
          {others.map((standing) => (
            <button
              key={standing}
              type="button"
              className={`chip chip--button${selected === standing ? ' chip--active' : ''}`}
              onClick={() => onSelect(selected === standing ? null : standing)}
              aria-pressed={selected === standing}
              title={STANDING_HELP[standing]}
            >
              {STANDING_WORDS[standing]} <strong>{count(counts?.[standing] ?? 0)}</strong>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
