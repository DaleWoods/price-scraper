import { Alert, Card } from '../components/ui';

/**
 * The user guide.
 *
 * Written for whoever is actually running price monitoring rather than for a
 * developer: what each page is for, what the numbers mean, and the handful of
 * things that will otherwise waste an afternoon. Kept in the app rather than in
 * a wiki so it ships with the behaviour it describes.
 *
 * KEEP THIS UPDATED. Any change to how a page works, what a number means, or
 * what a file must contain belongs here in the same commit as the change.
 */

/** Shown at the foot of the page so staleness is visible rather than assumed. */
const GUIDE_UPDATED = '25 December 2026';

function Section({
  id,
  title,
  subtitle,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <div id={id} style={{ scrollMarginTop: 90 }}>
      <Card title={title} subtitle={subtitle}>
        {children}
      </Card>
    </div>
  );
}

function Term({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="guide-term">
      <div className="guide-term__label">{label}</div>
      <div className="guide-term__body">{children}</div>
    </div>
  );
}

const CONTENTS = [
  ['what-it-does', 'What this app does'],
  ['start-here', 'Start here'],
  ['pages', 'The pages, one by one'],
  ['prices', 'How prices work'],
  ['matching', 'How matching works'],
  ['runs', 'Reading a scrape run'],
  ['gotchas', 'Things that will bite you'],
];

