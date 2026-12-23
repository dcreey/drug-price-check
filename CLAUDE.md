# Drug Price Check

Static website plus a data pipeline. No framework, no dependencies (Node's standard library only), no backend.

- `site/`: the website. `index.html` + `js/app.mjs` (search, `/?q=`), `drug/index.html` + `js/drug.mjs` (one drug, `/drug/?drug=<slug>&strength=<RxNorm id>&days=&qty=`), `js/ui.mjs` (shared page helpers), `js/share.mjs` (Copy for AI), `js/core.mjs` (matching, price math, drug search and the address bar, shared with the pipeline and tests), `style.css`, `robots.txt`, `llms.txt`, `data/` and `sitemap.xml` (generated, committed). Paths are absolute (`/data/...`): the site is served from its domain root.
- Drugs group strengths by `pipeline/lib/group.mjs` (rules in DECISIONS.md 17–19). The drug page must fit one screen at 375×812 and 1280×800 with its expanders closed; put detail in `<details>`.
- `pipeline/`: `fetch.mjs` (downloads into `data/raw/`, never committed), `partd.mjs` (quarterly Medicare files -> `data/derived/partd.json`), `build.mjs` (weekly -> `site/data/`), `validate.mjs` (data check used by CI and the weekly workflow).
- `test/`: `node --test`. Serve locally with `python3 -m http.server 8931 --directory site`.
- Never commit `data/raw/` (gigabytes). Assumptions (dispensing fee, Cost Plus formula) live in `ASSUMPTIONS` in `site/js/core.mjs`; change them there and in RESEARCH.md together.
- The page never sends what a person types anywhere, never puts a copay in the URL, storage or "Ask" links (the Medicare state and plan are selections and do go in the URL), and never tells anyone to stop or switch a drug.

<!-- lab-rules:start -->
## Useful AI Lab rules

This repository is part of the Useful AI Lab (usefulailab.org). The full rules, and the script that checks them, are in the lab's site repo: `docs/lab-rules.md` and `tools/audit-repos.js` in github.com/dcreey/useful-ai-lab. In short:

- No running cost: no paid servers or paid/metered APIs, AI included. No tracking, ads or third-party scripts.
- No secrets in the repo, ever. No private tooling blocks (such as `rtk-instructions`) in committed files.
- Pin everything: actions by commit SHA with the version as a comment, containers by digest, dependencies in a lock file or `==`, tools a workflow installs by version, downloaded binaries by sha256.
- Workflows: top-level `permissions:`, `persist-credentials: false` on checkout, values reach `run:` scripts through `env:`. Keep the Security workflow, CI and Dependabot green.
- Every search, filter, selection and other user action is kept in the URL's query parameters (a site's pages, and an app's web pages and deep links), so reload, back/forward and shared links restore it. Never anything personal (income, usage, copays, names, addresses, health details).
- Where it makes sense, every search result, record or page view has a "Copy for AI" button and Ask Claude / ChatGPT / Grok / Perplexity links, so a person can take what's on screen to their own AI. The site sends nothing itself; personal inputs only by the person's choice, never in a link.
- Every site keeps `sitemap.xml`, `llms.txt` and `robots.txt` current and consistent with the other lab sites, and updates them in the same change as its pages, data files or description. robots.txt allows everyone, AI crawlers included.
- Commit freely; push to main only when the owner says so (main is live).
<!-- lab-rules:end -->
