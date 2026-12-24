# Research

Research for the Drug Price Check proof of concept, done on 2026-12-22 and 23. Each item says how it was checked. Sources and their terms are in [SOURCES.md](SOURCES.md).

## 1. The public price sources

### NADAC (what pharmacies pay): verified, used

- **What it is.** The National Average Drug Acquisition Cost. CMS surveys retail pharmacies' invoice prices every month and publishes a per-unit price for each drug every week.
- **Where it is.** The data.medicaid.gov catalog lists one dataset per year, "NADAC (National Average Drug Acquisition Cost) 2026". Its CSV is on download.medicaid.gov (`nadac-national-average-drug-acquisition-cost-12-23-2026.csv`, 127 MB). The license field is US public domain. The pipeline finds the newest year through the catalog's search API (`/api/1/search`, then `/api/1/metastore/schemas/dataset/items/<id>`), so the January switch to a 2027 dataset needs no code change.
- **Shape.**
  - The yearly file holds every weekly snapshot so far: 51 weeks and 1.54 million rows on 2026-12-23. The pipeline keeps only the newest `As of Date`: 30,245 NDCs (package codes) in the week of 2026-12-23.
  - Columns: description, NDC, NADAC per unit, effective date, pricing unit (`EA` 24,723, `ML` 3,861, `GM` 1,661), pharmacy type, OTC flag (2,613 OTC), explanation code, classification (`G` generic, `B` brand, `B-ANDA`, `B-BIO`), and the corresponding generic NADAC.
- **Limits.**
  - It is a national average of invoice prices. It leaves out off-invoice discounts and rebates and anything paid after purchase.
  - "EA" isn't always a pill. For example, an Advair Diskus is priced per blister, and an HFA inhaler per gram.
  - Brand prices are invoice prices, before manufacturer rebates to insurers.

### Medicare Part D quarterly public use file (what Medicare plans pay): verified, used

- **What it is.** CMS's "Quarterly Prescription Drug Plan Formulary, Pharmacy Network, and Pricing Information" on data.cms.gov. The latest is the 2026-09-01 release, covering 2026-07-01 to 2026-09-30 and posted 2026-10-07. It is a zip of about 2.5 GB (2,485 MB), licensed as a US government work. The record layout and methodology PDFs are linked from the catalog entry.
- **What's inside.** Nine pipe-delimited files. The pipeline uses five:
  - **Pricing:** 2.0 GB of text, `CONTRACT_ID|PLAN_ID|SEGMENT_ID|NDC|DAYS_SUPPLY|UNIT_COST`, about 38 million rows for 30 and 90 days. The record layout defines `UNIT_COST` as the "Average unit cost (e.g. per pill) for the specified days supply at in-area retail pharmacies". The methodology says manufacturer discounts are not reflected. The file is sorted by plan (checked: 5,496 plan changes for 5,496 plans), so it can be reduced one plan at a time.
  - **Basic drugs formulary:** tier, quantity limit, prior authorization, step therapy and the negotiated "selected drug" flag. It lists one representative NDC per RxCUI (6,170 of each), so it has to be matched by RxCUI, not NDC.
  - **Beneficiary cost:** copay or coinsurance per plan, tier, coverage phase (0 deductible, 1 initial coverage, 3 catastrophic) and days supply (1 = 30, 2 = 90, 4 = 60), at preferred and standard retail and mail order.
  - **Plan information and geographic locator:** 5,496 plans (H local MA, R regional MA, S stand-alone PDP), 328 formularies, premium, deductible and service area.
