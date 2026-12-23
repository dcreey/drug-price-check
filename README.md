# Drug Price Check

See what a prescription should cost, and whether your copay is more than paying cash.

People often pay more for a prescription with their insurance than they would paying cash, and never know it. This free website shows what a drug should cost, from public prices:

- **What pharmacies pay for it:** NADAC, Medicaid's weekly survey of pharmacy invoice prices.
- **A cost-based cash price:** what the pharmacy paid plus a typical fee for filling it.
- **A low-markup mail-order price:** using Cost Plus Drugs' published formula.
- **What Medicare drug plans pay pharmacies for it:** the spread across every plan. Anyone on Medicare can also pick their own plan and see the drug's tier and copay.

Type in the copay your pharmacy quoted, and the site tells you whether paying cash could be cheaper. **It works best for generic drugs.** For brand-name drugs the real price is hidden by confidential rebates, and the site says so. The copay you type never leaves your browser.

Project page (plain-words description and the "Check it with AI" prompt): **https://usefulailab.org/projects/drug-price-check**

Status: **proof of concept.** No pharmacist has reviewed it yet; see [REPORT.md](REPORT.md).

![Prices for metformin 500 mg](docs/screenshots/2-prices.jpg)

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
| `pipeline/build.mjs` | Weekly. Takes the newest NADAC week, matches NDCs to RxNorm products (99.8% match), and writes `site/data/index.json` (search), `site/data/p/*.json` (prices, 64 shards), `site/data/plans/*.json` (Medicare plans by state) and `site/data/meta.json` (sources and dates). |
| `site/js/core.mjs` | Matching and price math, shared by the page, the pipeline and the tests. All assumptions are in `ASSUMPTIONS`. |
| `site/js/app.mjs` | The page. It loads data only from its own site and sends nothing anywhere. |
| `.github/workflows/update.yml` | Every Thursday: fetch, build, test, check, and open the "Weekly drug prices" pull request. Nothing goes live until a person merges it. |

The research behind the numbers is in [RESEARCH.md](RESEARCH.md), each source and its terms in [SOURCES.md](SOURCES.md), and the choices made without the owner in [DECISIONS.md](DECISIONS.md).

## Not medical advice

The site compares prices. It never tells anyone to stop taking a drug or to switch. Prices are estimates from public data and can be wrong.

## License

MIT. See [LICENSE](LICENSE). Data: NADAC and the Medicare Part D files are U.S. government works (CMS). RxNorm is from the U.S. National Library of Medicine.
