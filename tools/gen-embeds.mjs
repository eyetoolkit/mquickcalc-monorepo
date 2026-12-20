#!/usr/bin/env node
/**
 * P1-8 — embeddable widget generator for mQuickCalc.
 *
 * For each configured site/slug:
 *   1. Extracts the calculator markup (.calc-card blocks) and the page's own inline
 *      calculator script(s) from the source tool page (after stripping build-injected
 *      marker blocks, JSON-LD and external <script src>).
 *   2. Writes packages/<pkg>/embed/<slug>.html — a chrome-free page that renders the
 *      same calculator, carries a "Powered by mQuickCalc" attribution link with UTM
 *      tags, posts its height to the parent frame, and accepts the same query-string
 *      state that the full tool page does (handled by /js/p1-share.js).
 *   3. Regenerates packages/<pkg>/embed/index.html — a static list of all widgets on
 *      that site with copyable iframe snippets.
 *   4. Injects an "Embed this calculator" link into the source tool page
 *      (P1EMBED marker block, idempotent).
 *
 * Idempotent: embeds are rebuilt from source every run; the link block is replaced.
 *
 * Usage: node tools/gen-embeds.mjs [site-main|site-finance|site-health]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const CONFIG = {
  'site-main': {
    origin: 'https://mquickcalc.com',
    labels: { site: 'mQuickCalc', root: '/' },
    slugs: [
      'length-converter', 'weight-converter', 'temperature-converter', 'height-converter',
      'area-converter', 'volume-converter', 'speed-converter', 'time-converter',
      'angle-converter', 'energy-converter', 'power-converter', 'force-converter',
      'pressure-converter', 'pressure-head-converter', 'flow-rate-converter', 'frequency-converter',
      'wavelength-frequency-converter', 'data-storage-converter', 'data-transfer-rate-converter',
      'fuel-consumption-converter', 'fuel-volume-converter', 'cooking-converter', 'currency-converter',
      'percentage-calculator', 'unit-price-calculator',
    ],
    extras: [
      ['percentage-calculator', 'Solve "what is X% of Y", "X is what % of Y", percent change, increase/decrease — with the exact formula shown.'],
      ['unit-price-calculator', 'Compare price per unit between two pack sizes and see which one is actually cheaper.'],
    ],
  },
  'site-finance': {
    origin: 'https://finance.mquickcalc.com',
    labels: { site: 'mQuickCalc Finance', root: '/' },
    slugs: ['mortgage-calculator', 'loan-calculator', 'compound-interest-calculator', 'hourly-to-salary'],
  },
  'site-health': {
    origin: 'https://health.mquickcalc.com',
    labels: { site: 'mQuickCalc Health', root: '/' },
    slugs: ['calorie-calculator', 'bmi-calculator', 'target-heart-rate-calculator'],
  },
};

const START = '<!-- P1EMBED:START -->';
const END = '<!-- P1EMBED:END -->';
const ANCHOR = /<h2[^>]*>\s*(?:Frequently asked questions|Common questions)\s*<\/h2>|<h2[^>]*>\s*Related (?:calculators|converters|tools)[^<]*<\/h2>/i;

const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function stripMarkers(html) {
  let prev;
  do {
    prev = html;
    html = html.replace(/<!--\s*([A-Z0-9_-]+):START\s*-->[\s\S]*?<!--\s*\1:END\s*-->/g, '');
  } while (html !== prev);
  return html;
}

function titleOf(html) {
  const tm = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  let t = tm ? unesc(tm[1]).trim() : '';
  t = t.replace(/\s*\|\s*mQuickCalc.*$/i, '').split(/\s+[—–-]\s+/)[0].trim();
  return t || 'Calculator';
}
function descOf(html) {
  const m = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["' ]/i);
  return m ? unesc(m[1]).trim() : '';
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/**
 * Split the inner HTML of <div class="wrap"> into top-level blocks with balanced tags.
 * Naive regex splitting would break on nested divs, so this scans tags and tracks depth.
 */
