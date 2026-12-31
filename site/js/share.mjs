import { ASSUMPTIONS, money } from './core.mjs';
import { NO_DATE } from './dates.mjs';

export const AI_CHATS = [
  { name: 'Claude', url: 'https://claude.ai/new?q=' },
  { name: 'ChatGPT', url: 'https://chatgpt.com/?prompt=' },
  { name: 'Grok', url: 'https://grok.com/?q=' },
  { name: 'Perplexity', url: 'https://www.perplexity.ai/?q=' },
];
export const MAX_LINK = 6000;
export const MAX_TEXT = 20000;
export const PASTE_PROMPT = 'I’ve copied some drug price data from Drug Price Check (drug-prices.usefulailab.org) and will paste it in my next message. Wait for it, then help me understand it. If something isn’t in the data, say so rather than guess.';
const CLOSING = 'If something isn’t in this data, say so rather than guess. Prices are estimates from public data, not medical advice: don’t suggest stopping or switching a medicine without a pharmacist or doctor.';

// Never put personal numbers in a URL; fall back to copy-then-paste when personal or too long.
export function aiLinks(text, { personal = false } = {}) {
  const full = AI_CHATS.map((c) => c.url + encodeURIComponent(text));
  const inLink = !personal && full.every((u) => u.length <= MAX_LINK);
  const fallback = encodeURIComponent(PASTE_PROMPT);
  return AI_CHATS.map((c, i) => ({ name: c.name, href: inLink ? full[i] : c.url + fallback, copyFirst: !inLink }));
}

export function table(head, rows) {
  const cell = (v) => String(v ?? '').replace(/[|\r\n]+/g, ' ').trim();
  return [head, head.map(() => '---'), ...rows].map((r) => `| ${r.map(cell).join(' | ')} |`).join('\n');
}

export function searchText({ query, url, results, total, stale = [] }, max = 40) {
  const shown = results.slice(0, max);
  return cap([
    `Drug Price Check search for “${query}” (${url}): ${total === shown.length ? `${total} drugs` : `the first ${shown.length} of ${total} drugs`}, prices from public data (NADAC, Medicaid’s survey of what pharmacies pay; Medicare Part D plan files).`,
    ...stale, '',
    table(['Drug', 'Strength shown', 'Price', 'What the price is', 'Date of the price'], shown.map((r) => [r.drug, r.strength, r.price, r.basis, r.when || NO_DATE])), '',
    `Prices are for a 30-day supply of tablets or capsules (one a day) at the strength shown, otherwise per unit. A cost-based cash price is what pharmacies pay (NADAC) plus a ${money(ASSUMPTIONS.dispensingFee)} dispensing fee. Brand-name prices are before the confidential rebates drug makers pay insurers.`, '',
    'Suggested question: which of these is the drug I take, and what should I expect to pay for it?',
    CLOSING,
  ].join('\n'), url);
}

export function drugText(d) {
  const hasMine = d.mine?.length > 0;
  const lines = [
    `Drug Price Check prices for ${d.name}, ${d.strength}, ${d.supply} (${d.url}).`,
    ...(d.stale || []), '',
    table(['Price', 'Amount', 'How it’s worked out', 'Source', 'Date'], d.prices.map((p) => [p.name, p.amount, p.how, p.source, p.when || NO_DATE])), '',
  ];
  if (d.trend) lines.push(d.trend);
  if (d.save?.length) lines.push('', 'Ways to pay less (estimates; ask a pharmacist or doctor before changing anything):', ...d.save.map((x) => `- ${x}`));
  if (d.costPlus) lines.push(`Cost Plus Drugs’ real price: ${d.costPlus}`);
  if (hasMine) lines.push('', 'My numbers:', ...d.mine.map((m) => `- ${m}`));
  lines.push('', ...d.caveats.map((c) => `- ${c}`), '',
    `Suggested question: ${hasMine ? 'is my copay a fair price compared with these, and what should I ask my pharmacist?' : 'what is a fair price to pay for this, and what should I ask my pharmacist?'}`,
    CLOSING);
  return cap(lines.join('\n'), d.url);
}

function cap(text, url) {
  if (text.length <= MAX_TEXT) return text;
  const note = `\n… (cut to ${MAX_TEXT.toLocaleString('en-US')} characters; the full view is at ${url})`;
  return text.slice(0, MAX_TEXT - note.length) + note;
}
