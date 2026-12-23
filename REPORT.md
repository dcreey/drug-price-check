# Report: Drug Price Check proof of concept

Built overnight, 2026-12-22 and 23. Everything below was run and checked on this machine. Nothing is pushed or hosted.

## Summary

A working static website and a data pipeline, built on real data:

- **NADAC:** week of 2026-12-23
- **Medicare Part D:** quarter of 2026-07-01 to 2026-09-30
- **RxNorm:** release of 2026-12-07

You can search 5,669 drug products by everyday name: "lipitor 20", "hctz 25", "metformin er", "levothyroxine 50 mcg", "amoxicillin 400 mg/5 ml". For each one the site shows:

- what pharmacies pay (NADAC × quantity)
- a cost-based cash price (NADAC + $11 dispensing fee)
- a Cost Plus-style estimate
- the spread of what Medicare plans pay

You can type a copay to compare against these. People on Medicare can pick their state and plan to see the drug's tier, restrictions and copay. All 58 tests passed at the time (86 after the December 23 update). The site was checked in a browser on desktop and phone sizes; screenshots are in `docs/screenshots/`.

## December 23 update: drugs, drug pages, the address bar, Copy for AI

- **Search shows each drug once** (3,042 drugs from 5,669 products), with its price for a 30-day supply at its usual strength, or the strength typed ("atorvastatin 20"). Liquids, inhalers and pens show a per-unit price. Grouping and default rules: DECISIONS 17–19.
- **Each drug has its own page**, `/drug/?drug=<slug>&strength=<RxNorm id>`, with strength, supply and quantity as selectors. It fits one screen on a phone (375×812) and a laptop (1280×800); detail is behind expanders. Screenshots: `docs/screenshots/2-prices.jpg` (laptop), `5-mobile.jpg` (phone).
- **Everything a person picks is in the address**: the search, drug, strength, supply and quantity. Reload, Back/Forward and pasted links restore them. The Medicare state and plan are there too; the copay never is (DECISIONS 21). Old `/#/drug/<id>` links redirect.
- **Cost Plus link** opens their medication search page: they have no search address, irregular per-drug addresses, and terms that forbid reading their site by software (DECISIONS 22).
- **Copy for AI** on search results and drug pages, with Ask Claude / ChatGPT / Grok / Perplexity links (DECISIONS 24). `docs/screenshots/6-copy-for-ai.jpg`.
- **`robots.txt`, `llms.txt` and `sitemap.xml`** added (the sitemap is rebuilt with the data and lists every drug page); the weekly workflow now carries `site/sitemap.xml` and `validate.mjs` checks it.
- Tests: 86 (`node --test`), up from 58: grouping, default strengths for 11 common drugs, one result per drug, result prices, the address round trip, the Cost Plus link, and the Copy for AI text and links.
- Checked in a browser (local server): search, result prices, opening a drug, changing strength, supply and quantity, reload, Back/Forward, a pasted address, an unknown drug, an old `#/drug/` link, Copy for AI (clipboard and Ask links, with and without "Include my copay"), at both screen sizes, with no console errors from the site.
- Not checked: Cloudflare serving `/drug/?...` (it should serve `drug/index.html` with no redirect, as `http.server` does), and that the Ask links still fill in the prompt on each AI's site.

## What I found

1. **The brief's claim about the October 2026 rule is wrong; the December 2027 date is right.**
   - The Transparency in Coverage final rule (91 FR 63748, published 2026-10-06, effective 2026-12-07) does not implement or revive the commercial prescription drug file. It says the Departments will work on it "in short order".
   - The schedule comes from ACA FAQs Part 76 (2026-11-17): Rx Schema 1.0 around 2027-05-28, files published by 2027-12-31 and monthly after that. The files will carry negotiated rates and historical net prices by NDC, and will leave out prices based on fewer than 20 claims.
   - The site's "insurers are due to start publishing … December 2027" is correct. Only the attribution to the October rule should change.
2. **Cost Plus Drugs has no reusable data.** Its site returns 403 to scripts, and there is no download or API. The POC estimates a Cost Plus-style price and links to their site.
3. **Medicare plans pay pharmacies about 1.9 times NADAC for generics, and almost nothing for filling them.**
   - Across 1,909 generic products, the median plan unit cost is 1.86 × NADAC (interquartile range 1.39 to 2.46).
   - The median generic dispensing fee is $0.30, from a sample of 1.6 million pharmacy-plan rows.
   - Medicaid pays the opposite way: near-cost ingredients plus a $10–$13 fee.
