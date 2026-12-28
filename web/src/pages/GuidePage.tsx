import type { ReactNode } from 'react';
import { Alert, Card } from '../components/ui';
import { STANDING_HELP, STANDING_ORDER, STANDING_WORDS } from '../standing';

/**
 * The user guide.
 *
 * Written for whoever is using the app rather than for a developer: what each
 * page is for, what the words and colours mean, and the handful of things that
 * will otherwise waste an afternoon. Kept in the app rather than in a wiki so
 * it ships with the behaviour it describes.
 *
 * KEEP THIS UPDATED. Any change to how a page works, what a number means, or
 * what a file must contain belongs here in the same commit as the change.
 */

/** Shown at the foot of the page so staleness is visible rather than assumed. */
const GUIDE_UPDATED = '28 December 2026';

function Section({
  id,
  title,
  subtitle,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <div id={id} style={{ scrollMarginTop: 90 }}>
      <Card title={title} subtitle={subtitle}>
        <div className="guide-text">{children}</div>
      </Card>
    </div>
  );
}

function Term({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="guide-term">
      <div className="guide-term__label">{label}</div>
      <div className="guide-term__body">{children}</div>
    </div>
  );
}

const CONTENTS = [
  ['what-it-does', 'What this app does'],
  ['start-here', 'Start here: Check prices'],
  ['reading', 'Reading the table'],
  ['pages', 'The other pages'],
  ['people', 'Signing in, and who can do what'],
  ['matching', 'How it knows it is the same product'],
  ['checks', 'What happens in a check'],
  ['gotchas', 'Things that will bite you'],
];

