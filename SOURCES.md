# Sources

Every source is public and free, and none needs an account or key. Raw downloads go in `data/raw/` and are never committed. The pipeline downloads one file at a time, only when a newer one is published, with a plain User-Agent (`drug-price-check/0.1 (open-source public data pipeline)`), and only from the hosts listed in `pipeline/fetch.mjs`.

## Data the site uses

| Source | Publisher | What we take | URL | Terms |
| --- | --- | --- | --- | --- |
| NADAC (National Average Drug Acquisition Cost), yearly dataset, weekly rows | CMS, data.medicaid.gov | The newest week: NDC, description, per-unit price, unit, OTC, brand/generic class, effective date | Catalog: https://data.medicaid.gov/api/1/search?fulltext=NADAC ; file used: https://download.medicaid.gov/data/nadac-national-average-drug-acquisition-cost-12-23-2026.csv | License field: US public domain (https://www.usa.gov/publicdomain/label/1.0/) |
| NADAC price history: the yearly NADAC datasets (weekly rows) | CMS, data.medicaid.gov | Every week since the first day of the quarter 3 years back: NDC, per-unit price, brand/generic class, as-of date. Turned into one weekly median per product (`data/derived/nadac-history.json`), which the weekly build extends with the current year's file | DKAN metastore API, no key: `https://data.medicaid.gov/api/1/metastore/schemas/dataset/items/<identifier>` gives each dataset's CSV. Identifiers (pinned in `NADAC_YEARS`, `pipeline/fetch.mjs`): 2023 `4a00010a-132b-4e4d-a611-543c9521280f`, 2024 `99315a95-37ac-4eee-946a-3c523b4c481e`, 2025 `f38d0706-1239-442c-a3cc-40ef1b686ac0`, 2026 `fbb83258-11c7-47f5-8b18-5f8e79f7e704`. The current year is found by title in the catalog search (above), so a new year needs no code change | US public domain, as above |
| First Time NADAC Rates | CMS, data.medicaid.gov | Drug description, reason ("New Drug/New Generic" and others), as-of date: tells a new drug or generic from one only newly surveyed. Joined on the description (the file has no NDC) | Identifier `e3af839d-8175-5be0-b94e-4a302ed7a035`, through the same metastore API; downloaded weekly (about 200 KB) | US public domain, as above |
| Quarterly Prescription Drug Plan Formulary, Pharmacy Network, and Pricing Information (2026-09-01 release) | CMS, data.cms.gov | Plan unit costs by NDC (spread across plans), formulary tiers and restrictions, plan cost sharing, plan names and areas | Catalog: https://data.cms.gov/data.json ; file used: https://data.cms.gov/sites/default/files/2026-10/062e9434-ed9d-4e83-abbd-4d64eb375949/SPUF_2026_20261007.zip ; layout: https://data.cms.gov/sites/default/files/2025-10/83da019f-fa24-483e-87de-cc089780a6a5/SPUFRecordLayout-2026.pdf ; methodology: https://data.cms.gov/sites/default/files/2025-10/cf6b8476-ca42-48c6-9fc4-281b08c6ea87/Methodology-SPUF-2026.pdf | License field: US government work (https://www.usa.gov/government-works). The catalog entry asks users to read its "Agreement for Use"; a person should read it before release (not retrieved: the landing page needs a browser) |
| RxNorm, Current Prescribable Content (2026-12-07) | U.S. National Library of Medicine | NDC to product, product names, brand names, ingredients, salts | https://www.nlm.nih.gov/research/umls/rxnorm/docs/rxnormfiles.html ; file used: https://download.nlm.nih.gov/rxnorm/RxNorm_full_prescribe_12072026.zip | NLM: "without any licensing restrictions", no UMLS login (https://www.nlm.nih.gov/research/umls/rxnorm/docs/prescribe.html). Credited on the page |

## Facts the page states (not data files)

