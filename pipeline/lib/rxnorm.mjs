// RxNorm (National Library of Medicine), "Current Prescribable Content" subset: public domain, no license.
// From it we take:
//   - NDC -> RxCUI (RXNSAT, ATN=NDC, SAB=RXNORM): which drug product a package code is
//   - the product's names (RXNCONSO): generic name, brand names, prescribable names, synonyms
//   - how products relate (RXNREL): a brand product (SBD) is the trade name of a generic one (SCD);
//     a generic product is made of components (SCDC) that have ingredients (IN); a brand has a brand name (BN);
//     a product has a dose form (DF: "Oral Tablet", "Extended Release Oral Capsule"), used to group strengths
// RXNREL rows read "RXCUI2 <RELA> RXCUI1": e.g. RXCUI1=617312 (SCD), RXCUI2=617314 (SBD), RELA=tradename_of
// means "617314 is a tradename of 617312".
import { fileLines } from './io.mjs';
import { join } from 'node:path';

const PRODUCT_TTYS = new Set(['SCD', 'SBD', 'GPCK', 'BPCK']);
const NAME_TTYS = new Set(['SCD', 'SBD', 'GPCK', 'BPCK', 'IN', 'PIN', 'MIN', 'BN', 'DF', 'PSN', 'SY', 'TMSY']);

export async function loadRxNorm(dir) {
  const tty = new Map(); // rxcui -> main TTY (SCD, SBD, IN, BN, ...)
  const name = new Map(); // rxcui -> main name
  const synonyms = new Map(); // rxcui -> [PSN, SY, TMSY names]
  for await (const line of fileLines(join(dir, 'RXNCONSO.RRF'))) {
    const f = line.split('|');
    if (f[11] !== 'RXNORM' || f[16] !== 'N') continue; // RxNorm's own names, not suppressed
    const t = f[12];
    if (!NAME_TTYS.has(t)) continue;
    const cui = f[0];
    if (t === 'PSN' || t === 'SY' || t === 'TMSY') {
      if (!synonyms.has(cui)) synonyms.set(cui, []);
      synonyms.get(cui).push(f[14]);
    } else if (!tty.has(cui) || PRODUCT_TTYS.has(t)) {
      tty.set(cui, t);
      name.set(cui, f[14]);
    }
  }

  // NDC -> RxCUI. Prefer current (SUPPRESS=N) entries; keep suppressed ones as a fallback for older NDCs.
  const ndc = new Map();
  const ndcOld = new Map();
  for await (const line of fileLines(join(dir, 'RXNSAT.RRF'))) {
    if (!line.includes('|NDC|RXNORM|')) continue;
    const f = line.split('|');
    if (f[8] !== 'NDC' || f[9] !== 'RXNORM') continue;
    const code = f[10];
    if (!/^\d{11}$/.test(code)) continue;
    if (f[11] === 'N') ndc.set(code, f[0]);
    else if (!ndcOld.has(code)) ndcOld.set(code, f[0]);
  }
  for (const [k, v] of ndcOld) if (!ndc.has(k)) ndc.set(k, v);

  const tradenameOf = new Map(); // SBD/BPCK -> SCD/GPCK
  const brandOf = new Map(); // SBD/BPCK -> BN
  const consistsOf = new Map(); // SCD -> [SCDC]
  const ingredientsOf = new Map(); // SCDC -> [IN]
  const preciseOf = new Map(); // SCDC -> [PIN] (salt forms, e.g. atorvastatin calcium)
  const contains = new Map(); // GPCK/BPCK -> [SCD/SBD]
  const doseForm = new Map(); // SCD/SBD -> DF name
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, []); if (!m.get(k).includes(v)) m.get(k).push(v); };
  for await (const line of fileLines(join(dir, 'RXNREL.RRF'))) {
    const f = line.split('|');
    if (f[10] !== 'RXNORM') continue;
    const a = f[0]; // RXCUI1
    const b = f[4]; // RXCUI2
    const rela = f[7];
    if (rela === 'tradename_of') {
      const tb = tty.get(b);
      const ta = tty.get(a);
      if ((tb === 'SBD' && ta === 'SCD') || (tb === 'BPCK' && ta === 'GPCK')) tradenameOf.set(b, a);
    } else if (rela === 'has_ingredient') {
      if (tty.get(a) === 'BN') brandOf.set(b, a);
      else if (tty.get(a) === 'IN') add(ingredientsOf, b, a);
    } else if (rela === 'has_precise_ingredient') {
      if (tty.get(a) === 'PIN') add(preciseOf, b, a);
    } else if (rela === 'consists_of') {
      add(consistsOf, b, a);
    } else if (rela === 'contains') {
      add(contains, b, a);
    } else if (rela === 'has_dose_form') {
      if (tty.get(a) === 'DF') doseForm.set(b, name.get(a));
    }
  }

  /** Generic product an NDC's product rolls up to (SCD/GPCK), and whether the NDC itself is a brand. */
  function productOfCui(cui) {
    const t = tty.get(cui);
    if (t === 'SCD' || t === 'GPCK') return { product: cui, brandCui: null };
    if (t === 'SBD' || t === 'BPCK') {
      const g = tradenameOf.get(cui);
      if (g) return { product: g, brandCui: cui };
      return { product: cui, brandCui: cui }; // a brand with no generic equivalent in RxNorm
    }
    return null;
  }

  /** Ingredient names (IN) of a product, via its components; packs via the products they contain. */
  function ingredientNames(cui, depth = 0) {
    const out = new Set();
    for (const comp of consistsOf.get(cui) || []) for (const ing of ingredientsOf.get(comp) || []) out.add(name.get(ing));
    if (out.size === 0 && depth < 2) for (const sub of contains.get(cui) || []) for (const n of ingredientNames(sub, depth + 1)) out.add(n);
    if (out.size === 0) for (const ing of ingredientsOf.get(cui) || []) out.add(name.get(ing));
    return [...out].filter(Boolean).sort();
  }

  function saltNames(cui) {
    const out = new Set();
    for (const comp of consistsOf.get(cui) || []) for (const p of preciseOf.get(comp) || []) out.add(name.get(p));
    return [...out].filter(Boolean).sort();
  }

  /** Brand names of a generic product: the BN of every SBD that is a trade name of it. */
  const brandsOfProduct = new Map();
  for (const [sbd, scd] of tradenameOf) {
    const bn = brandOf.get(sbd);
    if (bn) add(brandsOfProduct, scd, name.get(bn));
  }

  return {
    tty, name, synonyms, ndc, tradenameOf, brandOf,
    productOfCui, ingredientNames, saltNames,
    doseFormOf: (cui) => doseForm.get(cui) || null,
    brandNames: (cui) => (brandsOfProduct.get(cui) || []).slice().sort(),
    brandNameOf: (sbd) => name.get(brandOf.get(sbd)) || null,
  };
}
