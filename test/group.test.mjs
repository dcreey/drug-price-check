// Tests for grouping strengths into drugs and the strength a drug opens with (pipeline/lib/group.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drugOf, parseName, pickDefault, uniqueLabels, slugify } from '../pipeline/lib/group.mjs';

const OT = 'Oral Tablet';
const ERT = 'Extended Release Oral Tablet';
const g = (id, rxName, doseForm, tty = 'SCD') => drugOf({ id, rxName, doseForm, tty });

test('strengths of one ingredient and form are one drug', () => {
  const a = g('617312', 'atorvastatin 10 MG Oral Tablet', OT);
  const b = g('617310', 'atorvastatin 20 MG Oral Tablet', OT);
  assert.equal(a.key, b.key);
  assert.equal(a.name, 'Atorvastatin oral tablet');
  assert.equal(a.slug, 'atorvastatin-oral-tablet');
  assert.equal(b.strength, '20 mg');
});

test('a brand-only product joins the generic drug, labelled with its brand', () => {
  const sbd = g('1', 'atorvastatin 20 MG Oral Tablet [Lipitor]', OT, 'SBD');
  assert.equal(sbd.key, g('617310', 'atorvastatin 20 MG Oral Tablet', OT).key);
  assert.equal(sbd.strength, '20 mg (Lipitor)');
});

test('combinations, other forms, release and salts are different drugs', () => {
  const single = g('617310', 'atorvastatin 20 MG Oral Tablet', OT).key;
  const combo = g('2', 'amlodipine 5 MG / atorvastatin 20 MG Oral Tablet', OT);
  assert.notEqual(combo.key, single);
  assert.equal(combo.name, 'Amlodipine / atorvastatin oral tablet');
  assert.equal(combo.strength, 'amlodipine 5 mg / atorvastatin 20 mg');
  assert.notEqual(g('3', 'atorvastatin 4 MG/ML Oral Suspension', 'Oral Suspension').key, single);
  const ir = g('4', 'metformin hydrochloride 500 MG Oral Tablet', OT).key;
  const er = g('5', '24 HR metformin hydrochloride 500 MG Extended Release Oral Tablet', ERT);
  assert.notEqual(er.key, ir);
  assert.equal(er.name, 'Metformin hydrochloride extended release oral tablet (24 hr)');
  assert.notEqual(g('6', '12 HR bupropion hydrochloride 150 MG Extended Release Oral Tablet', ERT).key,
    g('7', '24 HR bupropion hydrochloride 150 MG Extended Release Oral Tablet', ERT).key);
  assert.notEqual(g('8', 'doxycycline hyclate 100 MG Oral Tablet', OT).key, g('9', 'doxycycline monohydrate 100 MG Oral Tablet', OT).key);
  const osm = g('10', 'Osmotic 24 HR metformin hydrochloride 500 MG Extended Release Oral Tablet', ERT);
  assert.notEqual(osm.key, er.key);
  assert.equal(osm.name, 'Metformin hydrochloride extended release oral tablet (osmotic, 24 hr)');
});

test('package size goes in the strength label, not the drug', () => {
  const a = g('11', '3 ML insulin glargine 100 UNT/ML Pen Injector', 'Pen Injector');
  const b = g('12', '1.5 ML insulin glargine 300 UNT/ML Pen Injector', 'Pen Injector');
  assert.equal(a.key, b.key);
  assert.equal(a.strength, '100 units/mL, 3 mL');
  const inh = g('13', 'NDA020503 200 ACTUAT albuterol 0.09 MG/ACTUAT Metered Dose Inhaler', 'Metered Dose Inhaler');
  assert.equal(inh.strength, '0.09 mg/actuation, 200 actuations');
  assert.equal(inh.name, 'Albuterol metered dose inhaler');
});

test('packs and unknown names are drugs of their own', () => {
  const p = drugOf({ id: '754508', name: '{1 (aprepitant 125 mg oral capsule) / 2 (aprepitant 80 mg oral capsule) } pack', rxName: '{1 (aprepitant 125 MG Oral Capsule) / 2 (aprepitant 80 MG Oral Capsule) } Pack', tty: 'GPCK', doseForm: 'Pack' });
  assert.equal(p.key, 'solo:754508');
  assert.match(p.slug, /-754508$/);
  assert.equal(drugOf({ id: 'nwater', name: 'Water For Injection', rxName: null }).key, 'solo:nwater');
  assert.equal(parseName('something odd', OT), null);
});

test('identical labels get brand names, then RxNorm ids', () => {
  const m = [
    { id: '1', strength: '0.09 mg/actuation, 200 actuations', brands: ['ProAir'] },
    { id: '2', strength: '0.09 mg/actuation, 200 actuations', brands: ['Ventolin'] },
    { id: '3', strength: '0.09 mg/actuation, 200 actuations', brands: [] },
    { id: '4', strength: '0.09 mg/actuation, 60 actuations', brands: [] },
  ];
  uniqueLabels(m);
  assert.deepEqual(m.map((x) => x.strength), [
    '0.09 mg/actuation, 200 actuations (ProAir)', '0.09 mg/actuation, 200 actuations (Ventolin)',
    '0.09 mg/actuation, 200 actuations (RxNorm 3)', '0.09 mg/actuation, 60 actuations']);
});

test('default strength: priced, widely made, then the middle one', () => {
  const P = (id, mg, flags, ndcs, formularies = 300) => ({ id, name: `X ${mg} mg oral tablet`, flags, ndcs, formularies });
  // atorvastatin-like: four strengths with near-equal package-code counts -> the lower middle (20 mg)
  assert.equal(pickDefault([P('10', 10, 7, 66), P('20', 20, 7, 65), P('40', 40, 7, 66), P('80', 80, 7, 63)]), '20');
  // a strength with many more package codes wins
  assert.equal(pickDefault([P('a', 5, 7, 31), P('b', 10, 7, 34), P('c', 20, 7, 36), P('d', 30, 7, 21), P('e', 40, 7, 35)]), 'c');
  // a generic price beats a brand-only or Medicare-only strength
  assert.equal(pickDefault([P('g', 50, 1, 3), P('m', 100, 4, 0), P('b', 200, 2, 40)]), 'g');
  // no package codes at all: the most formularies
  assert.equal(pickDefault([P('x', 1, 4, 0, 10), P('y', 2, 4, 0, 300)]), 'y');
  assert.equal(pickDefault([P('only', 1, 0, 0, 0)]), 'only');
});

test('slugs are plain', () => {
  assert.equal(slugify('Amlodipine / atorvastatin oral tablet'), 'amlodipine-atorvastatin-oral-tablet');
  assert.match(slugify('x'.repeat(300)), /^x{100}$/);
});