export function GuidePage() {
  return (
    <div className="page">
      <p className="page__intro">
        How to run price monitoring: what each page is for, what the numbers mean, and the handful
        of things worth knowing before they cost you an afternoon.
      </p>

      <Card title="Contents">
        <ul className="guide-contents">
          {CONTENTS.map(([id, label]) => (
            <li key={id}>
              <a href={`#${id}`}>{label}</a>
            </li>
          ))}
        </ul>
      </Card>

      <Section
        id="what-it-does"
        title="What this app does"
        subtitle="And, just as usefully, what it does not"
      >
        <p>
          It compares <strong>our</strong> price for a product against what competitors charge for
          the same thing, and shows where we are undercut.
        </p>
        <p>
          Our prices come from the <strong>Google Shopping feed</strong> each of our sites already
          sends — the same prices customers see. Competitor prices are read from their public
          product pages. Nothing here changes a price anywhere; it only reports.
        </p>
        <p className="small muted" style={{ marginBottom: 0 }}>
          It does not price-match, publish, or push anything back to SAP or Hybris.
        </p>
      </Section>

      <Section id="start-here" title="Start here" subtitle="Check prices — three ways in">
        <p>
          Everything happens on <strong>Check prices</strong>. There are three boxes, for one
          product, a list, or everything we sell.
        </p>
        <Term label="One product">
          Paste a product's address from Goldsmiths, Mappin &amp; Webb or Watches of Switzerland, or type
          its SKU, its manufacturer reference or its barcode, and press <strong>Check prices</strong>. The
          app reads the product from our own website — name, brand, picture, price and reference — so there
          is nothing else to type. It then looks for the <strong>exact same product</strong> at each
          competitor and lists their price, whether that is cheaper or dearer than ours and by how much,
          whether they have it in stock, and a <strong>View</strong> button that opens their page. About
          fifteen seconds; prices appear as each competitor answers.
        </Term>
        <Term label="A list of products">
          Choose a CSV or text file. It can be a plain list — one value per line — of SKUs, references or
          barcodes in any mix, or a spreadsheet saved as CSV, in which case only the columns headed like an
          identifier (SKU, ID, GTIN, EAN, barcode, MPN, reference) are read. Press{' '}
          <strong>Check … products</strong>. The app first finds each one on our sites, then checks them
          all at every competitor, and shows one row per product with a column per competitor: each price
          is a link to their page, red where they are cheaper than us. <strong>Download CSV</strong> gives
          the same table as a spreadsheet. Anything it could not find on our sites is listed separately —
          usually a typo, or a barcode for a product we have not imported (our website does not show
          barcodes, so those can only be found once a feed has brought them in). Up to 5,000 at a time;
          a long list takes a while, and the page can be left and reopened from Recently checked.
        </Term>
        <Term label="Everything we sell">
          <strong>Collect today's feeds</strong> fetches the day's Google feed for each of our sites from
          the FTP location and imports it — the products live on each site, with their prices. The
          Goldsmiths feed is close to 400 MB, so this takes a few minutes; it carries on if you leave the
          page. Pressing it twice does no harm: a file already imported is recognised and not even
          downloaded again.{' '}
          <strong>Check every product now</strong> then checks the whole range at every competitor. That
          is the long one — hours the first time, while each competitor's product pages are read — and it
          is what the nightly job does by itself once it is switched on, which is a setting in Render
          rather than a button here (Admin → Nightly job says how). Leave this page open on a
          computer that stays awake while it runs: on the free hosting plan the app goes to sleep when
          nobody is using it (see <em>Things that will bite you</em>). If the app is restarted or goes
          to sleep part-way, the check carries on by itself when it is back. Results are on{' '}
          <strong>All products</strong>.
        </Term>
        <p className="small muted" style={{ marginBottom: 0 }}>
          A competitor shown as <em>Not sold there</em> (or a dash) was checked and does not list that exact
          product. <em>Couldn't check</em> means their site turned the check away. Nothing is ever shown
          because it merely looks similar.
        </p>
      </Section>

      <Section id="pages" title="The pages, one by one">
        <Term label="Price comparison">
          Our price against each competitor's most recent observed price. Pick which of our sites
          you are comparing with using <strong>Our site</strong> — prices differ between them, so
          every figure on the page follows that choice. <strong>They are cheaper</strong> is the
          column that needs action. Click any row to open <strong>Competitor coverage</strong>: every
          enabled competitor, not just the ones a price was found for. A priced row shows the price,
          its URL and where it stands against ours; anything else shows a plain-English reason —
          not listed, doesn't stock the brand, found but rejected, a candidate awaiting review, or
          the last scan's error. If every enabled competitor comes back negative, a banner says so
          plainly rather than leaving you to infer it from an empty table. Below that sits a{' '}
          <strong>Price trend</strong> chart of how each competitor's price has moved, and the full
          observation history.
          <br />
          <br />
          Every "Seen" figure — on this table, in the drawer, and beside the headline{' '}
          <strong>Best competitor</strong> price — is coloured by age: plain for a price observed in
          the last 3 days, amber from 3 days, and bold red from 14 days. There is no scheduler yet, so
          a price is only as current as the last run that touched it; the colour is what stops an
          old figure from reading as today's. Hover it for the exact date.
          <br />
          <br />
          Each row carries two actions. <strong>Scan</strong> runs that one product against every
          enabled competitor there and then — the quickest way to check whether a product you know
          a competitor stocks is actually being picked up. <strong>Delete</strong> removes the
          product itself, along with our price for it and every competitor price and match recorded
          against it.
          <br />
          <br />
          There are three scales of clearing up. <strong>Remove</strong>, beside a competitor's price
          in the row detail, drops that one competitor's price for that one product.{' '}
          <strong>Clear comparisons</strong>, at the top of the page, throws away every recorded
          competitor price and match while keeping the products.{' '}
          <strong>Delete all products</strong> empties the catalogue entirely — the start-from-scratch
          button. Your competitors and their settings survive all three, and so does the match going
          with the price: leaving it behind would have the next run record the same stale figure
          straight back. What is never thrown away: your products and your own prices, which come
          from the feed rather than from scraping, and anything you have <em>rejected</em> in Match
          review, so clearing a comparison never re-opens a candidate you have already turned down.
        </Term>
        <Term label="Every competitor, side by side">
          The comparison table has two layouts. <strong>Summary</strong> gives one row per product
          measured against the <em>cheapest</em> competitor — the right headline, but it hides the
          shape of things: one rival undercutting you by a pound reads exactly like five
          undercutting you by two hundred. <strong>Every competitor</strong> puts a column per
          retailer, so every price sits side by side.
          <br />
          <br />
          Prices are coloured the same way throughout: <strong>red where they are cheaper than
          us</strong>, green where they are dearer, plain where it is level. A dash means that
          retailer has no price recorded for that product — which is not the same as a price of
          nothing, so the cell is left empty rather than showing a zero. The percentage underneath
          each price is how far our price sits from theirs.
          <br />
          <br />
          <strong>Export CSV</strong> follows whichever layout you are in and carries a column per
          competitor, so the file is the full side-by-side picture rather than just the cheapest.
          <br />
          <br />
          The <strong>search box takes a SKU, a product name, a brand, a barcode or a manufacturer
          reference</strong>. Barcodes and references are matched however they are written: a
          reference with dots, dashes or spaces finds the same product as one without, and a barcode
          typed without its leading zero still finds it. The barcode is usually the quickest way to
          a single product, since it is the one identifier that does not change between us and a
          competitor.
        </Term>
        <Term label="Based on — the line above every page">
          The first thing anyone asks of a percentage is how much it is drawn from, so every
          analytical page says so before the question comes. It gives the number of products
          actually compared against the number we price, how many competitors are producing prices,
          how old those prices typically are, and when the last scan finished.
          <br />
          <br />
          This matters more than it looks. "63% of the range is beaten" means something very
          different depending on whether it is 63% of everything we sell read last night, or 63% of
          a tenth of it read a fortnight ago. The strip <strong>turns amber</strong> when coverage
          is thin or the prices are getting old — which is exactly when you want to know before
          quoting anything from the page.
        </Term>
        <Term label="Cheaper elsewhere, but nobody can buy it">
          Products where the only competitor beating us on price is <strong>out of stock</strong>.
          For as long as that lasts there is no cheaper <em>buyable</em> alternative, which is an
          argument for holding a price rather than following one down.
          <br />
          <br />
          Deliberately narrow: if any competitor who <em>does</em> have stock already beats us, the
          product is left out however many others are unavailable. A customer could still buy it
          cheaper elsewhere, so nothing has moved in our favour and the window is imaginary.
        </Term>
        <Term label="Market position">
          The strategic view. <strong>Price comparison</strong> and <strong>What moved</strong> are
          per product — the right unit when someone is about to change a price. This one is for
          deciding a range or going into a supplier conversation: not "this watch is £40 dearer" but
          "we are above the market on three quarters of this brand, and it has been getting worse".
          <br />
          <br />
          Everything is measured against the <strong>cheapest in-stock competitor</strong> for each
          product, because that is the price a customer compares us to. An out-of-stock listing is
          left out — an unbuyable price is not a competitive position. The breakdown comes by brand,
          by category, and by competitor; the per-competitor view uses every product you both sell
          rather than only the ones they win, so it answers "how does this retailer price against
          us" rather than "where do they beat us".
          <br />
          <br />
          <strong>Read the coverage figure before the percentages.</strong> They describe only the
          products we can actually compare. A product nobody has priced is not a tie, and folding
          those in would flatter every number on the page — so they are counted separately and the
          page warns when they outnumber the compared ones.
          <br />
          <br />
          <strong>Is the position real, or a promotion?</strong> is the panel to read before
          trusting any of the figures above it. "We are cheaper" means something entirely
          different depending on who is discounting: cheaper at full price against their full price
          is a position you hold, while cheaper only because <em>we</em> are running a sale reverses
          the week it ends. The same comparison is split four ways — neither side on promotion, us
          only, them only, both — and the four add up to the headline rather than describing a
          different set of products. A range that looks healthy but sits mostly under "we are on
          promotion" is in a temporary position, not a good one.
          <br />
          <br />
          <strong>New lines nothing has compared yet</strong> lists products live on the site with
          no competitor price at all, newest first, and says which of three things is holding each
          one up: nothing has looked for it, nothing exact has been found, or it is
          matched and simply not scanned yet. Discovery runs now reach uncovered products before
          ones already priced, so this list drains on its own — but a line that went live today and
          matters commercially is visible immediately rather than hiding as a blank row among
          thousands.
          <br />
          <br />
          The weekly chart is drawn on a 0–100 scale rather than fitted to the data, so a high but
          steady figure looks high and steady instead of dramatic. It is reconstructed from what we
          observed each week, and our own price history only begins from when we started keeping it
          — so the earliest weeks assume our current price applied then.
        </Term>
        <Term label="What moved">
          The morning page. <strong>Price comparison</strong> tells you where you stand;{' '}
          <strong>What moved</strong> tells you what changed to put you there, which is usually the
          more useful question. A competitor cutting their price and us raising ours leave exactly
          the same gap and call for opposite responses, so both sides are listed and labelled —{' '}
          <em>Us</em> or the competitor's name.
          <br />
          <br />
          The colour follows <strong>what it means for us</strong>, not which way the price went. A
          rival getting cheaper is red however pleased they are about it; a rival getting dearer is
          green. Our own changes are grey, because moving our own price is a margin decision rather
          than a win or a loss. The tiles along the top count everything in the period even when you
          have filtered the list below, so the headline figures always describe the whole picture.
          <br />
          <br />
          <strong>Export CSV</strong> gives you the same list as a file to send on. One caveat worth
          knowing: our own price changes are only recorded from the point that history started being
          kept, so the first few days will look light on our side. Competitor prices go back as far
          as we have been scanning them. For one product's full history as a chart, open it on{' '}
          <strong>Price comparison</strong>.
        </Term>
        <Term label="Alerts">
          Three things raise one, all of them automatically as runs find them — nothing here is
          typed in by hand:
          <br />
          <br />
          <strong>Undercut</strong> — a confirmed competitor price has dropped below ours at one of
          our sites. This one is per site, since we charge different prices at each.{' '}
          <strong>Price drop</strong> — a competitor cut <em>their own</em> price sharply, measured
          against what we last saw them charging. It does not necessarily mean they are cheaper than
          us; it means something moved and may be worth a look.{' '}
          <strong>Listing gone</strong> — a product we had matched is showing out of stock there, or
          the page has gone entirely.
          <br />
          <br />
          Undercut and Listing gone <strong>resolve themselves</strong> the moment they stop being
          true, so you never need to check whether an old one still stands. A price drop is a
          moment in time rather than an ongoing state, so it stays until acknowledged.{' '}
          <strong>Acknowledging</strong> only marks that you have seen it; it touches no price or
          match. The badge beside Alerts, under More, counts open alerts.
          <br />
          <br />
          How big a difference is worth raising one is set under <strong>Admin → Alert
          thresholds</strong>. An undercut has two figures, a percentage and an amount, and{' '}
          <strong>both</strong> must be met — leave either at zero to ignore it. Both start at zero,
          so out of the box every undercut alerts, which is noisy against a full catalogue: a penny
          off a five-figure watch is not news.
        </Term>
        <Term label="Flagged — the page changed">
          A confirmed match stores the competitor's web address, and we go back to it every night.
          Addresses get reused: a retailer can redirect an old one to a replacement model, or reuse
          the same link for next season's version. If that happens we would carry on recording that
          price against your product, and nothing would look wrong — a plausible price is
          indistinguishable from a correct one.
          <br />
          <br />
          So every time we read a page we check the <strong>barcode on it still matches the barcode
          on our product</strong>. If it does not, no price is recorded and the match is flagged.
          That page is set aside for good, and the next check of the product looks for the right
          one.
          <br />
          <br />
          A page that publishes no barcode at all is left alone — silence is not disagreement, and
          plenty of pages carry no identifier.
        </Term>
        <Term label="Scrape runs">
          Start a run and see what each one did. <em>Prices</em> re-checks products already matched;{' '}
          <em>Discovery</em> looks for new matches; <em>Both</em> discovers first and then prices,
          so a match found by a run is priced by that same run. Every target produces a row, so a
          competitor changing their page layout shows up as an error rather than a silently wrong
          price. Runs can be deleted individually or cleared in bulk — recorded prices are always
          kept.
          <br />
          <br />
          A run scans up to three competitors at once rather than one after another, so a run
          against several competitors finishes in roughly the time of the slowest one rather than
          the sum of all of them. Each competitor's own requests are still spaced out exactly as
          before — this only overlaps waiting on <em>different</em> competitors, it does not scan
          any one of them any less politely.
          <br />
          <br />
          Most competitor pages publish their price in the page itself, so a scan reads them with a
          plain web request and only starts a full browser for the pages that genuinely need one —
          where the price is filled in by the site's own JavaScript after loading. That is most of
          why a run is quicker now, and it is a large saving in what the app costs to run, since a
          browser is by far the most expensive thing it does. Admin's{' '}
          <strong>Test a product URL</strong> panel names which route a page took, so a competitor
          that always needs the browser is visible rather than guessed at.
          <br />
          <br />
          You do not need this page for day-to-day comparison. Everything in the latest Google feeds —
          which is what is live and sellable on our sites, not the whole master catalogue — is
          checked against every enabled competitor by the nightly job. This page is for checking
          something <em>now</em>.
          <br />
          <br />
          A run can be scoped three ways. Putting a <strong>SKU, barcode or manufacturer
          reference</strong> in the single-product box — or pasting the product's own page URL on our
          site into the box beside it — scopes the run to that one product, which is how you test
          whether something you know a competitor lists gets picked up. A URL that isn't in the last
          imported feed says so rather than guessing. <strong>Uploading a list</strong> scopes it to
          exactly that batch instead. The file can be a plain list (one per line, or comma or tab
          separated) of SKUs, barcodes or references in any mix, or a spreadsheet export with a
          header row — in which case only the columns named like an identifier (id, SKU, GTIN, EAN,
          barcode, MPN, reference) are read and titles and prices are ignored, so a Google feed file
          can be uploaded as it is. Anything in the file that doesn't match a product we hold is
          reported once the run starts rather than silently dropped, so a typo doesn't just quietly
          vanish from the batch. The products must already be in the app — from a feed or added by
          hand — because there is nothing to compare a competitor's price with until we hold ours.
          <br />
          <br />
          A list of more than 50 products is handled like the nightly job: each competitor's
          catalogue is read (as far as it has not been already) and the listed products are matched
          against it by barcode. That is far quicker than looking for several thousand products one
          at a time. A shorter list, or a single product, is looked for directly, so a quick check
          gets a quick answer. All three
          scoped modes look at their product(s) whether or not they already have candidates, so you
          can re-check the same ones as often as you like. Only enabled competitors are ever scanned.
          <br />
          <br />
          A scoped run — one product, one URL, or an uploaded list — searches each competitor's{' '}
          <em>already-cached</em> list of URLs rather than re-reading their sitemap — some publish
          tens of thousands of them, and walking the whole tree just to check a handful of SKUs
          could take minutes and looked like the run had hung. The cache is normally close enough;
          tick <strong>Re-harvest first</strong>, which appears once a run is scoped, only when a
          competitor's listing is new enough that it might not be cached yet. A run against the
          whole catalogue always re-reads every sitemap, which is what keeps the cache current the
          rest of the time.
          <br />
          <br />
          Discovery also does not chase a candidate that will not load. Opening a candidate page is
          tried once, not retried against a competitor's full retry policy — a candidate is a guess,
          and retrying an unproven guess three times over wastes minutes better spent on the next
          one. A competitor that will not respond at all is given a fixed amount of time in total
          before the run moves on to the next competitor, rather than being allowed to run
          indefinitely.
          <br />
          <br />
          <strong>Add a test product</strong>, at the top of the page, puts a single product in by
          hand without waiting on a feed — give it a SKU, brand, name and ideally a barcode or
          manufacturer reference, and it can scan straight away. Those two are what let it be matched
          to a competitor's page with certainty; without either it cannot be matched at all, since
          nothing is matched on its name. A product added this way survives feed imports that do not mention
          it, unlike everything else, because it is a fixture rather than something the feed owns.
          Delete it from Price comparison when you have finished with it.
        </Term>
        <Term label="Import feed">
          Where products and prices come in. One Google feed per site.{' '}
          <strong>The feed is the whole truth for that site</strong>: whatever is in the file is
          what we hold, and anything missing from it stops being tracked. The one exception is a
          product added by hand on Scrape runs, which is kept because no feed will ever mention it.
        </Term>
        <Term label="Admin">
          Setup and housekeeping, all in one place. It holds what is actually in the database;{' '}
          <strong>Competitors</strong>, the retailers we watch; their logos;{' '}
          <strong>Can we read each competitor?</strong>, which says whether a site can be read at
          all and by what route; and <strong>Test a product URL</strong>. Nothing here changes a
          price or starts a run.
          <br />
          <br />
          <strong>Competitor catalogues</strong> shows, for each competitor, how many product pages
          they list, how many have been read so far, how many of those carry a barcode, and how many
          of our products are matched there. Look here first when a price you expected is missing:
          if <em>Read so far</em> is not yet complete, their catalogue simply has not been read that
          far; if it is complete and the product is still unmatched, they do not list it — or list
          it without a barcode or reference we can match, which is never guessed at.
          <br />
          <br />
          <strong>System status → Server memory</strong> says how much memory the server has, and
          the cap the app puts on its own working memory so that it stays inside it. It should read
          something like <em>512 MB — the app's working memory is capped at 275 MB</em>. If it says
          the app <em>has not been told this limit</em>, the app can run out of memory part-way
          through a long check and be restarted by the hosting platform — report that rather than
          live with it.
          <br />
          <br />
          <strong>Nightly job</strong> is the one to check first if anything looks out of date. It
          collects the day's feeds and then scans competitors, in that order, so the catalogue is
          current before any price is compared. The panel says plainly when it last ran — and warns
          when that was over a day ago, because an unattended job that has quietly stopped is
          otherwise invisible: the comparison carries on showing prices, they just stop being
          today's. <em>Run it now</em> does the same work on demand without affecting the schedule.
          <br />
          <br />
          <strong>Daily feeds</strong> collects the Google feeds straight from the location they are
          already delivered to, so nobody has to upload them. Press <em>Collect feeds now</em> and it
          takes the newest file for each site and imports it; running it twice costs nothing, because
          a file already imported is recognised and skipped.
          <br />
          <br />
          This matters for more than the saved upload. A feed that reaches us via somebody's desktop
          has usually been opened in Excel on the way, and Excel quietly rewrites a long barcode as{' '}
          <span className="mono">7.32E+11</span> — in our first Goldsmiths feed that destroyed 263 of
          266 of them. A barcode is the strongest way to tell that a competitor's listing is the same
          product as ours, far better than matching on the name, so losing it costs real accuracy.
          Taken straight off the server the file is untouched, and the panel reports how many
          products arrived carrying a usable barcode.
          <br />
          <br />
          <strong>Can we read each competitor?</strong> is the one to start with. Every competitor
          but one was set up <em>without internet access</em>, so nothing about them has ever been
          confirmed against a real site — the check visits each one for real and says whether we are
          allowed in, whether we can find their products, and whether we can read a price. It takes
          about half a minute per competitor and shows the prices it read, so you can open a page
          and compare. One warning: if <em>every</em> competitor comes back unreachable, that is
          this app's own internet access rather than the retailers, and nothing should be concluded
          about any of them until that is sorted.
          <br />
          <br />
          Adding a competitor is a JSON file in the <span className="mono">competitors</span>{' '}
          directory plus <em>Re-sync from config</em> — never a code change. Toggle one off to
          exclude it from runs without losing its history. <em>Test a product URL</em> fetches a
          single page and shows exactly what was extracted, which is the quickest way to tell a
          layout change from a genuine absence; it stores nothing. If the site refuses that page, it
          also says what refused us, names the protection product where it identifies itself, and
          tells you what would actually get past it.
        </Term>
        <Term label="Scrape health">
          One row per competitor: how much of what we asked them actually worked, what is failing,
          and when each last produced a price. This is the page to open when you suspect a
          competitor has quietly broken rather than simply having nothing to sell us.
          <br />
          <br />
          <strong>Read the percentage carefully — it is not a share of your catalogue.</strong> Most
          of our range is not carried by most competitors, so the great majority of targets are
          never asked about at all. Those appear as <strong>Not stocked</strong> and are deliberately
          left out of the percentage, which counts only pages we genuinely tried to read. A
          competitor showing <strong>not scanned</strong> has had nothing attempted in the window,
          which is a different thing from failing everything. A run declined by a competitor's{' '}
          robots.txt is listed separately for the same reason: honouring their rules is the system
          working, not a fault.
          <br />
          <br />
          What deserves attention is a competitor that was working and stopped —{' '}
          <em>Page layout changed</em> or <em>No price on the page</em> mean their site moved and our
          configuration needs a look.
          <br />
          <br />
          When a site refuses us, the table says <strong>which kind of refusal</strong>, because
          they are not the same problem and three of them are cheap to fix.{' '}
          <em>Rate limited</em> and <em>refused outright</em> are ours: we asked too fast, or we did
          not look like anything they recognise. Slow that competitor down, or give the app a real
          contact address, and they will very often serve us happily.{' '}
          <em>Bot challenge</em> and <em>soft block</em> are a gate on what we are rather than how
          we behave, and no amount of politeness clears them — those are a decision about whether
          the source is reachable at all.{' '}
          <em>Legally blocked</em> and <em>needs an account</em> are final. A <em>soft block</em> is
          worth knowing about on its own: the site returns a perfectly normal page that simply is
          not the product page, which otherwise looks exactly like a layout change and sends you
          hunting for a selector that was never wrong.
          <br />
          <br />
          If a paid <strong>unblocking service</strong> has been set up, a site that refuses us can
          be read through it — but only where that could actually work. A rate limit is never
          retried that way, because the fix is to slow down rather than to pay; nor is a legal block
          or a login wall, because nothing gets past those. Only pages we have already confirmed as
          the right product can use it, never the speculative candidates discovery opens, and each
          run has a hard ceiling on how many paid requests it may make. With no service set up,
          nothing here costs anything and every request goes out from the app itself.
        </Term>
      </Section>

      <Section id="prices" title="How prices work" subtitle="Per site, and taken from the feed">
        <Term label="A price belongs to a site, not to a product">
          The same watch can be a different price at Goldsmiths and at Mappin &amp; Webb. Each site's
          feed sets its own price, and every page that shows "our price" asks you which site you
          mean. A product with no price at the selected site reads as awaiting a price rather than
          quietly borrowing another site's.
        </Term>
        <Term label="Sale prices">
          Where the feed carries a <span className="mono">sale_price</span> that is genuinely
          cheaper <em>and</em> currently active, that becomes our price and the regular price is kept
          as the struck-through "was". A sale scheduled for next month is not applied early, and a
          "sale" that is not actually cheaper is ignored.
        </Term>
        <Term label="Prices are VAT inclusive">
          Feed prices are gross, which is what a customer pays and what competitor sites display, so
          the two are directly comparable.
        </Term>
        <Term label="Products with no visible price">
          Rows marked <span className="mono">price_visible=FALSE</span> get no price recorded —
          there is nothing for a customer to compare against.
        </Term>
        <Term label="Out-of-stock products">
          A row whose <span className="mono">availability</span> is not an in-stock value — out of
          stock, preorder, backorder — gets no price recorded either, the same as a hidden price:
          only what is actually sellable is worth comparing. This is checked separately from{' '}
          <span className="mono">price_visible</span>, since a feed can mark something visible and
          out of stock at the same time. A product with no price anywhere is treated as
          discontinued: it drops out of scans and the comparison, though its price history is kept,
          and it comes straight back the moment a later feed lists it in stock again.
        </Term>
      </Section>

      <Section id="matching" title="How matching works" subtitle="Exact matches only">
        <p>
          A competitor's page counts as our product only when it carries the{' '}
          <strong>same barcode</strong>, or the <strong>same manufacturer reference</strong> on a
          page that also names the brand. Nothing else is shown — not a similar name, not the same
          model in another dial colour. A near-miss presented as a comparison is worse than none, so
          there is nothing to review and no queue to work through.
        </p>
        <p>
          References are compared on their letters and digits, and without a brand's one- or
          two-letter prefix: Goldsmiths writes the Omega reference 210.30.42.20.04.001 as{' '}
          <span className="mono">O21030422004001</span>, Berry's as{' '}
          <span className="mono">21030422004001</span>, and both are the same watch.
        </p>
        <p>
          Our own website shows the reference but not the barcode; Ernest Jones and H.Samuel show
          the barcode but not the reference. So once a product has been matched by reference at a
          retailer that shows both, its barcode is taken from there and used to look at Ernest Jones
          and H.Samuel too.
        </p>
        <p className="small muted" style={{ marginBottom: 0 }}>
          Each competitor's product pages are also read and remembered over time — their
          catalogue — so a product checked later is often matched straight from what is held, with
          no further request to the competitor.
        </p>
      </Section>

      <Section id="runs" title="Reading a scrape run">
        <Term label="OK">
          The competitor was searched or a price page was fetched, and nothing went wrong. For a
          price target that means a price was recorded. For discovery it can also mean a listing
          was found, opened and <em>rejected</em> — brand not identified, a different EAN published,
          or too little in common with our record. Read the <strong>Detail</strong> column: it
          names the candidate URL tried and exactly why it did not stick, rather than leaving a
          rejected candidate looking identical to nothing having been found at all.
        </Term>
        <Term label="Skipped">
          Nothing was even tried. Either the competitor does not stock the brand, or no candidate
          URL in their sitemap resembled the product closely enough to be worth opening. Most of
          our range is not carried by most competitors, so this is the normal majority. During a
          full run it also counts catalogue pages that turned out not to be a product, or that have
          gone.
        </Term>
        <Term label="Catalogue: read … page(s)">
          One line per competitor on a full run, saying how many of their product pages were read
          this time, how many were products, and how many are still to read on a later run. The
          first full run against a new competitor is the long one — every page they list, a page
          every couple of seconds — and it stops after five hours and carries on the next night.
          If a competitor refuses five pages in a row the reading stops for that run and the line
          says so, rather than pressing on.
        </Term>
        <Term label="Matched from the stored catalogue">
          How many of our products were matched against what has been read — by barcode or
          reference, and by title — and how many of those were priced there and then without
          another request to the competitor.
        </Term>
        <Term label="Blocked by robots.txt">
          The competitor's rules do not permit that page. We honour that rather than working around
          it.
        </Term>
        <Term label="Listing 404s">
          A page we previously matched has gone. Usually the product was discontinued; occasionally
          the URL moved and the match needs re-making.
        </Term>
        <Term label="Layout changed / no price found">
          The page loaded but we could not read a price from it. This is the one that needs
          attention — use <em>Test a product URL</em> on the Admin page to see what came back.
        </Term>
      </Section>

      <Section id="gotchas" title="Things that will bite you">
        <Alert tone="warn" title="Never open a feed in Excel before uploading it">
          Excel rewrites long numbers as scientific notation — a barcode becomes{' '}
          <span className="mono">7.32E+11</span> and is destroyed. In the first feed we received,
          263 of 266 barcodes were ruined this way. Barcodes are the strongest matching signal we
          have, so this single habit costs more accuracy than anything else. Export the file and
          upload it untouched.
        </Alert>
        <Alert tone="info" title="A feed replaces everything for its site">
          Importing a feed with five products means that site now sells exactly those five. Anything
          missing from the file stops being scanned and disappears from the comparison. This is
          deliberate — it is how the app follows your latest file — but it does mean a partial
          export looks like a catalogue collapse. Recorded price history is never deleted, and a
          product returning in a later feed comes straight back.
        </Alert>
        <Alert tone="info" title="A scan only looks at enabled competitors">
          A single-product scan that finds nothing usually means the retailer you had in mind is
          switched off, not that they do not list the product. Enable them on Admin → Competitors
          first. A competitor configured as not stocking that brand is skipped too, and says so in
          the run detail.
        </Alert>
        <Alert tone="warn" title="'OK' in a run does not always mean a match was made">
          The status only says nothing went wrong technically — the competitor's page loaded, or
          their listing was opened and read. It does not promise a price was recorded. A test scan
          that finds a plausible page but rejects it (wrong or missing brand, a different EAN, too
          little in common with our record) still reports "ok", with the reason spelled out in the
          run's Detail column. If a product you know is stocked shows nothing on Price comparison,
          check that Detail column before assuming the scan failed.
        </Alert>
        <Alert tone="info" title="The first full run against a competitor takes hours — that is the catalogue being read">
          A competitor lists somewhere between four and eight thousand product pages — in December
          2026, Beaverbrooks about 7,800, Ernest Jones about 7,100 and Fraser Hart about 4,300. Each
          competitor's pages are read one at a time, with a pause of at least a second after every
          page, so the first complete read of all three should take four to five hours with the three
          running side by side. It only happens once: after that a night's work is the matched
          products (for today's price), any pages new to their sitemap, and a seventh of the rest.
          Watch progress under Admin → Competitor catalogues rather than waiting on the run.
          <br />
          <br />
          That figure comes from a test server held to the free hosting plan's limits (512 MB of
          memory, a tenth of a processor) on 25 December 2026, reading saved copies of real product
          pages: about 90 pages a minute across the three. The same test before the changes made
          that week managed under 7 a minute — two days of reading rather than an evening — with the
          app unable to answer anything for up to 14 seconds at a time. What limits it now is the
          pause left between requests to each competitor, not the server. The live app has not yet
          completed a full read, so treat four to five hours as the expectation, not a promise.
        </Alert>
        <Alert tone="warn" title="On the free hosting plan the app goes to sleep when nobody is using it">
          Render's free plan stops the app after 15 minutes without anybody using it, and starts it
          again — which takes about a minute — the next time somebody opens it. A check that is
          running when it stops is cut off. It carries on by itself about a minute after the app is
          back, from what it had already read; you do not need to press anything. (It gives up if it
          was cut off more than a day ago, or has been cut off a dozen times in a day — press{' '}
          <strong>Check every product now</strong> again then. A check you limited yourself on Scrape
          runs is not picked up.)
          <br />
          <br />
          But nothing at all happens while the app is asleep. So for a check that takes hours, leave
          Check prices or All products open in a browser on a computer that stays awake. The page
          asks for progress every few seconds, and that counts as the app being used. A phone or
          laptop that goes to sleep stops asking. The nightly job is caught by the same thing:
          nobody is using the app at three in the morning, so on the free plan it only runs if the
          app happens to be awake then, or is opened within four hours
          afterwards. A paid plan does not sleep.
        </Alert>
        <Alert tone="info" title="A retailer's own stock number is not a mismatch">
          Ernest Jones and H.Samuel publish their own stock number where the manufacturer's
          reference would normally go. It will never equal ours, and that means nothing — those
          products match on the barcode instead. Only a page showing a <em>different barcode</em>{' '}
          from ours is flagged as the wrong product.
        </Alert>
        <Alert tone="warn" title="Competitors block their own search pages">
          Every competitor we have checked disallows their site search in robots.txt. Finding their
          listings therefore relies on the sitemaps they publish for crawlers. If a competitor
          neither allows search nor publishes a usable sitemap, we cannot read their prices, and the
          right answer is to drop that source rather than work around the block.
        </Alert>
        <Alert tone="info" title="Access detail looks alarming the first time, and mostly is not">
          Expanding a row shows what the site's robots.txt actually permits.{' '}
          <strong>Their search showing as disallowed is the expected result</strong>, not a failure
          — retailers close their own search because it is expensive to serve and worthless to
          index, and it is precisely why we read the sitemaps they publish for crawlers instead.
          What matters is the line above it: whether <strong>product pages</strong> are allowed, and
          whether their sitemap yields URLs. A handful of unusable sources still leaves plenty to
          compare against — the question is whether enough competitors work, not whether all of
          them do.
        </Alert>
        <Alert tone="info" title="Unreachable can mean where the app is running, not the retailer">
          Both checks report what <em>this deployment</em> can reach. Some retailers refuse traffic
          from data centres, so a site that is fine in a browser on your desk can read as{' '}
          <span className="mono">HTTP 403</span> or a timeout from the server. That is a hosting
          question rather than a verdict on the retailer, and it is worth re-checking before writing
          a source off.
        </Alert>
        <Alert tone="warn" title="'Cannot reach the API' can mean the server is waking up or mid-restart">
          On the free hosting plan the app is asleep until somebody opens it, and takes about a
          minute to wake. The platform also restarts the app if it stops answering its health check
          for long enough, or uses more memory than it is allowed — which is what happened on
          17 November 2026, when every competitor was read at once. Either way a page load can get a
          plain "server unavailable" response instead of real data, which shows here as a short,
          clear error rather than anything from the failed page itself. Waiting a minute and
          reloading is usually all that is needed; if it persists, that is worth reporting, not
          something to work around.
        </Alert>
        <Alert tone="info" title="The price trend chart has one real line and one reference line">
          Competitor prices accumulate a genuine history — every observation is kept, so the chart's
          competitor lines are real. Our own price does not: each feed import overwrites it, so there
          is only ever a current figure, never a past one. The dashed line is that current price
          shown for comparison, not a claim about what it used to be.
        </Alert>
        <Alert tone="info" title="An alert is per site, like everything else about price">
          The same competitor can undercut Goldsmiths without undercutting Mappin &amp; Webb, since
          each of our sites charges its own price. An alert always names which site it is about, and
          resolves for that site alone — the same competitor's price can still be open against one
          site while resolved against another.
        </Alert>
        <Alert tone="warn" title="A red 'Seen' age means re-check before you act on it">
          Nothing re-scrapes a competitor automatically — a price stays exactly as recorded until a
          run touches that product again. A figure 14+ days old (shown bold red) may no longer be
          what the competitor actually charges; re-run <strong>Scan</strong> on that product before
          treating an old "they are cheaper" figure, or an alert built from one, as still true.
        </Alert>
        <p className="small muted" style={{ marginBottom: 0 }}>
          Guide last updated {GUIDE_UPDATED}.
        </p>
      </Section>
    </div>
  );
}
