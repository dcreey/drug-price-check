# Drug Price Check

Static website plus a data pipeline. No framework, no dependencies (Node's standard library only), no backend.

- `site/`: the website. `index.html` + `js/app.mjs` (search, `/?q=`), `drug/index.html` + `js/drug.mjs` (one drug, `/drug/?drug=<slug>&strength=<RxNorm id>&days=&qty=`), `js/ui.mjs` (shared page helpers), `js/share.mjs` (Copy for AI), `js/dates.mjs` (the date each price and plan shows, and the old-data warnings; lab rules 37 and 38), `js/trend.mjs` (the price-trend line and sparkline, from `data/h/<slug>.json`), `js/forms.mjs` (cheaper forms of the same drug), `js/supply.mjs` (30/60/90-day cost per month), `plans/index.html` + `js/plans.mjs` + `js/medicare.mjs` (Medicare plans ranked for a drug list, `/plans/?state=OH`; the drug list never goes in the URL), `js/core.mjs` (matching, price math, drug search and the address bar, shared with the pipeline and tests), `style.css`, `robots.txt`, `llms.txt`, `data/` and `sitemap.xml` (generated, committed). Paths are absolute (`/data/...`): the site is served from its domain root.
- Drugs group strengths by `pipeline/lib/group.mjs` (rules in DECISIONS.md 17–19). The drug page must fit one screen at 375×812 and 1280×800 with its expanders closed; put detail in `<details>`.
- `pipeline/`: `fetch.mjs` (downloads into `data/raw/`, never committed), `partd.mjs` (quarterly Medicare files -> `data/derived/partd.json`), `build.mjs` (weekly -> `site/data/`, and extends the price history in `data/derived/nadac-history.json`), `history.mjs` (fills in earlier years of that history, after `fetch.mjs --history`), `validate.mjs` (data check used by CI and the weekly workflow).
- `test/`: `node --test`. Serve locally with `python3 -m http.server 8931 --directory site`.
- Never commit `data/raw/` (gigabytes). Assumptions (dispensing fee, Cost Plus formula) live in `ASSUMPTIONS` in `site/js/core.mjs`; change them there and in RESEARCH.md together.
- The page never sends what a person types anywhere, never puts a copay in the URL, storage or "Ask" links (the Medicare state and plan are selections and do go in the URL), and never tells anyone to stop or switch a drug.

<!-- lab-rules:start -->
## Useful AI Lab rules

This repository is part of the Useful AI Lab (usefulailab.org). The full rules are docs/lab-rules.md in github.com/dcreey/useful-ai-lab; read them before changing this repo. The ones never to break:

- No running cost: no paid servers, no paid or metered APIs (AI included).
- No tracking, ads or third-party scripts.
- No secrets in the repo, ever.
- Pin everything: actions by commit SHA, dependencies in a lock file, tools by version.
- Nothing personal in a URL or link.
- Show unknown as unknown (rule 37); keep code, comments and text concise (rule 39).
- Commit freely; push to main only when the owner says so (main is live).
<!-- lab-rules:end -->
