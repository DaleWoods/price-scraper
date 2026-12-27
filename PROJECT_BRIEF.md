# Competitor Price Monitor — project brief

**For:** Director of Ecommerce and anyone reviewing this work
**Last updated:** 27 December 2026
**Status:** Built and working on three competitors. A first full check on the live system is still to be done — see *Where it stands today*.

---

## The problem

We sell several thousand products across Goldsmiths, Mappin & Webb and Watches of
Switzerland. Other UK jewellers sell many of the same watches. Until now there
was no systematic way to answer three questions:

- **Are we more expensive than the market, and on what?**
- **When a competitor changes a price, how long before we notice?**
- **Is our position getting better or worse?**

The honest answer to all three was "nobody knows, unless someone goes and
looks". And looking is not a small job. Checking our live range against every
competitor by hand is somewhere between **37 and 122 working days of effort for
a single snapshot** — by which time the prices have moved. It is not that manual
checking is slow. It is that it cannot be done at all.

This project is the tool that does it automatically, every night, and reports
what changed.

---

## What it does

It is built to do this each night, with nobody present:

1. Collect our current product list and prices
2. Find the same products on competitors' websites
3. Record what each competitor is charging
4. Compare, and report where we sit

Anybody can also ask it about one product, or give it a list, at any time.

The output is a set of screens anyone can read: where we stand overall, what
changed overnight, and where we are being undercut.

---

## How it works, step by step

**1. It gets our products automatically.**
Each of our three websites already sends a product file to Google every day,
and those files land on an FTP server. The app collects them from there
overnight — nobody uploads anything.

> *This step turned out to matter more than expected. When those files reached
> us via somebody's computer, they had usually been opened in Excel on the way
> — which silently rewrites a 13-digit barcode as "7.32E+11". In the first
> Goldsmiths file, **263 of 266 barcodes had been destroyed this way**. Taking
> the file straight off the server keeps them intact, and the barcode is the
> single most reliable way to tell that a competitor is selling the same watch.*

**2. It finds the same product on competitors' sites.**
Every retailer publishes a list of its pages for Google to read. The app reads
those lists — the sanctioned route — and then each product page on them, once,
slowly. From then on, finding one of our products there is a look-up.

**3. It only accepts an exact match.**
The same barcode, or the same manufacturer's reference on a page that names the
brand. A similar name never counts, however close. If the app shows a price, it
is for exactly the same product, and nobody has to approve anything.

**4. It checks the match is still right, every single time.**
Web addresses get reused. A retailer can redirect an old link to a replacement
model, or recycle it for next season's version. So every night the app re-checks
that the barcode on the page still matches ours. If it doesn't, **no price is
recorded** and the app looks for the right page again. Without this it would keep
reporting a confident, wrong price indefinitely — which is far worse than
reporting nothing.

**5. It records the price and keeps the history.**
Every observation is stored, so the history builds from day one. Our own prices
are kept too, so we can tell "they cut their price" from "we raised ours" —
the same gap, opposite responses.

**6. It reports.**
- **All products** — every product, our price against each competitor's,
  colour-coded: green where we're cheaper, red where they are, with sale prices,
  stock and delivery times beside them. It downloads as an Excel file.
- **What changed** — the page to open in the morning: every price that is not what
  it was, theirs and ours, who is newly cheaper than us, and what has sold out.
- **Market position** — the strategic view: where we sit by brand, by category,
  by competitor, and whether that's drifting.

It states the facts and stops there. It does not recommend what to do about a
price, and it never changes one.

**Everybody signs in as themselves.** The team can look at everything, download
it and run checks. Only an Admin can change settings, delete anything, or add and
remove people, and the app keeps a record of who did.

---

## What it's built from

