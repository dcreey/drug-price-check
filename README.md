# Drug Price Check

See what a prescription should cost, and whether your copay is more than paying cash.

People often pay more for a prescription with their insurance than they would paying cash, and never know it. This free website shows what a drug should cost, from public prices:

- **What pharmacies pay for it:** NADAC, Medicaid's weekly survey of pharmacy invoice prices.
- **A cost-based cash price:** what the pharmacy paid plus a typical fee for filling it.
- **A low-markup mail-order price:** using Cost Plus Drugs' published formula.
- **What Medicare drug plans pay pharmacies for it:** the spread across every plan. Anyone on Medicare can also pick their own plan and see the drug's tier and copay.

On Medicare? **Compare plans for your drugs** (`/plans/`): pick your state and add your drugs, and the page ranks every drug plan in the state by estimated cost for the year. The estimate covers the premium, the deductible, each drug's copay or coinsurance and the yearly out-of-pocket cap. Your drug list stays in the page.

Search by name ("atorvastatin", "Lipitor 40", "metformin ER"): each drug appears once, with its price for a 30-day supply at its usual strength. Its page has the strengths and supply as selectors and shows every price on one screen. A one-line price trend with a small chart shows how the price to pharmacies has moved over about 3 years, and says when a jump like this sometimes means a shortage. Type in the copay your pharmacy quoted, and the site tells you whether paying cash could be cheaper. A "Copy for AI" button takes what's on screen to your own AI chat. **It works best for generic drugs.** For brand-name drugs the real price is hidden by confidential rebates, and the site says so. The copay you type never leaves your browser.

Project page (plain-words description and the "Check it with AI" prompt): **https://usefulailab.org/projects/drug-price-check**

Status: **proof of concept.** No pharmacist has reviewed it yet; see [REPORT.md](REPORT.md).

![The page for atorvastatin oral tablet: strength and supply, each price on one line, the copay check](docs/screenshots/2-prices.jpg)

## What it costs

**Nothing to run.** The site is static files: HTML, JavaScript and JSON price files, with no server, database, account or tracking. A free weekly GitHub Actions job (free for public repositories) downloads the public price lists and proposes updated data files as a pull request. No paid or metered service, and no AI, is used at run time or in the pipeline.

## Run it locally

You need Node 20 or later and `unzip`. There is nothing to install.

```sh
# 1. Serve the site with the committed data
python3 -m http.server 8931 --directory site
# open http://localhost:8931

# 2. Run the tests (matching, price math, and checks on the built data)
node --test

# 3. Rebuild the data from the public sources (downloads ~200 MB; add --partd for the 2.5 GB Medicare file)
node pipeline/fetch.mjs            # NADAC (weekly) and RxNorm (monthly) into data/raw/
node pipeline/fetch.mjs --partd    # also the Medicare Part D quarter, if newer than data/derived/partd.json
node pipeline/partd.mjs            # only after a new Part D quarter: writes data/derived/partd.json (~1 min, ~1.3 GB RAM)
node pipeline/build.mjs            # writes site/data/ (~10 s)
node pipeline/validate.mjs         # the same data check the weekly job uses
```

`data/raw/` holds the downloads and is never committed.

## How it works

| Piece | What it does |
| --- | --- |
| `pipeline/fetch.mjs` | Finds the newest NADAC year (data.medicaid.gov catalog), RxNorm prescribable release (nlm.nih.gov) and Part D quarter (data.cms.gov catalog). Downloads only what changed. |
| `pipeline/partd.mjs` | Quarterly. Streams the 2 GB Part D pricing file one plan at a time, and keeps, for each drug product, the 10th, 50th and 90th percentile of plan unit costs. Also keeps formulary tiers and restrictions, plan cost sharing, and plans by state. |
| `pipeline/build.mjs` | Weekly. Takes the newest NADAC week, matches NDCs to RxNorm products (99.8% match), groups the strengths of each drug (`pipeline/lib/group.mjs`), and writes `site/data/index.json` (search: products, drugs, and each one's default strength and search price), `site/data/p/*.json` (prices, 64 shards), `site/data/plans/*.json` (Medicare plans by state), `site/data/h/<drug>.json` (each drug's price history, about 1 KB, loaded only by its page), `site/data/meta.json` (sources and dates) and `site/sitemap.xml` (every drug's address, dated by when its prices last changed). |
| `pipeline/history.mjs` | Only to fill in earlier years (`node pipeline/fetch.mjs --history` first). Reads the yearly NADAC files into `data/derived/nadac-history.json`: one price per product per week for about 3 years, as change points. The weekly build extends it with the current year's file, so the weekly job never downloads old years. |
| `site/js/core.mjs` | Matching and price math, shared by the page, the pipeline and the tests. All assumptions are in `ASSUMPTIONS`. |
| `site/js/trend.mjs` | The price-trend line and sparkline on a drug's page ("Price to pharmacies: down 30% since Oct 2023, steady for 6 months"). The wording rules are at the top of the file and tested in `test/trend.test.mjs`. |
| `site/js/forms.mjs` | "Ways to pay less": the same daily amount clearly cheaper as two lower-strength tablets or the other form, or (ask your doctor) immediate release. Never tablet splitting. Rules in DECISIONS 26. |
| `site/js/supply.mjs` | Cost per month of a 30-, 60- and 90-day fill (cost-based cash and the Cost Plus formula), and when a 90-day fill is clearly cheaper (DECISIONS 27). |
| `site/js/medicare.mjs`, `site/js/plans.mjs` | The plan comparison (`/plans/?state=OH`): a year of 30-day fills through the deductible, copays or coinsurance and the out-of-pocket cap, plus premiums, for each plan in the state's file. The drug list is never in the address (DECISIONS 28). |
| `site/js/app.mjs`, `site/js/drug.mjs` | The search page (`/?q=...`) and the drug page (`/drug/?drug=...&strength=...&days=...&qty=...`). Searches and selections live in the address, so reload, back and shared links show the same thing; the copay never does. They load data only from this site and send nothing anywhere. `ui.mjs` holds what both share, `share.mjs` the "Copy for AI" text and links. |
| `.github/workflows/update.yml` | Every Thursday: fetch, build, test, check, and open the "Weekly drug prices" pull request. Nothing goes live until a person merges it. |

The research behind the numbers is in [RESEARCH.md](RESEARCH.md), each source and its terms in [SOURCES.md](SOURCES.md), and the choices made without the owner in [DECISIONS.md](DECISIONS.md).

## Not medical advice

The site compares prices. It never tells anyone to stop taking a drug or to switch. Prices are estimates from public data and can be wrong.

## License

MIT. See [LICENSE](LICENSE). Data: NADAC and the Medicare Part D files are U.S. government works (CMS). RxNorm is from the U.S. National Library of Medicine.