export function GuidePage() {
  return (
    <div className="page">
      <p className="page__intro">
        What each page is for, what the words and colours mean, and what to expect from a check.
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

      <Section id="what-it-does" title="What this app does">
        <p>
          It puts our price for a product beside the price of <strong>exactly the same product</strong> at each
          competitor: Beaverbrooks, Ernest Jones and Fraser Hart. Beside each price it shows whether it is a sale price,
          whether it is in stock and how soon it is delivered, wherever the product page says so.
        </p>
        <p>
          Our prices come from the Google product feeds of Goldsmiths, Mappin &amp; Webb and Watches of Switzerland, so
          they are the prices customers see. Competitors' prices are read from their public product pages.
        </p>
        <p>
          It only reports. It never changes a price anywhere, and it doesn't say what to do about one.
        </p>
      </Section>

      <Section id="start-here" title="Start here: Check prices" subtitle="One product, a list, or everything we sell">
        <Term label="One product">
          Paste its address from one of our three sites, or type its SKU, manufacturer's reference or barcode, and press{' '}
          <strong>Check prices</strong>. The app finds it on our own website and then looks for the same product at each
          competitor. Each answer appears as it arrives. That is quick where the competitor's page is already known, and
          up to a couple of minutes where their pages have to be searched for it.
        </Term>
        <Term label="A list of products">
          Choose an Excel or CSV file of SKUs, references or barcodes, in any mix, one per row. If the file has headings,
          only the columns headed SKU, ID, GTIN, EAN, barcode, MPN or reference are read; if it has none, the first
          column is. It can hold up to 5,000, but 500 or fewer is much quicker.
          <br />
          <br />
          The answer is one row per product, in the order of your file, with a column for each competitor. Click a tile
          above the table to see only those products. <strong>Download Excel</strong> gives you the same table as a file to send on. You can leave
          the page while it works: the list is under <strong>Recently checked</strong> when you come back.
          <br />
          <br />
          Anything that couldn't be found on our sites is listed separately. It is usually a typing mistake, or a barcode
          for a product the app doesn't hold yet. Our website doesn't show barcodes, so a barcode can only be found once
          a feed has brought it in.
        </Term>
        <Term label="Everything we sell">
          <strong>Collect today's feeds</strong> fetches the day's Google feed for each of our sites and loads it. The
          Goldsmiths file is nearly 400 MB, so this takes a few minutes, and it carries on if you leave the page.
          Pressing it twice does no harm: a file that is already loaded is not loaded again.
          <br />
          <br />
          <strong>Check every product now</strong> then looks for all of it at every competitor. The first time takes
          hours; <a href="#checks">What happens in a check</a> explains why. The results are on{' '}
          <strong>All products</strong>, and fill in while it runs.
        </Term>
      </Section>

      <Section
        id="reading"
        title="Reading the table"
        subtitle="All products and a checked list use the same table, words and colours"
      >
        <h3>Our price</h3>
        <Term label={<span className="tag tag--sale tag--sm">Our sale</span>}>
          Our price is a sale price. The usual price is beside it, crossed out.
        </Term>
        <Term label={<span className="tag tag--oos tag--sm">Out of stock</span>}>
          This site has none to sell. The price is still shown, but nothing is compared with it.
        </Term>
        <Term label="No price in our feed">{STANDING_HELP.no_price}</Term>
        <Term label={<span className="lead">Next day</span>}>
          How soon we deliver, as our product page puts it. It is read for products a competitor sells too, and for
          anything you look up or put on a list.
        </Term>

        <h3>A competitor's price</h3>
        <Term label={<span className="price price--higher">£5,040.00 ↗</span>}>
          Red: they charge less than we do. Click any price to open their page.
        </Term>
        <Term label={<span className="price price--lower">£5,900.00 ↗</span>}>
          Green: they charge more than we do. A price in plain black is the same as ours, or one of us is out of stock,
          so there is nothing to compare.
        </Term>
        <Term label={<span className="gap gap--higher">−10.0%</span>}>
          Their price against ours. This one is 10% below what we charge.
        </Term>
        <Term label={<span className="tag tag--sale tag--sm">Sale</span>}>
          Their price is a sale price. What they charged before is beside it, crossed out, where their page shows it.
        </Term>
        <Term label={<span className="tag tag--oos tag--sm">Out of stock</span>}>
          They list the product but have none to sell. The price is shown but doesn't count as cheaper or dearer.
        </Term>
        <Term label={<span className="lead lead--slower">4-6 weeks</span>}>
          How soon they deliver, and whether that is slower or quicker than us. Ernest Jones is often blank: its delivery
          date only appears in a full browser, and pages are normally read without one.
        </Term>
        <Term
          label={
            <span className="price-age price-age--ageing">
              <span className="price-age__dot" aria-hidden />
              Seen 4d ago
            </span>
          }
        >
          When their page was last read. It turns amber after 3 days and red after 14, because they may have changed the
          price since.
        </Term>
        <Term label="Not sold here">
          We looked for it properly, and nothing they list has the same barcode or manufacturer's reference.
        </Term>
        <Term label="Listed, no price read">
          They list it, but the app couldn't read a price from their page. Click to open it and look.
        </Term>
        <Term label="Couldn't check">
          Their site didn't answer or turned us away, so we can't say whether they sell it.
        </Term>
        <Term label="Not checked yet">Nothing has looked for it there yet.</Term>

        <h3>Where we stand</h3>
        <p className="small muted">
          One line for each product. Our price is compared with the cheapest competitor that has it in stock.
        </p>
        {STANDING_ORDER.map((standing) => (
          <Term key={standing} label={STANDING_WORDS[standing]}>
            {STANDING_HELP[standing]}
          </Term>
        ))}
      </Section>

      <Section id="pages" title="The other pages" subtitle="Those not in the menu itself are under More">
        <Term label="All products">
          Everything one of our sites sells, beside every competitor's price. Choose the site first: Goldsmiths,
          Mappin &amp; Webb and Watches of Switzerland can each charge a different price for the same product. Click a
          tile to see only those products, or narrow it down by brand, category or a search for a name, SKU, reference or
          barcode. <strong>Download Excel</strong> gives you everything your filters select, not only the rows on screen.
          <br />
          <br />
          Click a product for its detail: each competitor's answer and the reason where there is no price, their prices
          over time, and every price ever read. <strong>Check now</strong> checks that one product straight away. Admins
          also see <strong>Remove</strong>, which takes away a competitor's price that is wrong; the next check looks for
          the product there again.
        </Term>
        <Term label="What changed">
          The page to open in the morning. It lists every price that isn't what it was, theirs and ours, over the last 24
          hours or the last 7, 30 or 90 days, along with anything a competitor has sold out of, has back in stock or has
          stopped listing. Click a tile to see one kind of change. <strong>Download Excel</strong> gives you the changes
          your filters select.
          <br />
          <br />
          Each line sets the price now against the price at the start of the period, so a price that was cut and put back
          in between isn't listed. A cut by a competitor is red and a rise is green, because of what it means for us. Our
          own changes are grey.
          <br />
          <br />
          A change can only be seen when their page is read again. The line above the table says how many prices were read
          in the period and how many weren't, so an empty page after a night without a check isn't mistaken for a quiet
          night.
        </Term>
        <Term label="Market position">
          The same comparison for a whole range at once: by brand, by category and by competitor. It also shows how much
          of the picture is down to sale prices, how it has changed week by week, which products are only cheaper
          somewhere that has none in stock, and which have no competitor price and why.
          <br />
          <br />
          The weekly chart uses the prices recorded at the time. For weeks before the app began keeping our own past
          prices, it uses today's.
        </Term>
        <Term label="Alerts">
          Raised by checks, in three kinds. <strong>They're cheaper</strong>: a competitor with the product in stock
          charges less than one of our sites. <strong>Price drop</strong>: a competitor lowered their own price sharply,
          whether or not it is now below ours. <strong>Out of stock or gone</strong>: a competitor ran out, or took the
          page down.
          <br />
          <br />
          The first and last close by themselves when they stop being true. A price drop stays until somebody marks it as
          seen, which takes it off the list for everybody. An Admin sets how big a difference has to be, in{' '}
          <strong>Admin → Alerts</strong>. For "They're cheaper" there are two figures, a percentage and an amount, and
          both have to be met. They start at zero, so every difference raises one, even a penny.
        </Term>
        <Term label="Check history">
          Every check, who started it, and what came of it, product by product. You can also start a check of part of the
          range here, for one competitor or a few products, and add a product by hand to try something that is in none of
          our feeds. A product added by hand stays until an Admin deletes it (open it on All products), or until a feed
          starts listing it.
        </Term>
        <Term label="Import feed">
          For loading a feed file by hand. <strong>Collect today's feeds</strong> on Check prices does the same without
          anybody touching the file, which is safer: see the first warning below.
        </Term>
        <Term label="Admin">
          Only Admins see this page. <strong>People</strong> is where they add and remove everybody else, described{' '}
          <a href="#people">below</a>. <strong>Who did what</strong> lists the last 50 things that were deleted or
          changed, feeds that were loaded, and checks of every product, with who did it and when. Who started any other
          check is on Check history.
          <br />
          <br />
          <strong>System status</strong> says what the app holds and when prices were last read.{' '}
          <strong>Competitors</strong> switches each one on or off; only those switched on are checked or shown.{' '}
          <strong>Nightly job</strong> collects the feeds and checks every product each night, once it has been switched
          on in the hosting settings. If the feeds can't be collected, everything is checked all the same.
          <br />
          <br />
          If a price you expected is missing, look at <strong>Competitor ranges</strong>, which shows how much of each
          competitor's range has been read so far, and <strong>How well each competitor can be read</strong>, which shows
          what is going wrong and how often. <strong>Can we read each competitor?</strong> tries their live sites, and{' '}
          <strong>Test one of their pages</strong> shows exactly what the app sees on a single page.
          <br />
          <br />
          <strong>Start afresh</strong> clears every competitor price, match, alert and check, and keeps our products, our
          own prices and everybody's account.
        </Term>
      </Section>

      <Section id="people" title="Signing in, and who can do what" subtitle="Everybody has an account of their own">
        <Term label="Your account">
          You sign in with your email address and a password only you know. Not even an Admin can see it. You stay signed
          in on that computer until you press <strong>Sign out</strong>, or until 14 days go by without you opening the
          app. To change your password, click your name at the top of any page. On a phone, it's{' '}
          <strong>More → Your account</strong>.
        </Term>
        <Term label="If you forget your password">
          Ask an Admin for a new link, and choose another password with it.
        </Term>
        <Term label="Team">
          Can look at every page except Admin and download from it, check prices, upload lists, collect or import our
          feeds, start any check, add a product by hand, and mark alerts as seen.
        </Term>
        <Term label="Admin">
          Can do all of that. Only an Admin can change settings, delete anything, or decide who can use the app. It's
          worth having two, so that one can let the other back in.
        </Term>
        <Term label="Adding somebody">
          Go to <strong>Admin → People</strong>, type their name and email address, and press <strong>Add person</strong>.
          The app gives you a link to send them, because it doesn't send emails itself. They choose their own password
          with it and they're in. The link works once, for 7 days. <strong>New link</strong> beside their name makes
          another, and the one before it stops working.
        </Term>
        <Term label="When somebody leaves">
          Press <strong>Remove</strong> beside their name. They're signed out straight away and can't sign in again. What
          they did stays under their name in Check history and Who did what.
        </Term>
        <Term label="If no Admin can get in">
          Press <strong>I'm an Admin and I'm locked out</strong> on the sign-in page and follow the steps. They need
          somebody who can change <span className="mono">APP_PASSWORD</span> on the app's Environment page in Render. The
          app password isn't a way for everybody to sign in any more: it makes the first account, and after that it works
          once each time it's changed.
        </Term>
      </Section>

      <Section id="matching" title="How it knows it is the same product" subtitle="Exact matches only">
        <p>
          A competitor's page counts only when it shows the <strong>same barcode</strong>, or the{' '}
          <strong>same manufacturer's reference</strong> and names the brand. A similar name never counts, nor does the
          same model with another dial. So a price you see is always for the same product, and a product can say{' '}
          <em>Not sold here</em> when they do sell it but show neither its barcode nor its reference.
        </p>
        <p>
          References are compared by their letters and digits, however they are written. Omega's{' '}
          <span className="mono">210.30.42.20.04.001</span> is <span className="mono">O21030422004001</span> on
          Goldsmiths, and the two are the same watch.
        </p>
        <p>
          Every time a page is read again, its barcode is checked against ours. If the page has become a different
          product, no price is recorded, the page is set aside, and the next check looks for the right one.
        </p>
      </Section>

      <Section id="checks" title="What happens in a check" subtitle="And why the first one takes hours">
        <p>A check of every product works through each competitor in the same order:</p>
        <ol className="guide-steps">
          <li>
            It reads today's price for everything already found there. This comes first, so prices are up to date even if
            the rest is cut short.
          </li>
          <li>
            It reads the pages in their range that it hasn't read yet, then reads again one in seven of the others, so
            every page is read about once a week.
          </li>
          <li>It compares what it has read with everything we sell, by barcode and reference.</li>
        </ol>
        <p>
          A list is checked in the same order, but only the pages that could hold the products on it are read. Pages
          already read are kept, so a second list from the same brands is much quicker than the first.
        </p>
        <p>
          Beaverbrooks lists about 7,800 pages, Ernest Jones about 7,100 and Fraser Hart about 4,300 (December 2026). Each
          competitor's pages are read one at a time, with a pause of at least a second after each, so that we are not a
          burden on their site. That makes the first check four to five hours. Later ones are much shorter, because
          most of each range has already been read.
        </p>
        <p className="small muted">
          Four to five hours is what we expect from a test on 25 December 2026, on a server with the same limits as the
          live one: about 90 pages a minute across the three competitors. The live app hadn't finished a full check at
          that point.
        </p>
        <Term label="If it runs long">
          Reading a competitor's range stops after five hours and carries on in the next check.
        </Term>
        <Term label="If the app restarts">
          The check carries on by itself about a minute after the app is back, without reading again what it had just
          read. It gives up if it was cut off more than a day ago, or a dozen times in a day. Press{' '}
          <strong>Check every product now</strong> again if so. A check you limited yourself on Check history is not
          carried on. If only the app's database is away for a while, a check waits for it and carries on from where it
          was, though it can take ten minutes to notice.
        </Term>
        <Term label="If their page has gone">
          If it is missing once, their price stays, and opening the product says that their page wasn't there at the last
          check. If it is still missing half a day or more later, the price stops counting and the product is looked for
          on the rest of their site. When none of their pages can be opened, the fault is taken to be their site's, and
          every price stays.
        </Term>
        <Term label="If a competitor turns us away">
          After five refusals in a row the app asks them for nothing more until the next check. What it hadn't got to
          says <em>Couldn't check</em> or <em>Not checked yet</em>, never <em>Not sold here</em>.
        </Term>
        <Term label="Worked, Went wrong, Not tried">
          How Check history counts what it did: each page of theirs it read, and each product of ours it looked for by
          itself. <strong>Worked</strong> means nothing went wrong, which includes finding that they don't sell it.{' '}
          <strong>Went wrong</strong> comes with the reason. <strong>Not tried</strong> means there was no page of theirs
          to try, or they were turning us away.
        </Term>
      </Section>

      <Section id="gotchas" title="Things that will bite you">
        <Alert tone="warn" title="Never open a feed in Excel before loading it">
          Excel rewrites long numbers: a barcode becomes <span className="mono">7.32E+11</span> and is destroyed. In the
          first Goldsmiths feed we received, 263 of 266 barcodes were ruined this way. A product without its barcode can
          only be matched by its reference, so some prices are never found. Collect the feeds with the button on Check
          prices, or upload the file exactly as it was exported.
        </Alert>
        <Alert tone="warn" title="A feed replaces everything for its site">
          Load a feed with five products in it and that site sells exactly those five. Everything else stops being
          checked and leaves All products. Nothing is lost: a product that comes back in a later feed comes back with its
          price history. A product the feed lists as out of stock stays on All products, marked as out of stock.
          <br />
          <br />
          A feed loaded against the wrong site is refused, and nothing changes. The app can tell from the feed's own
          links whose it is.
        </Alert>
        <Alert tone="warn" title="On the free hosting plan the app goes to sleep when nobody is using it">
          It stops after 15 minutes without anybody using it, and takes about a minute to start again when somebody opens
          it. Nothing happens in between, so for a check that takes hours, leave Check prices or All products open on a
          computer that stays awake. A phone or laptop that goes to sleep doesn't count.
          <br />
          <br />
          The nightly job has the same problem. It is due at 3 in the morning, when nobody is using the app, so on the
          free plan it only runs if somebody opens the app before 7. A paid plan doesn't sleep.
        </Alert>
        <Alert tone="warn" title="A free database is deleted about six weeks after it was made">
          If the app's database is on Render's free plan, it stops working 30 days after it was made, and Render deletes it
          two weeks after that. Everything the app holds goes with it: prices and their history, lists, settings and
          everybody's account. A database that's paid for doesn't have this limit.
          <br />
          <br />
          The app then says <strong>The app can't reach its database</strong>, with the steps for making a new one. On a
          page you already had open, it says so along the bottom. Once that's done, make your own account with the app
          password, add everybody else again, collect the feeds and check every product.
        </Alert>
        <Alert tone="info" title="“Can't reach the app” usually means it's starting up">
          The page keeps trying, so there's no need to refresh it. If you already had a page open, it stays as it was,
          says so along the bottom, and carries on by itself once the app is back. Looking up a product or a list,
          collecting the feeds and signing in are sent again by themselves too. For any other button, such as{' '}
          <strong>Check every product now</strong>, look at whether it worked before you press it again: the page tells
          you when it can't be sure.
          <br />
          <br />
          If only one part of a page says <strong>This couldn't be loaded</strong>, it is asked for again every few
          seconds. It never means that there is nothing there.
          <br />
          <br />
          The app restarts when it is updated, and if it uses more memory than the hosting plan allows, as happened on 17
          November 2026. <strong>Admin → System status → Server memory</strong> should say something like “512 MB — the
          app's working memory is capped at 275 MB”. If it says the app hasn't been told its limit, report it.
        </Alert>
        <Alert tone="info" title="A competitor's own search pages are off limits">
          All of them ask for their search not to be used by software, and the app respects that. It finds products from
          the lists of pages they publish for search engines instead. Those lists are read again once a week, so
          something a competitor added yesterday may not be found until the next check of every product.
        </Alert>
        <Alert tone="info" title="Ernest Jones shows two numbers, and only one is the manufacturer's">
          Its pages carry its own stock number as well as the manufacturer's reference. A stock number that is different
          from our reference means nothing. Only a different <em>barcode</em> means a different product.
        </Alert>
        <Alert tone="info" title="A site that refuses us may be refusing where the app is, not what it does">
          Some retailers turn away anything that comes from a data centre, so a site can open perfectly well on your
          computer and still refuse the app. Before deciding that a competitor can't be read, an Admin should try{' '}
          <strong>Admin → Can we read each competitor?</strong> If it says none of them can be reached, the problem is the
          app's own connection.
        </Alert>
        <p className="small muted">
          Guide last updated {GUIDE_UPDATED}.
        </p>
      </Section>
    </div>
  );
}