function splitTopLevelBlocks(inner) {
  const blocks = [];
  let i = 0;
  const n = inner.length;
  while (i < n) {
    // skip whitespace between blocks
    while (i < n && /\s/.test(inner[i])) i++;
    if (i >= n) break;
    const start = i;
    // comment block
    if (inner.startsWith('<!--', i)) {
      const end = inner.indexOf('-->', i + 4);
      i = end === -1 ? n : end + 3;
      blocks.push(inner.slice(start, i));
      continue;
    }
    if (inner[i] !== '<') {
      // stray text: take up to the next tag
      const next = inner.indexOf('<', i);
      i = next === -1 ? n : next;
      blocks.push(inner.slice(start, i));
      continue;
    }
    // element block: scan until depth returns to 0
    let depth = 0;
    let j = i;
    while (j < n) {
      const nextTag = inner.indexOf('<', j);
      if (nextTag === -1) { j = n; break; }
      if (inner.startsWith('<!--', nextTag)) {
        const e = inner.indexOf('-->', nextTag + 4);
        j = e === -1 ? n : e + 3;
        if (depth === 0) break;
        continue;
      }
      const m = /^<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/.exec(inner.slice(nextTag));
      if (!m) { // not a tag (e.g. text "<" ) — treat as text
        j = nextTag + 1;
        if (depth === 0) { j = n; break; }
        continue;
      }
      const [full, closing, name, attrs, selfClose] = m;
      const lower = name.toLowerCase();
      if (lower === 'script' || lower === 'style' || lower === 'textarea') {
        const endToken = '</' + lower + '>';
        const e = inner.toLowerCase().indexOf(endToken, nextTag + full.length);
        const stop = e === -1 ? n : e + endToken.length;
        if (depth === 0) { j = stop; break; }
        j = stop;
        continue;
      }
      if (!closing) {
        if (!selfClose && !VOID_TAGS.has(lower)) depth++;
      } else {
        depth--;
        if (depth <= 0) { j = nextTag + full.length; break; }
      }
      j = nextTag + full.length;
      if (depth === 0) break;
    }
    blocks.push(inner.slice(start, j));
    i = j;
  }
  return blocks;
}

