import { useEffect, useRef, useState, type DragEvent } from 'react';
import { api, ApiError, type Fascia, type FeedImportResult } from '../api';
import { Alert, Card, Stat, useToast } from '../components/ui';

export function ImportPage() {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  /** Null until they have been fetched: a file chosen before then has no site to go to. */
  const [fascias, setFascias] = useState<Fascia[] | null>(null);
  const [fasciaCode, setFasciaCode] = useState('');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FeedImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const response = await api.fascias();
        setFascias(response.fascias);
        setFasciaCode((current) => current || (response.fascias[0]?.code ?? ''));
      } catch {
        setFascias([]);
        setError("The list of our sites couldn't be loaded. Refresh the page to try again.");
      }
    })();
  }, []);

  const upload = async (selected: File) => {
    if (!fasciaCode) {
      setError('Choose which site this feed is for before uploading.');
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const response = await api.importFeed(selected, fasciaCode);
      setResult(response);
      toast(
        `${response.fascia.name}: ${response.pricesWritten.toLocaleString('en-GB')} products with a price, out of ` +
          `${(response.productsCreated + response.productsUpdated).toLocaleString('en-GB')} in the file.`,
        'ok',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Feed import failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <p className="page__intro">
        For uploading one of our Google feeds by hand. <strong>Collect today's feeds</strong> on Check prices normally
        does this for you. A feed replaces everything held for its site: what is in the file is what we sell there, and
        anything missing from it is no longer checked.
      </p>

      <Card title="Upload a Google feed" subtitle="Our products and prices, one feed per site">
        <div className="filter-bar" style={{ marginBottom: 'var(--sp-4)' }}>
          <div className="field field--own-width">
            <label className="label" htmlFor="feed-fascia">
              Which site is this feed for?
            </label>
            <select
              id="feed-fascia"
              className="select"
              value={fasciaCode}
              onChange={(event) => setFasciaCode(event.target.value)}
              style={{ width: 420, maxWidth: '100%' }}
            >
              {!fascias?.length && <option value="">{fascias ? 'No sites' : 'Loading…'}</option>}
              {(fascias ?? []).map((fascia) => (
                <option key={fascia.code} value={fascia.code}>
                  {fascia.name} ({fascia.code})
                  {fascia.priced > 0 ? ` — ${fascia.priced.toLocaleString('en-GB')} products now` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        {fascias && (
          <div
            onDragOver={(event: DragEvent) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event: DragEvent) => {
              event.preventDefault();
              setDragging(false);
              const dropped = event.dataTransfer.files?.[0];
              if (dropped) {
                setFile(dropped);
                void upload(dropped);
              }
            }}
            onClick={() => inputRef.current?.click()}
            className={`dropzone${dragging ? ' dropzone--active' : ''}`}
          >
            <div style={{ fontSize: 34, marginBottom: 'var(--sp-2)' }}>🛒</div>
            <div style={{ fontWeight: 620, color: 'var(--text-strong)' }}>
              {file ? file.name : 'Drop the Google feed here'}
            </div>
            <div className="small muted" style={{ marginTop: 4 }}>
              or click to choose a file
            </div>
            <input
              ref={inputRef}
              type="file"
              accept=".tsv,.csv,.txt,.xls,.xlsx"
              hidden
              onChange={(event) => {
                const selected = event.target.files?.[0];
                if (selected) {
                  setFile(selected);
                  void upload(selected);
                }
              }}
            />
          </div>
        )}

        {busy && (
          <div className="row muted" style={{ marginTop: 'var(--sp-4)' }}>
            <span className="spinner" /> Importing feed…
          </div>
        )}

        <p className="small muted" style={{ marginTop: 'var(--sp-4)' }}>
          Upload each site's feed separately: a product sold by more than one of our sites keeps a price for each. Where
          the feed has a sale price that is lower and running today, that is our price, and the full price is shown
          crossed out beside it.
        </p>
      </Card>

      {error && (
        <Alert tone="danger" title="Feed import failed">
          {error}
        </Alert>
      )}

      {result && (
        <>
          <div className="stat-grid">
            <Stat
              label="Products in the file"
              value={(result.productsCreated + result.productsUpdated).toLocaleString('en-GB')}
              tone="accent"
              icon="◆"
              meta={`${result.productsCreated.toLocaleString('en-GB')} new to us`}
            />
            <Stat
              label="In stock, with a price"
              value={result.pricesWritten.toLocaleString('en-GB')}
              tone="lower"
              icon="£"
              meta={`${result.fascia.name}${result.onSale > 0 ? ` · ${result.onSale.toLocaleString('en-GB')} at a sale price` : ''}`}
            />
            <Stat
              label="With a barcode or reference"
              value={result.withUsableIdentifier.toLocaleString('en-GB')}
              tone={result.damagedGtin + result.damagedMpn > 0 ? 'higher' : 'equal'}
              icon={result.damagedGtin + result.damagedMpn > 0 ? '▲' : '✓'}
              meta="Needed to find it at a competitor"
            />
            <Stat
              label="No longer on sale"
              value={result.productsDelisted.toLocaleString('en-GB')}
              tone={result.productsDelisted > 0 ? 'info' : 'equal'}
              icon={result.productsDelisted > 0 ? '⊘' : '✓'}
              meta={
                result.productsRelisted > 0
                  ? `${result.productsRelisted.toLocaleString('en-GB')} came back`
                  : 'At any of our sites'
              }
            />
          </div>

          {result.damagedGtin + result.damagedMpn > 0 && (
            <Alert
              tone="warn"
              title={`${(result.damagedGtin + result.damagedMpn).toLocaleString('en-GB')} barcodes and references were already damaged in this file`}
            >
              {result.damagedGtin.toLocaleString('en-GB')} barcodes and {result.damagedMpn.toLocaleString('en-GB')}{' '}
              references arrived looking like <span className="mono">7.32E+11</span>, which is what Excel does to long
              numbers. They were left out, because a damaged one can't match anything. Those products can only be found
              at a competitor by whichever of the two is still intact. A copy of the feed that has never been opened in
              Excel will have them all.
            </Alert>
          )}

          {(result.stalePricesRemoved > 0 || result.productsDelisted > 0) && (
            <Alert
              tone="info"
              title={`${result.fascia.name} now sells exactly what is in this file`}
            >
              {result.stalePricesRemoved.toLocaleString('en-GB')} prices from an earlier {result.fascia.name} feed were
              removed. {result.productsDelisted.toLocaleString('en-GB')} products are now on sale at none of our sites,
              so they won't be checked. Their past prices are kept, and a later feed that has them brings them straight
              back.
            </Alert>
          )}

          {result.priceHidden > 0 && (
            <Alert
              tone="info"
              title={`${result.priceHidden.toLocaleString('en-GB')} product${result.priceHidden === 1 ? ' has its' : 's have their'} price hidden`}
            >
              The feed says our site doesn't show customers a price (
              <span className="mono">price_visible=FALSE</span>), so there is nothing to compare.
            </Alert>
          )}

          {result.outOfStock > 0 && (
            <Alert
              tone="info"
              title={`${result.outOfStock.toLocaleString('en-GB')} product${result.outOfStock === 1 ? ' is' : 's are'} out of stock`}
            >
              They are still listed on All products, as <strong>We're out of stock</strong>, with the price in the feed.
              They are not checked at competitors unless another of our sites has them in stock.
            </Alert>
          )}

          <Card
            title="Stock, as the feed puts it"
            subtitle="How many products the file gives each of these"
          >
            <div className="spec-grid">
              {Object.entries(result.availability).map(([state, count]) => (
                <div className="spec" key={state}>
                  <div className="spec__key">{state}</div>
                  <div className="spec__value">{count.toLocaleString('en-GB')}</div>
                </div>
              ))}
            </div>
          </Card>

          {result.errors.length > 0 && (
            <Card title="Rows that couldn't be read" subtitle="Everything else in the file was imported" bodyless>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th style={{ width: 90 }}>Row</th>
                      <th style={{ width: 180 }}>ID</th>
                      <th>Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.errors.map((row) => (
                      <tr key={`${row.row}-${row.id ?? ''}`}>
                        <td className="num mono">{row.row}</td>
                        <td className="mono">{row.id ?? '—'}</td>
                        <td className="small">{row.error}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