| Piece | What it's for |
| --- | --- |
| A web application | What people actually use — runs in a browser, no installation |
| A database | Holds the price history. This is the asset that grows over time |
| A web browser, automated | Reads competitor pages. Only started for pages that need it, because it's the expensive part |
| Render (hosting) | Where the app runs, so nobody needs a machine left on |
| Google Shopping feeds | Our own product and price data, already produced daily |
| FTP | Where those feeds arrive |
| *Optional, currently off* | Paid unblocking services, if a competitor ever refuses us |

Nothing here is exotic, and nothing is locked to a vendor. Competitors are added
by writing a small configuration file — **never by changing code**.

---

## Where it stands today

**This is the honest part, and it matters.**

The software is complete and tested. It reads **three competitors: Beaverbrooks,
Ernest Jones and Fraser Hart**. All three were checked against their live
websites in November 2026, and again in December.

**What has not been done yet is one complete check on the live system.** On a
test copy with the same limits as the live one it should take four to five
hours the first time, and much less after that. Until it has been run, the
figures cover only the products somebody has looked up.

The app is on a free hosting plan, with two consequences. It goes to sleep when
nobody is using it, so the nightly run is not switched on. And the host says it
may suspend free apps that send a lot of traffic, which a full check does. A
plan that stays awake costs from about $7 a month; no decision has been made.

Eight more competitors are set up and switched off. They will be considered once
the three have been proven.

---

## Numbers worth showing

| | |
| --- | --- |
| **263 of 266** | Barcodes destroyed by Excel in the first feed we received — now preserved by collecting it automatically |
| **37–122 working days** | Effort to check our range against all competitors by hand, once |
| **4–5 hours** | Machine time for a first complete check of three competitors, unattended, as measured on a test copy. Later ones are much shorter |
| **0 hours** | Person-time per night, once it is running nightly |
| **3** | Competitors watched, of 11 set up |
| **Over 600** | Automated tests, all passing — the app checks its own behaviour on every change |
| **33** | Database upgrades, applied by the app itself when it starts |
| **~29,000** | Lines of code, written between August and December 2026 |
| **11** | Screens, including a built-in user guide written for non-technical staff |

---

## What it saves

**The honest framing is not "it saves X hours", because nobody was doing this
work.** It was not being done at all, because it could not be.

What the tool provides is something that did not previously exist:

- **Daily price visibility** across the live range, instead of none
- **A price history that compounds** — in six months we can show how our position
  has moved, which no amount of manual checking after the fact can reconstruct
- **An audit trail** — every figure traces back to a page, on a date, with the
  evidence for why we believe it is the same product
- **Staff time protected** — the alternative was not slow, it was impossible;
  any manual sampling would have consumed real buyer time for a fraction of the
  coverage

If the question is "what would this cost to buy instead", commercial price
monitoring services exist and charge subscription fees for broadly this
capability — with the significant difference that they would not know our
three-site pricing structure or import our own feeds.

---

## Built-in discipline

Worth noting for anyone asking whether this is safe to run against other
companies' websites:

- Every site's published crawling rules are **honoured**, always
- Requests are deliberately slow and spaced out — polite by design
- The app identifies itself honestly rather than pretending to be a customer
- **Only public pricing pages** are read. Nothing behind a login, no personal data
- If a site actively refuses us, that is treated as a signal to reconsider the
  source, not an obstacle to defeat

---

## What's needed next

Three things, in order:

1. **Complete one full check on the live system**, and decide on hosting that
   stays awake so it can then run every night. This is the single highest-value
   action available.
2. **Confirm which brands are price-controlled.** Where RRP is enforced,
   everyone shows the same price by definition — those products will cluster as
   "level" for reasons unconnected to our pricing decisions, and should be read
   separately.
3. **Consider licensed product feeds.** Several of these retailers run affiliate
   programmes that publish their prices as a daily file. That would be more
   complete and more reliable than reading their websites, and it is free. It is
   a commercial conversation rather than a technical one.

---

*Supporting detail, including the per-competitor verification record and a
one-page note on where competitor prices can come from, is in the `docs/`
folder of the project repository.*