function collectRefs(scripts) {
  const ids = new Set();
  const classes = new Set();
  const code = scripts.join('\n');
  let m;
  const idRe1 = /getElementById\(\s*["']([^"']+)["']/g;
  while ((m = idRe1.exec(code))) ids.add(m[1]);
  const idRe2 = /querySelector(?:All)?\(\s*["']#([\w-]+)/g;
  while ((m = idRe2.exec(code))) ids.add(m[1]);
  const clsRe = /querySelector(?:All)?\(\s*["']\.([\w-]+)/g;
  while ((m = clsRe.exec(code))) classes.add(m[1]);
  // ids used inside `$('id')` helpers
  const helperRe = /\$\s*\(\s*["']([\w-]+)["']\s*\)/g;
  while ((m = helperRe.exec(code))) ids.add(m[1]);
  return { ids, classes };
}

/**
 * Extract the calculator's working DOM: the <div class="wrap"> children that the page's
 * calculator script actually touches — blocks containing .calc-card, any id/class the
 * script references, plus common result/table hooks. The long-form prose, FAQ and
 * related-tool sections are dropped (they are not part of the widget).
 */
function extractApp(clean, scripts) {
  // Work inside <main> only: JSON-LD blocks elsewhere in the document contain escaped
  // HTML that would otherwise be mistaken for real markup.
  const mainOpen = /<main\b[^>]*>/i.exec(clean);
  let mainInner = clean;
  if (mainOpen) {
    const closeIdx = clean.toLowerCase().indexOf('</main>', mainOpen.index);
    mainInner = clean.slice(mainOpen.index + mainOpen[0].length, closeIdx === -1 ? clean.length : closeIdx);
  }
  // Drop <script>/<style> bodies before scanning for the wrap container.
  const bare = mainInner.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  let blocks = splitTopLevelBlocks(bare);
  // Descend into a single wrapper <div class="wrap"> (or similar page container).
  for (let guard = 0; guard < 3; guard++) {
    const wrapIdx = blocks.findIndex(b => /^<div\b[^>]*class="[^"]*\bwrap\b/i.test(b));
    if (wrapIdx === -1) break;
    const wb = blocks[wrapIdx];
    const openEnd = wb.indexOf('>');
    const closeStart = wb.lastIndexOf('</div>');
    if (openEnd === -1 || closeStart <= openEnd) break;
    blocks = splitTopLevelBlocks(wb.slice(openEnd + 1, closeStart));
  }
  const refs = collectRefs(scripts);
  const kept = [];
  for (const b of blocks) {
    if (/^<script\b/i.test(b) || /^<style\b/i.test(b)) continue;
    if (/^<h1\b/i.test(b)) { kept.push(b); continue; }
    if (/class="[^"]*\bcalc-card\b/.test(b)) { kept.push(b); continue; }
    const hasId = [...b.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]);
    const hasCls = [...b.matchAll(/\bclass="([^"]+)"/g)].flatMap(x => x[1].split(/\s+/));
    const hookIds = ['result', 'results', 'output', 'calc-result', 'calc-output'];
    const hookCls = ['result', 'results', 'output', 'calc-result', 'calc-output', 'result-panel', 'result-card'];
    if (hasId.some(id => refs.ids.has(id) || hookIds.includes(id)) || hasCls.some(c => refs.classes.has(c) || hookCls.includes(c))) {
      kept.push(b);
    }
  }
  return kept.join('\n');
}

/** Inline, non-JSON-LD scripts that belong to the calculator itself. */
function extractInlineScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    if (/\bsrc\s*=/.test(attrs)) continue;
    if (/application\/ld\+json/i.test(attrs)) continue;
    if (/type\s*=\s*["'](?!text\/javascript|module)/i.test(attrs)) continue;
    if (!body.trim()) continue;
    // skip tiny analytics / feature-detect shims that reference only non-calculator APIs
    if (/googlesyndication|adsbygoogle|dataLayer\b/.test(body)) continue;
    out.push(body.trim());
  }
  return out;
}

function renderEmbed({ origin, siteLabel, slug, title, cards, scripts, rootPath }) {
  const toolUrl = `${origin}/tools/${slug}`;
  const shareJs = `${rootPath}js/p1-share.js`;
  const hasOwnH1 = /<h1\b/i.test(cards);
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)} — embeddable widget | ${esc(siteLabel)}</title>
<meta name="description" content="${esc(title)} — free embeddable calculator from ${esc(siteLabel)}. Runs entirely in the visitor's browser.">
<meta name="robots" content="noindex, follow">
<link rel="canonical" href="${toolUrl}">
<link rel="icon" type="image/svg+xml" href="${rootPath}favicon.svg">
<link rel="stylesheet" href="${rootPath}css/site.css">
<meta name="theme-color" content="#4f46e5">
<style>
  html,body{margin:0!important;padding:0!important;background:#fff;color:#0f172a}
  body{padding:12px!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  main.ep-page{padding:0!important;max-width:none!important;margin:0!important}
  .ep-page .page-title{font-size:1.15rem;line-height:1.3;margin:0 0 10px;text-align:left}
  .ep-page .calc-card{padding:12px;border:1px solid #e5e7eb;border-radius:8px;margin:0}
  .ep-page .lede,.ep-page .prose,.ep-page .faq-list,.ep-page .ad-slot{display:none!important}
  .ep-attr{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:10px 2px 0;font-size:12px;line-height:1.5;color:#6b7280}
  .ep-attr a{color:#4f46e5;text-decoration:none}
  .ep-attr a:hover{text-decoration:underline}
</style>
</head>
<body data-site="embed">
<main class="page ep-page" id="main-content">
${hasOwnH1 ? '' : `  <h1 class="page-title">${esc(title)}</h1>\n`}${cards.map(c => '  ' + c.split('\n').join('\n  ')).join('\n')}
  <p class="ep-attr">
    <a href="${toolUrl}?utm_source=embed&utm_medium=iframe&utm_campaign=${encodeURIComponent(slug)}" target="_blank" rel="noopener">Open the full calculator →</a>
    <span>Powered by <a href="${origin}/?utm_source=embed&utm_medium=iframe" target="_blank" rel="noopener">${esc(siteLabel)}</a></span>
  </p>
</main>
<script>
${scripts.join('\n')}
</script>
<script src="${shareJs}" defer></script>
<script>
(function(){
  if (window.parent === window) return;
  var last = 0;
  function send(){
    var h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    if (h !== last) { last = h; try { window.parent.postMessage({ type: 'mquickcalc-embed-height', slug: ${JSON.stringify(slug)}, height: h }, '*'); } catch (e) {} }
  }
  if (window.ResizeObserver) { try { new ResizeObserver(send).observe(document.documentElement); } catch (e) {} }
  window.addEventListener('load', send);
  window.addEventListener('resize', send);
  setTimeout(send, 80);
})();
</script>
</body>
</html>
`;
  return html;
}

function renderIndex({ pkg, cfg, entries }) {
  const { origin, labels } = cfg;
  const cards = entries.map(e => `      <div class="embed-card" id="${e.slug}">
        <h3>${esc(e.name)}</h3>
        <p>${esc(e.blurb)}</p>
        <textarea readonly aria-label="Embed code for ${esc(e.name)}" onclick="this.select()">&lt;iframe src="${origin}/embed/${e.slug}" width="100%" height="520" style="border:0;max-width:640px" loading="lazy" title="${esc(e.name)} — ${esc(labels.site)}"&gt;&lt;/iframe&gt;</textarea>
        <div class="embed-actions"><button type="button" data-code="&lt;iframe src=&quot;${origin}/embed/${e.slug}&quot; width=&quot;100%&quot; height=&quot;520&quot; style=&quot;border:0;max-width:640px&quot; loading=&quot;lazy&quot; title=&quot;${esc(e.name)} — ${esc(labels.site)}&quot;&gt;&lt;/iframe&gt;">Copy code</button>
          <a href="/tools/${e.slug}">Open tool</a>
        </div>
      </div>`).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Embed ${esc(labels.site)} calculators — free iframe widgets</title>
<meta name="description" content="Embed any ${esc(labels.site)} calculator on your blog or site with a single iframe snippet. Free, no sign-up, runs entirely in the visitor's browser.">
<meta name="robots" content="noindex, follow">
<link rel="canonical" href="${origin}/embed/">
<link rel="icon" type="image/svg+xml" href="${labels.root}favicon.svg">
<link rel="stylesheet" href="${labels.root}css/site.css">
<meta name="theme-color" content="#4f46e5">
<style>
.embed-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px;margin:24px 0}
.embed-card{border:1px solid var(--line,#e5e7eb);border-radius:14px;padding:16px 18px;background:#fff}
.embed-card:target{outline:2px solid var(--brand,#4f46e5);outline-offset:2px}
.embed-card h3{margin:0 0 4px;font-size:15.5px}
.embed-card p{margin:0 0 10px;font-size:13px;color:#6b7280}
.embed-card textarea{width:100%;height:78px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.5;padding:8px 10px;border:1px solid var(--line,#e5e7eb);border-radius:8px;background:#f8fafc;color:#0f172a;resize:vertical}
.embed-actions{display:flex;gap:8px;align-items:center;margin-top:8px}
.embed-actions button{font:inherit;font-size:13px;font-weight:600;padding:7px 14px;border-radius:8px;border:1px solid var(--brand,#4f46e5);background:var(--brand,#4f46e5);color:#fff;cursor:pointer}
.embed-actions a{font-size:13px}
</style>
</head>
<body data-site="${pkg === 'site-main' ? 'main' : pkg.replace('site-', '')}">
<main class="page">
  <h1 class="page-title">Embed a ${esc(labels.site)} calculator on your site</h1>
  <p class="lede">Every calculator below can be dropped into your own page with one iframe. The tools are free, need no sign-up, and the maths runs in your visitor's browser — no data leaves their device.</p>
  <div class="note" style="border-left:3px solid var(--brand,#4f46e5);padding:14px 16px;border-radius:0 10px 10px 0;margin:18px 0;font-size:14px">
    <strong>How to use:</strong> pick a calculator, copy the snippet, paste it into your HTML where you want it to appear. The iframe is responsive (100% width) and lazily loaded. Results can be pre-filled with query parameters, so a link with your numbers opens the widget already populated. Attribution is appreciated; the widget shows a small "Powered by ${esc(labels.site)}" link back to us.
  </div>
  <div class="embed-grid">
${cards}
  </div>
  <p class="text-muted">Embedding code changes the height attribute; the widget also reports its real height to the parent page via postMessage (<code>type: "mquickcalc-embed-height"</code>) if you want to resize it automatically.</p>
</main>
<script>
document.addEventListener('click', function (e) {
  var btn = e.target.closest('button[data-code]');
  if (!btn) return;
  var code = btn.getAttribute('data-code');
  var done = function () { var old = btn.textContent; btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = old; }, 1400); };
  var fallback = function () { var ta = btn.closest('.embed-card').querySelector('textarea'); ta.select(); document.execCommand('copy'); done(); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, fallback); else fallback();
});
</script>
</body>
</html>
`;
}

function processSite(pkg) {
  const cfg = CONFIG[pkg];
  if (!cfg) return;
  const siteDir = path.join(ROOT, 'packages', pkg);
  const embedDir = path.join(siteDir, 'embed');
  fs.mkdirSync(embedDir, { recursive: true });
  const rootPath = cfg.labels.root;
  const entries = [];
  let made = 0, skipped = [];
  const embedSlugs = new Set();

  // explicit extras first (blurb override), then every configured slug
  const extraBlurbs = new Map(cfg.extras || []);

  for (const slug of cfg.slugs) {
    const srcPath = path.join(siteDir, 'tools', `${slug}.html`);
    if (!fs.existsSync(srcPath)) { skipped.push(slug + ' (no page)'); continue; }
    const raw = fs.readFileSync(srcPath, 'utf8');
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const clean = stripMarkers(raw);
    const scripts = extractInlineScripts(clean);
    const app = extractApp(clean, scripts);
    if (!/class="[^"]*\bcalc-card\b/.test(app)) { skipped.push(slug + ' (no calc-card)'); continue; }
    const title = titleOf(raw);
    const html = renderEmbed({ origin: cfg.origin, siteLabel: cfg.labels.site, slug, title, cards: [app], scripts, rootPath });
    fs.writeFileSync(path.join(embedDir, `${slug}.html`), eol === '\r\n' ? html.split('\n').join('\r\n') : html);
    embedSlugs.add(slug);
    made++;

    // index entry
    const blurbs = {
      'percentage-calculator': 'What is X% of Y, X is what percent of Y, percentage change — formula shown.',
      'unit-price-calculator': 'Compare price per unit between two pack sizes and see which is cheaper.',
      'mortgage-calculator': 'Monthly payment, total interest, amortization schedule and 20% equity date.',
      'loan-calculator': 'Monthly payment, total interest and payoff schedule for any loan.',
      'compound-interest-calculator': 'Growth with monthly/quarterly/annual compounding, contributions and inflation.',
      'hourly-to-salary': 'Convert an hourly wage to weekly, monthly and yearly pay, with overtime.',
      'calorie-calculator': 'Daily calorie target from age, sex, height, weight and activity (Mifflin-St Jeor).',
      'bmi-calculator': 'Body mass index in metric or imperial units with category ranges.',
      'target-heart-rate-calculator': 'Training zones from maximum heart rate, three MHR formulas, Karvonen option.',
    };
    const desc = blurbs[slug] || extraBlurbs.get(slug) || descOf(raw) || title;
    entries.push({ slug, name: title, blurb: desc.length > 150 ? desc.slice(0, 147).trimEnd() + '…' : desc });

    // inject "Embed this calculator" link into the source page
    let page = raw;
    page = page.replace(new RegExp(`(?:\\r?\\n)+${START}[\\s\\S]*?${END}\\r?\\n?`, 'g'), '');
    const m = ANCHOR.exec(page);
    if (m) {
      const block = `${eol}${START}${eol}<p class="p1-embed-link" style="margin:18px 0 4px;font-size:13.5px;line-height:1.6"><a href="/embed/#${slug}">Embed this calculator on your site</a> <span style="color:var(--text-dim)">— free iframe snippet, works on any site, runs in the visitor's browser.</span></p>${eol}${END}${eol}`;
      page = page.slice(0, m.index) + block + page.slice(m.index);
    }
    if (page !== raw) fs.writeFileSync(srcPath, page);
  }

  // remove stale embeds whose slug is no longer generated/supported
  for (const f of fs.readdirSync(embedDir)) {
    if (!f.endsWith('.html') || f === 'index.html') continue;
    const slug = f.replace(/\.html$/, '');
    if (!embedSlugs.has(slug)) fs.unlinkSync(path.join(embedDir, f));
  }
  // index page
  fs.writeFileSync(path.join(embedDir, 'index.html'), renderIndex({ pkg, cfg, entries }));
  console.log(`   P1EMBED ${pkg}: ${made} embed pages, ${entries.length} index entries${skipped.length ? `, skipped: ${skipped.join('; ')}` : ''} (embed slugs: ${[...embedSlugs].length})`);
  return made;
}

const target = process.argv[2];
const pkgs = target ? [target] : Object.keys(CONFIG);
for (const pkg of pkgs) processSite(pkg);
