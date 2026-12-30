// "Copy for AI": the text a person can take to the AI chat of their choice, and the links that open one.
// Pure functions (no page access), shared by the page and the tests. Nothing here is sent anywhere by the site:
// the person copies the text, or opens the AI's own site with a link.
import { ASSUMPTIONS, money } from './core.mjs';
import { NO_DATE } from './dates.mjs';

// Link formats checked in December 2026 (same as usefulailab.org). Gemini and Copilot ignore prompts in links.
export const AI_CHATS = [
  { name: 'Claude', url: 'https://claude.ai/new?q=' },
  { name: 'ChatGPT', url: 'https://chatgpt.com/?prompt=' },
  { name: 'Grok', url: 'https://grok.com/?q=' },
  { name: 'Perplexity', url: 'https://www.perplexity.ai/?q=' },
];
export const MAX_LINK = 6000; // longest link that carries the data itself
export const MAX_TEXT = 20000; // longest text copied
export const PASTE_PROMPT = 'I’ve copied some drug price data from Drug Price Check (drug-prices.usefulailab.org) and will paste it in my next message. Wait for it, then help me understand it. If something isn’t in the data, say so rather than guess.';

/**
 * The "Ask ..." links. The data goes in the link only when it isn't personal and every link stays under MAX_LINK;
 * otherwise the link carries PASTE_PROMPT and the page copies the data when it's clicked (copyFirst).
 */
export function aiLinks(text, { personal = false } = {}) {
  const full = AI_CHATS.map((c) => c.url + encodeURIComponent(text));
  const inLink = !personal && full.every((u) => u.length <= MAX_LINK);
  return AI_CHATS.map((c, i) => ({ name: c.name, href: inLink ? full[i] : c.url + encodeURIComponent(PASTE_PROMPT), copyFirst: !inLink }));
}

/** A Markdown table; cells lose pipes and line breaks. */
export function table(head, rows) {
  const cell = (v) => String(v == null ? '' : v).replace(/[|\r\n]+/g, ' ').trim();
  return [head, head.map(() => '---'), ...rows].map((r) => '| ' + r.map(cell).join(' | ') + ' |').join('\n');
}

const CLOSING = 'If something isn’t in this data, say so rather than guess. Prices are estimates from public data, not medical advice: don’t suggest stopping or switching a medicine without a pharmacist or doctor.';

/**
 * Text for a search: what was searched, the page address, and up to `max` results.
 * results = [{ drug, strength, price, basis, when }] (already formatted; when is the price's date). stale = warnings about old data.
 */
export function searchText({ query, url, results, total, stale = [] }, max = 40) {
  const shown = results.slice(0, max);
  const lines = [
    `Drug Price Check search for “${query}” (${url}): ${total === shown.length ? `${total} drugs` : `the first ${shown.length} of ${total} drugs`}, prices from public data (NADAC, Medicaid’s survey of what pharmacies pay; Medicare Part D plan files).`,
    ...stale,
    '',
    table(['Drug', 'Strength shown', 'Price', 'What the price is', 'Date of the price'], shown.map((r) => [r.drug, r.strength, r.price, r.basis, r.when || NO_DATE])),
    '',
    `Prices are for a 30-day supply of tablets or capsules (one a day) at the strength shown, otherwise per unit. A cost-based cash price is what pharmacies pay (NADAC) plus a ${money(ASSUMPTIONS.dispensingFee)} dispensing fee. Brand-name prices are before the confidential rebates drug makers pay insurers.`,
    '',
    'Suggested question: which of these is the drug I take, and what should I expect to pay for it?',
    CLOSING,
  ];
  return cap(lines.join('\n'), url);
}

/**
 * Text for a drug page. d = { name, strength, supply, url, prices: [{ name, amount, how, source, when }], stale: [..], trend, save: [..], costPlus,
 * caveats: [..], mine: [..] (the person's numbers, only when they chose to include them) }.
 */
export function drugText(d) {
  const lines = [
    `Drug Price Check prices for ${d.name}, ${d.strength}, ${d.supply} (${d.url}).`,
    ...(d.stale || []),
    '',
    table(['Price', 'Amount', 'How it’s worked out', 'Source', 'Date'], d.prices.map((p) => [p.name, p.amount, p.how, p.source, p.when || NO_DATE])),
    '',
  ];
  if (d.trend) lines.push(d.trend);
  if (d.save && d.save.length) lines.push('', 'Ways to pay less (estimates; ask a pharmacist or doctor before changing anything):', ...d.save.map((x) => `- ${x}`));
  if (d.costPlus) lines.push(`Cost Plus Drugs’ real price: ${d.costPlus}`);
  if (d.mine && d.mine.length) lines.push('', 'My numbers:', ...d.mine.map((m) => `- ${m}`));
  lines.push('', ...d.caveats.map((c) => `- ${c}`), '',
    `Suggested question: ${d.mine && d.mine.length ? 'is my copay a fair price compared with these, and what should I ask my pharmacist?' : 'what is a fair price to pay for this, and what should I ask my pharmacist?'}`,
    CLOSING);
  return cap(lines.join('\n'), d.url);
}

function cap(text, url) {
  if (text.length <= MAX_TEXT) return text;
  const note = `\n… (cut to ${MAX_TEXT.toLocaleString('en-US')} characters; the full view is at ${url})`;
  return text.slice(0, MAX_TEXT - note.length) + note;
}