- **Pharmacy network file (not used, but measured).** Six parts, 2 GB zipped. It holds each plan's dispensing fees per pharmacy. In a 1-in-20 sample of part 6 (1.64 million retail pharmacy-plan rows), the generic 30-day dispensing fee was: 10th percentile $0, 25th percentile $0.05, median **$0.30**, 75th percentile $0.60, 90th percentile $0.75. Medicare plans pay pharmacies almost nothing to fill a generic; the money is in the ingredient price.
- **Finding: Medicare plans pay well above NADAC for generics.** Across 1,909 generic "EA" products with at least 100 plans, the median plan unit cost is **1.86 times NADAC** (interquartile range 1.39 to 2.46). For atorvastatin 10 mg: NADAC $0.0226, median plan $0.094. Plans pay more for the ingredient and almost nothing for dispensing, the reverse of Medicaid's fee-for-service model.
- **Finding: copays above the plan's price.** For metformin 500 mg #30, a typical plan pays the pharmacy about $2.01, while one large Ohio PDP's tier-1 copay is $5 at a preferred pharmacy and $13 at a standard one (2026 data). This is the situation the site is built to surface.
- **Timing.** Part D plan years start in January. CMS says the next quarterly files are due about 2027-01-20, 2027-04-28 and 2027-07-21. Plan-year 2027 data first appears in the January file (the catalog note says the Q4 file carries the next year's data).

### Cost Plus Drugs: verified in part, linked out only

- **Formula.** The company publishes its prices as its own cost + 15% markup + a pharmacy fee + shipping.
- **Current fees.** Secondary sources from 2026 (NerdWallet, a worked imatinib example) give a **$5 pharmacy fee and $5.25 shipping**. The company FAQ is quoted as saying $5 shipping. Launch-era coverage gave a $3 fee; treat it as outdated.
- **No data.** costplusdrugs.com answers scripts with HTTP 403 (FAQ, terms and robots.txt all tried with a plain request), and no download or public API was found. The site therefore shows a "Cost Plus-style" estimate from NADAC and links to costplusdrugs.com to check the real price.
- **Why the estimate is rough.** Cost Plus buys many generics below NADAC, and it doesn't carry every drug.

### Commercial insurance prices (Transparency in Coverage Rx file): verified; corrects the brief

- **What the brief said.** The Rx file was "revived by the October 2026 final rule".
- **What the rule says.** It does **not** implement the Rx file.
  - The final rule is "Transparency in Coverage", 91 FR 63748, published 2026-10-06 and effective 2026-12-07.
  - It changes the in-network and allowed-amount files. It adds findability requirements (a contact text file and footer URLs) that also cover the Rx file.
  - On the Rx file itself, it says the Departments "plan to begin working to implement the prescription drug file in short order". It says they are weighing the comments on the June 2025 request for information (90 FR 23303) separately.
- **Where the schedule comes from.** FAQs about ACA Implementation Part 76 (DOL/HHS/Treasury, 2026-11-17):
  - Rx Schema 1.0 development starts on GitHub around 2026-11-17.
  - Version 1.0 comes out around **2027-05-28**.
  - Plans and issuers are expected to publish Rx files by **2027-12-31**, then monthly.
  - The files will give negotiated rates and historical net prices by NDC; prices based on fewer than 20 claims are omitted.
  - The old enforcement deferral was rescinded; enforcement is case by case.
- **Scope.** This covers commercial group and individual plans only, not Medicare.
- **What it means for the site.** The site's "December 2027" text is right. The attribution to the final rule is not: it comes from the Part 76 FAQs. Until then a person's own copay can only come from the person.

### RxNorm (matching names): verified, used

- **What it is.** NLM's "Current Prescribable Content" subset is public domain and needs no UMLS license. It is released monthly; the newest is `RxNorm_full_prescribe_12072026.zip` (72 MB, with RXNCONSO, RXNSAT and RXNREL).
- **NDC to product.** `RXNSAT` (ATN=NDC, SAB=RXNORM) maps 240,242 NDCs to RxCUIs.
- **How products relate.**
  - A brand product (SBD) is the `tradename_of` a generic clinical drug (SCD).
  - An SCD `consists_of` components (SCDC), which `has_ingredient` an ingredient (IN) and `has_precise_ingredient` a salt (PIN).
  - In RXNREL a row reads "RXCUI2 *rela* RXCUI1", checked on Lipitor: 617314 (SBD) `tradename_of` 617312 (SCD).
- **Match rate.** **99.8%** of the newest NADAC week's NDCs map to an RxNorm product (30,182 of 30,245). The 63 that don't are mostly vitamins and water for injection; they are kept under their NADAC name.

## 2. How cash prices, copays and discount cards work

- **Usual and customary (U&C).** This is the pharmacy's own posted cash price, set by the pharmacy or chain. It is not public data. Insurance contracts typically pay the lesser of the U&C, a maximum allowable cost (MAC) list, or a discount off list price. A low U&C would cap what insurers pay, which pushes pharmacies to keep U&C high. Drug Channels (2021) calls the U&C a "far higher" price than what discount cards get. GoodRx reported its average discount off U&C was 79% in 2020; Drug Channels calls that a "bogus" full retail price. *(The mechanism is from Drug Channels and general industry knowledge; a pharmacist should confirm the wording.)*
- **Discount cards (GoodRx, SingleCare and others).** They aren't true cash. The claim goes through a PBM network at a negotiated rate, and the pharmacy pays the PBM a fee, part of which goes to the card company. GoodRx's fees average about 14.4% of the prescription price (Drug Channels). Cards often beat U&C, but pharmacists report that some card prices are below their cost (Ohio State College of Pharmacy). The rates aren't public, so the site can't show them; it tells people to check one.
- **Copay above the cash price ("clawbacks").**
  - When a copay is more than what the plan pays the pharmacy, the PBM can keep the difference. Many states have restricted this.
  - Two federal laws signed in October 2018 ended pharmacy "gag clauses": the Patient Right to Know Drug Prices Act (commercial plans) and the Know the Lowest Price Act (Medicare). Pharmacists may tell patients when cash is cheaper. The site tells people to ask.
- **Cash doesn't count.** A purchase outside the plan usually doesn't count toward the deductible or out-of-pocket maximum.
  - For Medicare the yearly out-of-pocket threshold is $2,100 in 2026 and $2,400 in 2027, and the standard deductible is $615 in 2026 and $700 in 2027. CMS states them in the Final CY 2026 Part D Redesign Program Instructions and the CY 2027 Rate Announcement (Table V-2); see SOURCES.md.
  - Medicare members can sometimes submit a receipt so the purchase counts, so the site says "usually" and "ask your plan".
- **Dispensing fees.**
  - Medicaid fee-for-service pays a "professional dispensing fee" meant to cover the cost of filling a prescription. The medicaid.gov table for the quarter ending September 2026 lists, for example, Alabama $10.64 and Alaska $11.80 (in-state, on the road system).
  - A rough pass over every dollar amount in that table (110 values between $3 and $30) gave a 25th percentile of $10.05, a median of $10.76 and a 75th percentile of $13.16.
  - **The site uses $11.00 and says "$10–$13".**
  - Part D pays a median $0.30 (above), so the two systems split the same money very differently.
- **Brand-name drugs.** Manufacturers pay confidential rebates to PBMs and insurers. NADAC and Part D unit costs are before rebates, and the net price isn't public. Copays and coinsurance are often figured on the higher pre-rebate price. The site says all this and shows brand prices only as "before rebates".
- **Negotiated drugs.** Starting in 2026, the Medicare Drug Price Negotiation Program covers ten drugs, Eliquis among them. The formulary file flags them, and the site notes it.

## 3. Things that matter for a correct comparison (and how the POC handles them)

| Issue | Handling |
| --- | --- |
| Quantity units differ: NADAC prices per EA, mL or g | The site defaults the quantity only for tablets and capsules. For liquids, creams, inhalers, pens and packs, the person enters the amount on the label. |
| "EA" for a Diskus, patch, pen or kit | No default; the person enters it. |
| Salts and release forms (metoprolol tartrate vs succinate, ER vs IR, DR) | Each RxNorm SCD is its own product, so they never merge. Search keeps the salt words, and "ER/XR/XL/SR/CR/LA" expand to "extended release". |
| mcg vs mg; mg/5 mL vs mg/mL; % strengths | Search converts: 50 mcg matches 0.05 mg, 400 mg/5 mL matches 80 mg/mL, and 0.1% matches 1 mg/mL or mg/g. |
| Several NDCs of one product with different NADACs | The site shows the median and the range. |
| Brand rows (`B`) that map to a generic SCD (65 in the newest week) | Shown as brand rows under that product, named by the NADAC description. A pharmacist should look at these. |
| Medicare prices from only a few plans (such as brand Lipitor, which 2 plans price) | The site hides any Part D price with fewer than 5 plans. |
| Plan-year change in January | Shown with its period; the 2027 file is expected about 2027-01-20. |
| Copay privacy | The copay is held in a variable only: not in the URL, not in storage, never sent. |

## 4. Related tools (for context)

- GoodRx, SingleCare and others show discount-card prices, but they are ad- or fee-funded and their rates aren't open data.
- Medicare Plan Finder (medicare.gov) shows plan costs for a drug list. It is the official source for Medicare members, and the site points to it.
- Cost Plus Drugs shows its own prices.
- No free, open-source tool was found that puts NADAC, Medicare plan prices and a user's copay side by side.