4. **Copays above the plan's own price are easy to find.** For metformin 500 mg #30, a typical plan pays the pharmacy about $2.01. One large Ohio PDP charges a $5 tier-1 copay at preferred pharmacies and $13 at standard ones.
5. **Matching through RxNorm is reliable.** 99.8% of NADAC NDCs map to an RxNorm product, and brand NDCs roll up to their generic.
   - The Part D formulary file lists one representative NDC per RxCUI, so it has to be matched by RxCUI.
   - People write strengths differently from RxNorm (mcg vs mg, mg/5 mL vs mg/mL, %), so search converts between them.
6. **Units are the main trap.** NADAC prices liquids per mL, creams and HFA inhalers per gram, and a Diskus per blister ("EA"). The site defaults the quantity only for tablets and capsules and asks for the label amount otherwise.

More detail is in RESEARCH.md.

## What works (verified)

- **Pipeline.**
  - `fetch.mjs` finds the newest file for each source through official catalogs; discovery was tested live for all three.
  - End to end in a fresh clone (as the weekly job would): `fetch.mjs` downloaded NADAC and RxNorm through its own code, and `build.mjs` and `validate.mjs` ran. The output was byte-for-byte identical to the committed `site/data`. Part D correctly reported "unchanged".
  - `partd.mjs` turns 38 million pricing rows into a 7.8 MB intermediate file in about 45 s, with a 1.3 GB peak.
  - `build.mjs` writes 10 MB of site data in about 5 s.
  - `validate.mjs` passes.
  - Raw downloads (about 3 GB) are gitignored.
- **Website.** Plain HTML, CSS and JS with a strict CSP (`default-src 'none'`, `script-src 'self'`) and no outside scripts. It has search, price cards with a source and date on each price, brand rows labelled "before rebates", the copay verdict with caveats, the Medicare plan lookup, and an explanation of every number.
- **Privacy.** The copay is never in the URL, never stored, never sent. The address holds the search, drug, strength, supply, quantity and Medicare state and plan.
- **Tests (`node --test`, 58 at the time; 86 now).**
  - Matching: brands, strengths, prefixes, ER vs IR, salts, mcg/mg/%/mg-per-mL conversion, junk input.
  - Price math: acquisition, cost-based cash, Cost Plus, Medicare, copay verdict margins, coinsurance with min and max, formatting.
  - Real-data checks: 28 everyday searches must find a priced generic with a NADAC within about 10× of today's price either way (catches unit and parsing errors, not shortage spikes); Medicare tiers line up with formularies; every index row has its details.
- **Repo.**
  - README with the cost statement and project link, CLAUDE.md with the lab block, MIT LICENSE, `.gitignore` covering `.env`.
  - CI, Security (lab caller, copied from pe-tracker) and the weekly Update workflow, with every action pinned by SHA (copied from sibling repos). Dependabot for actions.

## What doesn't work, or isn't done

- **The workflows have never run.** There is no GitHub repo yet, so they are untested. actionlint and zizmor weren't run locally (not installed). The lab's osv-scanner step accepts a repo with no lock files (exit 128), so having no dependencies shouldn't fail Security. In particular, the update job assumes enough disk and RAM on a free runner for the 2.5 GB Part D quarter; that should be fine (about 14 GB disk, 16 GB RAM) but is unproven.
- **Discount-card prices** (GoodRx and others) aren't available as open data, so the site can only tell people to check one. For cheap generics, card and $4-list prices are often below the site's "cost-based cash price", and the page says so.
- **Brand-name drugs.** The site shows only pre-rebate prices and says so. A good answer for brands isn't possible from public data.
- **Commercial plan prices** aren't public until the Rx files arrive (by 2027-12-31). Until then the person types their copay.
- **Medicare lookup limits.**
  - It shows initial-coverage cost sharing only; it doesn't model the deductible phase in dollars, Extra Help, or the yearly cap.
  - Data is plan year 2026. 2027 plans arrive with CMS's file around 2027-01-20, and the weekly job picks them up automatically.
