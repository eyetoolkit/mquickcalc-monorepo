#!/usr/bin/env node
/**
 * P1-8 verification — embeddable widgets + shareable result links.
 *
 * Loads every generated embed page in jsdom, runs its inline calculator script, and
 * checks: no script errors, real computed output, attribution links, iframe-friendly
 * markup. Then checks query-string hydration ("result links") by loading an embed with
 * parameters and running /js/p1-share.js, and checks the share button on a full tool page.
 *
 * Usage: node tools/test-embeds.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHARE_SRC = fs.readFileSync(path.join(ROOT, 'packages/brand-kit/js/p1-share.js'), 'utf8');

const SITES = {
  'site-main': { origin: 'https://mquickcalc.com', label: 'mQuickCalc' },
  'site-finance': { origin: 'https://finance.mquickcalc.com', label: 'mQuickCalc Finance' },
  'site-health': { origin: 'https://health.mquickcalc.com', label: 'mQuickCalc Health' },
};

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; }
  else { fail++; failures.push(name + (detail ? ' — ' + String(detail).slice(0, 300) : '')); }
}

const tick = (ms = 40) => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

function openHtml(html, url) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push('jsdomError: ' + (e && e.message)));
  vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));
  const dom = new JSDOM(html, {
    url,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
  });
  return { dom, doc: dom.window.document, win: dom.window, errors };
}

function setField(win, id, value) {
  const el = win.document.getElementById(id);
  if (!el) return false;
  if (el.type === 'checkbox') { el.checked = !!value; }
  else if (el.type === 'radio') { el.checked = !!value; }
  else { el.value = String(value); }
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
  return true;
}

function resultText(win) {
  const r = win.document.getElementById('result');
  return norm(r ? r.textContent : win.document.body.textContent);
}

async function loadEmbed(pkg, slug, opts = {}) {
  const html = fs.readFileSync(path.join(ROOT, 'packages', pkg, 'embed', slug + '.html'), 'utf8');
  const site = SITES[pkg];
  const url = opts.url || `${site.origin}/tools/${slug}`;
  const ctx = openHtml(html, url);
  await tick();
  if (opts.share) { ctx.win.eval(SHARE_SRC); await tick(); }
  return ctx;
}

console.log('\n=== every embed page: scripts run, output renders, attribution present ===');
const embedCounts = {};
for (const [pkg, site] of Object.entries(SITES)) {
  const dir = path.join(ROOT, 'packages', pkg, 'embed');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.html') && f !== 'index.html') : [];
  embedCounts[pkg] = files.length;
  check(`${pkg}: embed directory has pages`, files.length > 0, 'files=' + files.length);
  for (const file of files) {
    const slug = file.replace(/\.html$/, '');
    const html = fs.readFileSync(path.join(dir, file), 'utf8');
    check(`${pkg}/${slug}: noindex + canonical to tool page`, /name="robots" content="noindex, follow"/.test(html) && html.includes(`<link rel="canonical" href="${site.origin}/tools/${slug}">`));
    check(`${pkg}/${slug}: attribution + full-calculator link`, html.includes('Powered by') && html.includes(`href="${site.origin}/tools/${slug}?utm_source=embed`) && html.includes('target="_blank"'));
    check(`${pkg}/${slug}: height postMessage bridge`, html.includes('mquickcalc-embed-height'));
    check(`${pkg}/${slug}: loads /js/p1-share.js`, html.includes('/js/p1-share.js?v=') || html.includes('/js/p1-share.js'));
    const ctx = await loadEmbed(pkg, slug);
    const hasCard = !!ctx.doc.querySelector('.calc-card');
    check(`${pkg}/${slug}: calc-card present`, hasCard);
    check(`${pkg}/${slug}: no script errors`, ctx.errors.length === 0, ctx.errors.join(' | '));
    const out = resultText(ctx.win);
    check(`${pkg}/${slug}: initial result rendered`, out.length > 0 && !/^[—\-–\s]+$/.test(out), 'output=' + out.slice(0, 80));
    // generic interaction: bump the first editable numeric/text input and make sure nothing throws
    const el = Array.from(ctx.doc.querySelectorAll('.calc-card input, .calc-card select')).find(e => e.id && e.type !== 'checkbox' && e.type !== 'radio' && e.type !== 'hidden');
    if (el) {
      setField(ctx.win, el.id, el.tagName === 'SELECT' ? el.options[el.options.length - 1].value : '3');
      await tick(20);
      check(`${pkg}/${slug}: interaction keeps page healthy`, ctx.errors.length === 0, ctx.errors.join(' | '));
    }
    ctx.win.close();
  }
}
console.log(`   embed counts: ${JSON.stringify(embedCounts)}`);

console.log('\n=== finance / health embeds: exact computed results ===');
const CASES = [
  { pkg: 'site-finance', slug: 'mortgage-calculator', inputs: { homePrice: 450000, downPct: 0, downType: 'pct', rate: 6.75, term: '30' }, expect: ['2,919', '600,729'] },
  { pkg: 'site-finance', slug: 'loan-calculator', inputs: { principal: 25000, rate: 7, years: 5 }, expect: ['495.03', '4,701.80'] },
  // page renders whole-dollar figures: 10,000 × 1.07^10 = 19,671.51 → $19,672; interest $9,672
  { pkg: 'site-finance', slug: 'compound-interest-calculator', inputs: { principal: 10000, rate: 7, years: 10, compound: '1', contrib: 0, inflation: 0 }, expect: ['19,672', '9,672'] },
  { pkg: 'site-finance', slug: 'hourly-to-salary', inputs: { hourly: 25, hours: 40, weeks: 50, overtime: 0 }, expect: ['50,000', '4,166.67'] },
  // daily kcal = (10×70 + 6.25×175 − 5×30 + 5) × 1.55 = 2555.6 → 2556 (rendered without separator)
  { pkg: 'site-health', slug: 'calorie-calculator', inputs: { weight: 70, height: 175, age: 30, sex: 'male', activity: '1.55' }, expect: ['2556'] },
  { pkg: 'site-health', slug: 'bmi-calculator', inputs: { heightCm: 175, weightKg: 70 }, expect: ['22.9'] },
  // age debounce is 400 ms; MHR 220−30=190 → 50% = 95, 60% = 114
  { pkg: 'site-health', slug: 'target-heart-rate-calculator', inputs: { age: 30, method: '220' }, expect: ['190 bpm', '95—114'], wait: 520 },
  { pkg: 'site-main', slug: 'percentage-calculator', inputs: { mode: 'percent-of', a: 15, b: 80 }, expect: ['12'] },
  { pkg: 'site-main', slug: 'unit-price-calculator', inputs: { aPrice: 3.99, aSize: 12, bPrice: 5.29, bSize: 20 }, expect: ['20.5'] },
];
for (const c of CASES) {
  const ctx = await loadEmbed(c.pkg, c.slug);
  for (const [id, v] of Object.entries(c.inputs)) {
    const found = setField(ctx.win, id, v);
    if (!found) check(`${c.slug}: input #${id} exists`, false);
  }
  await tick(c.wait || 30);
  const out = resultText(ctx.win);
  for (const want of c.expect) check(`${c.slug}: shows ${want}`, out.includes(want), out.slice(0, 200));
  check(`${c.slug}: no errors after input`, ctx.errors.length === 0, ctx.errors.join(' | '));
  ctx.win.close();
}

console.log('\n=== shareable result links (query-string hydration) ===');
{
  const ctx = await loadEmbed('site-finance', 'loan-calculator', { share: true, url: 'https://finance.mquickcalc.com/tools/loan-calculator?principal=30000&rate=8&years=6' });
  await tick(40);
  const out = resultText(ctx.win);
  check('hydrates principal/rate/years from URL', out.includes('526.00') && out.includes('37,871.80'), out.slice(0, 200));
  check('page does not keep foreign params in built links', !ctx.win.__mqcShare.buildUrl().includes('principal=25000'), ctx.win.__mqcShare && ctx.win.__mqcShare.buildUrl());
  const built = ctx.win.__mqcShare.buildUrl();
  check('built URL carries non-default inputs', built.includes('principal=30000') && built.includes('rate=8') && built.includes('years=6'), built);
  check('hydration leaves no errors', ctx.errors.length === 0, ctx.errors.join(' | '));
  ctx.win.close();
}
{
  // share button attaches to the existing .tool-share group on a real tool page
  const html = fs.readFileSync(path.join(ROOT, 'packages/site-finance/tools/loan-calculator.html'), 'utf8');
  const ctx = openHtml(html, 'https://finance.mquickcalc.com/tools/loan-calculator');
  await tick();
  const group = ctx.doc.createElement('div');
  group.className = 'tool-share';
  ctx.doc.querySelector('.calc-card').appendChild(group);
  ctx.win.eval(SHARE_SRC);
  await tick(30);
  const btn = group.querySelector('.ts-state');
  check('result-link button added to .tool-share', !!btn);
  setField(ctx.win, 'principal', 30000);
  setField(ctx.win, 'rate', 8);
  const url = ctx.win.__mqcShare.buildUrl();
  check('share URL reflects edited inputs', url.includes('principal=30000') && url.includes('rate=8'), url);
  check('unchanged defaults stay out of the share URL', !url.includes('years='), url);
  check('share page has no script errors', ctx.errors.length === 0, ctx.errors.join(' | '));
  ctx.win.close();
}
{
  // defaults produce a clean URL (no params at all)
  const ctx = await loadEmbed('site-finance', 'loan-calculator', { share: true, url: 'https://finance.mquickcalc.com/tools/loan-calculator' });
  const url = ctx.win.__mqcShare.buildUrl();
  check('default state builds URL without query noise', url === 'https://finance.mquickcalc.com/tools/loan-calculator' || !url.includes('principal='), url);
  ctx.win.close();
}

console.log('\n=== embed index pages ===');
for (const [pkg, site] of Object.entries(SITES)) {
  const idx = path.join(ROOT, 'packages', pkg, 'embed/index.html');
  if (!fs.existsSync(idx)) { check(`${pkg}: embed index exists`, false); continue; }
  const html = fs.readFileSync(idx, 'utf8');
  const cards = (html.match(/class="embed-card"/g) || []).length;
  check(`${pkg}: embed index lists all embeds`, cards === embedCounts[pkg], `cards=${cards}, embeds=${embedCounts[pkg]}`);
  check(`${pkg}: snippets point at /embed/<slug>`, html.includes(`${site.origin}/embed/`) && html.includes('loading="lazy"'));
  const ctx = openHtml(html, `${site.origin}/embed/`);
  await tick();
  check(`${pkg}: embed index runs cleanly`, ctx.errors.length === 0, ctx.errors.join(' | '));
  ctx.win.close();
}

console.log('\n=== discoverability on tool pages ===');
for (const [pkg, site] of Object.entries(SITES)) {
  const dir = path.join(ROOT, 'packages', pkg, 'embed');
  if (!fs.existsSync(dir)) continue;
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.html') && f !== 'index.html')) {
    const slug = file.replace(/\.html$/, '');
    const page = fs.readFileSync(path.join(ROOT, 'packages', pkg, 'tools', slug + '.html'), 'utf8');
    check(`${pkg}/${slug}: tool page links to /embed/#${slug}`, page.includes(`href="/embed/#${slug}"`));
    check(`${pkg}/${slug}: tool page loads p1-share.js`, page.includes('/js/p1-share.js?v='));
  }
}

console.log(`\n=== embeds TOTAL: ${pass} passed, ${fail} failed ===`);
if (fail) { console.log('Failures:'); for (const f of failures.slice(0, 40)) console.log('  ✗ ' + f); }
process.exit(fail ? 1 : 0);
