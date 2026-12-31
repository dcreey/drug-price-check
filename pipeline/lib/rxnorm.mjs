// Load RxNorm Current Prescribable Content RRF tables (NDC -> RxCUI, names, ingredients, brands, dose forms).
import { fileLines } from './io.mjs';
import { join } from 'node:path';

const PRODUCT_TTYS = new Set(['SCD', 'SBD', 'GPCK', 'BPCK']);
const NAME_TTYS = new Set(['SCD', 'SBD', 'GPCK', 'BPCK', 'IN', 'PIN', 'MIN', 'BN', 'DF']);

export async function loadRxNorm(dir) {
  const tty = new Map(), name = new Map();
  for await (const line of fileLines(join(dir, 'RXNCONSO.RRF'))) {
    const f = line.split('|');
    if (f[11] !== 'RXNORM' || f[16] !== 'N' || !NAME_TTYS.has(f[12])) continue;
    if (!tty.has(f[0]) || PRODUCT_TTYS.has(f[12])) { tty.set(f[0], f[12]); name.set(f[0], f[14]); }
  }

  // Prefer unsuppressed (SUPPRESS=N) NDC mappings; fall back to suppressed ones for older NDCs.
  const ndc = new Map(), ndcOld = new Map();
  for await (const line of fileLines(join(dir, 'RXNSAT.RRF'))) {
    if (!line.includes('|NDC|RXNORM|')) continue;
    const f = line.split('|');
    if (f[8] !== 'NDC' || f[9] !== 'RXNORM' || !/^\d{11}$/.test(f[10])) continue;
    if (f[11] === 'N') ndc.set(f[10], f[0]);
    else if (!ndcOld.has(f[10])) ndcOld.set(f[10], f[0]);
  }
  for (const [k, v] of ndcOld) if (!ndc.has(k)) ndc.set(k, v);

  const tradenameOf = new Map(), brandOf = new Map(), consistsOf = new Map();
  const ingredientsOf = new Map(), preciseOf = new Map(), contains = new Map(), doseForm = new Map();
  const add = (m, k, v) => { const a = m.get(k) || (m.set(k, []), m.get(k)); if (!a.includes(v)) a.push(v); };

  // RXNREL rows read "RXCUI2 <RELA> RXCUI1" (b <rela> a).
  for await (const line of fileLines(join(dir, 'RXNREL.RRF'))) {
    const f = line.split('|');
    if (f[10] !== 'RXNORM') continue;
    const a = f[0], b = f[4], rela = f[7], ta = tty.get(a), tb = tty.get(b);
    if (rela === 'tradename_of' && ((tb === 'SBD' && ta === 'SCD') || (tb === 'BPCK' && ta === 'GPCK'))) tradenameOf.set(b, a);
    else if (rela === 'has_ingredient' && ta === 'BN') brandOf.set(b, a);
    else if (rela === 'has_ingredient' && ta === 'IN') add(ingredientsOf, b, a);
    else if (rela === 'has_precise_ingredient' && ta === 'PIN') add(preciseOf, b, a);
    else if (rela === 'consists_of') add(consistsOf, b, a);
    else if (rela === 'contains') add(contains, b, a);
    else if (rela === 'has_dose_form' && ta === 'DF') doseForm.set(b, name.get(a));
  }

  function productOfCui(cui) {
    const t = tty.get(cui);
    if (t === 'SCD' || t === 'GPCK') return { product: cui, brandCui: null };
    if (t === 'SBD' || t === 'BPCK') return { product: tradenameOf.get(cui) || cui, brandCui: cui };
    return null;
  }

  function ingredientNames(cui, depth = 0) {
    const out = new Set();
    for (const comp of consistsOf.get(cui) || []) for (const ing of ingredientsOf.get(comp) || []) out.add(name.get(ing));
    if (!out.size && depth < 2) for (const sub of contains.get(cui) || []) for (const n of ingredientNames(sub, depth + 1)) out.add(n);
    if (!out.size) for (const ing of ingredientsOf.get(cui) || []) out.add(name.get(ing));
    return [...out].filter(Boolean).sort();
  }

  function saltNames(cui) {
    const out = new Set();
    for (const comp of consistsOf.get(cui) || []) for (const p of preciseOf.get(comp) || []) out.add(name.get(p));
    return [...out].filter(Boolean).sort();
  }

  const brandsOfProduct = new Map();
  for (const [sbd, scd] of tradenameOf) if (brandOf.has(sbd)) add(brandsOfProduct, scd, name.get(brandOf.get(sbd)));

  return {
    tty, name, ndc, productOfCui, ingredientNames, saltNames,
    doseFormOf: (cui) => doseForm.get(cui) || null,
    brandNames: (cui) => (brandsOfProduct.get(cui) || []).slice().sort(),
    brandNameOf: (sbd) => name.get(brandOf.get(sbd)) || null,
  };
}