- **Search rough edges.**
  - Identical RxNorm names for different products (three "200 actuation albuterol … metered dose inhaler" products) are told apart only by their brand line.
  - RxNorm lists Ozempic and Wegovy as brands of the new oral semaglutide tablets, so "ozempic" shows tablets before pens. That is RxNorm's data, but it may confuse people.
- **No translations, no hosting, not linked from usefulailab.org.** The rules forbid touching ai-website.

## What a pharmacist must check

1. **Matching.** A sample of products should be checked for:
   - Salt forms: metoprolol tartrate vs succinate, diltiazem, levothyroxine sodium.
   - ER, DR and IR kept apart: bupropion SR vs XL, metformin ER (osmotic vs modified are separate products).
   - Combination products appearing under a single-ingredient search.
   - How strengths are grouped into drugs, and the strength each opens with (DECISIONS 17–18), especially combinations and insulins.
   - The 65 NADAC "B" (brand) rows that RxNorm maps to a generic SCD, shown as brand rows.
   - The 63 NADAC NDCs not in RxNorm, kept under their NADAC name (mostly vitamins and water).
2. **Units and quantities.**
   - That "EA" products other than tablets and capsules (Diskus blisters, patches, pens, kits) are clear enough when the site asks for "units".
   - That the mL and g guidance gives the right totals: suspensions, creams, and inhalers priced per gram.
   - That defaulting tablets and capsules to one a day (30 or 90) is a reasonable starting point.
3. **The cost-based cash price.**
   - Is NADAC plus $11.00 a fair yardstick for a cash price, given Medicaid fees of $10–$13 and pharmacies' real costs?
   - Should it be a range rather than one number?
   - Is the wording fair to pharmacies ("many charge more as their usual and customary price")?
4. **The Cost Plus estimate.**
   - Whether the current fees are $5 and $5.25. Sources conflict, and the site couldn't be read by script.
   - Whether using NADAC as their cost is reasonable.
5. **Medicare figures.**
   - That `UNIT_COST` (average at in-area retail pharmacies, without dispensing fees or manufacturer discounts) is described correctly.
   - That tier and copay mapping is right, by spot-checking 5–10 plans against Medicare Plan Finder. Check the coverage-level, days-supply and preferred/standard codes, and coinsurance with min and max.
   - That hiding prices from fewer than 5 plans is sensible.
6. **The advice text.**
   - "A cash purchase usually doesn't count toward your deductible or out-of-pocket maximum."
   - The Medicare cap figures ($2,100 in 2026, $2,400 in 2027) and the "unless submitted to the plan" wording.
   - The gag-clause sentence.
   - The discount-card sentence.
   - That nothing reads as advice to stop or switch a drug.
7. **The copay verdict margin.** The copay must beat the cheapest estimate by $2 and 10% before the site says "cash could save". Check that this isn't too eager or too timid, and that mail order (Cost Plus) belongs in the "cheapest cash option" comparison.
8. **OTC products.** These are flagged "also sold over the counter", but their cash prices vary widely. Check whether they should be compared at all.

Before release, someone should also read CMS's "Agreement for Use" for the Part D files (linked from the data.cms.gov catalog entry; not retrieved by script), and confirm the 2027 Part D figures in CMS's own announcement.

## Next steps

1. Pharmacist review of the list above, then fix what it finds.
2. Create the public repo `drug-price-check`, push, and turn on "Allow GitHub Actions to create and approve pull requests". Let CI, Security and one manual run of Update go green, then host `site/` on Cloudflare (static, free plan).
3. Add the repo and live URL to `projects.js` on usefulailab.org, which moves the project past the idea stage.
4. When CMS posts the 2027 Part D file (about 2027-01-20), check the automatic quarter switch.
5. Consider:
   - a price history chart from past NADAC weeks (the yearly file already holds all of them)
   - a "show me cheaper alternatives in the same class" view, which needs a pharmacist-approved therapeutic class source and must never read as advice to switch
   - Spanish, French and German translations, to match the lab site
   - real "most dispensed" default strengths from Medicaid's State Drug Utilization Data (prescriptions by NDC)
   - linking the plan's Plan Finder page
6. From December 2027: read insurers' Rx files (schema 1.0, expected around 2027-05-28) to show real commercial negotiated prices by plan.