| Fact | Source |
| --- | --- |
| State Medicaid professional dispensing fees, about $10–$13 (e.g. AL $10.64, AK $11.80) | medicaid.gov, "Medicaid Covered Outpatient Prescription Drug Reimbursement Information by State, Quarter Ending September 2026" (https://www.medicaid.gov/medicaid-prescription-reimbursement-quarter-ending-sep-2026.pdf). Read through WebFetch: the site returns 403 to curl |
| Part D generic dispensing fee median $0.30 | Our own sample of the Part D pharmacy network file (part 6, every 20th retail row, 1.64 million rows) |
| Cost Plus Drugs formula: cost + 15% + $5 pharmacy fee + $5.25 shipping | Cost Plus Drugs FAQ as quoted in search results (https://costplusdrugs.com/faq/ returns 403 to scripts); NerdWallet, "Can Cost Plus Drugs Save Medicare Members Money?" (https://www.nerdwallet.com/article/insurance/medicare/cost-plus-drugs-medicare). The fee amounts conflict between sources; a person must check them on costplusdrugs.com |
| Transparency in Coverage final rule doesn't implement the Rx file | 91 FR 63748, 2026-10-06 (https://www.federalregister.gov/documents/2026/10/06/2026-20447/transparency-in-coverage ; full text via the Federal Register API) |
| Rx file schedule: schema around 2027-05-28, publishing by 2027-12-31, monthly | FAQs about ACA Implementation Part 76, 2026-11-17 (https://www.dol.gov/agencies/ebsa/about-ebsa/our-activities/resource-center/faqs/aca-part-76) |
| Part D out-of-pocket threshold $2,100 (2026) and $2,400 (2027); deductible $615 and $700 | CMS: Final CY 2026 Part D Redesign Program Instructions (https://www.cms.gov/files/document/finalcalendaryear2026partdredesignprograminstructionsg.pdf; fact sheet https://www.cms.gov/newsroom/fact-sheets/final-cy-2026-part-d-redesign-program-instructions) for 2026; CY 2027 Rate Announcement, Table V-2 (https://www.cms.gov/files/document/2027-announcement.pdf) for 2027. The 2026 fact sheet was read on 2026-12-24: "deductible of $615 for CY 2026" and "annual OOP spending threshold of $2,100". The 2027 figures come from a cms.gov search summary of the announcement; the PDF wasn't read in full. Used in `PART_D`, `site/js/medicare.mjs` |
| Covered insulin: at most $35 for a month's supply in Part D, with no deductible | Inflation Reduction Act of 2022, section 11406 (general knowledge; check the citation). Used in `INSULIN_CAP`, `site/js/medicare.mjs` |
| Gag-clause bans: Patient Right to Know Drug Prices Act and Know the Lowest Price Act (October 2018) | Public Laws 115-263 and 115-262 (general knowledge; check the citation) |
| How discount cards are paid; GoodRx fees about 14.4%; "79% off U&C" | Drug Channels, "How GoodRx's rapid growth creates..." (https://www.drugchannels.net/2021/03/how-goodrxs-rapid-growth-creates.html); Ohio State College of Pharmacy, "Prescription discount cards: who do they benefit?" (https://pharmacy.osu.edu/news/prescription-discount-cards-who-do-they-benefit-who-do-they-hurt) |

## Links on the page (no data taken)

- https://costplusdrugs.com/ (to check a real Cost Plus price)
- https://www.medicare.gov/plan-compare/ (Medicare Plan Finder, to check and enroll) and https://www.ssa.gov/medicare/part-d-extra-help (Extra Help), on the plan comparison page
- https://46brooklyn.com/nadac (46brooklyn Research's free NADAC dashboard, linked as "Deeper analysis" next to the price trend; a plain link, nothing embedded)
- https://data.medicaid.gov/, the data.cms.gov Part D dataset page, and https://www.nlm.nih.gov/research/umls/rxnorm/ (credits)
- https://usefulailab.org/projects/drug-price-check

## Not used

- Cost Plus Drugs prices: no download or API found, and the site blocks scripts. We link instead of scraping.
- Discount-card prices (GoodRx and others): proprietary.
- NADAC Comparison (`a217613c-12bc-5137-8b3a-ada0e4dad1ff`, week-over-week changes with a reason): 360 MB, and its reasons are almost all "Survey Rate" or "WAC Adjustment", with nothing about shortages, so the trend line doesn't use it.
- NADAC before October 2023 (datasets back to 2013): not needed for a 3-year trend.
- The full RxNorm release: needs a UMLS account. The prescribable subset is enough.
