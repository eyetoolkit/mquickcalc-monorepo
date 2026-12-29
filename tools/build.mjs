#!/usr/bin/env node
/**
 * mQuickCalc monorepo build script
 *
 * 把 packages/brand-kit 的共享文件复制到每个 site 包，生成最终可直接 deploy 的目录。
 *
 * 用法：
 *   node tools/build.mjs                   # 全量构建所有 site
 *   node tools/build.mjs site-main         # 只构建 site-main
 *
 * 输出：
 *   packages/<site>/ 是最终产物
 *   - 可以直接 `wrangler pages deploy packages/site-main --project-name=mquickcalc`
 *
 * 为什么需要这个脚本而不是直接 cp？
 *   因为有些文件需要"site-specific + brand-kit base"的组合：
 *   - _headers：brand-kit 里有一份基础，但每个 site 可能要追加（如 cache-control）
 *   - manifest.webmanifest：每个 site 有自己的主题色
 *   - fonts/：brand-kit 自带
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildVerificationPanel } from './verification-data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BRAND_KIT = path.join(ROOT, 'packages', 'brand-kit');

const SITES = [
  { pkg: 'site-main',      cfProject: 'mquickcalc' },
  { pkg: 'site-finance',   cfProject: 'mquickcalc-finance' },
  { pkg: 'site-health',    cfProject: 'mquickcalc-health' },
  { pkg: 'site-insurance', cfProject: 'mquickcalc-cover' },
];

function exists(p) { try { fs.accessSync(p); return true; } catch { return false; } }

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function copyFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

/**
 * 同步 brand-kit → site 包。
 * 规则：
 *   - brand-kit/css/, js/, fonts/, sw.js → 直接覆盖 site 包
 *   - brand-kit/_headers → 追加（site 包里如果有同名 _headers，保留 site 自己的；否则用 brand-kit 的）
 */
function syncBrandKit(siteDir) {
  // 1. 直接覆盖（css/, js/, fonts/）
  for (const sub of ['css', 'js', 'fonts']) {
    const src = path.join(BRAND_KIT, sub);
    if (exists(src)) copyDir(src, path.join(siteDir, sub));
  }
  // 1a. 删除 legacy site.js (single 22KB file replaced by site-core/icons/enhance/meters)
  const legacySiteJs = path.join(siteDir, 'js', 'site.js');
  if (exists(legacySiteJs)) {
    fs.unlinkSync(legacySiteJs);
  }
  // 2. sw.js
  const swSrc = path.join(BRAND_KIT, 'sw.js');
  if (exists(swSrc)) copyFile(swSrc, path.join(siteDir, 'sw.js'));
  // 3. _headers：site 包里没有就用 brand-kit 的
  const siteHeaders = path.join(siteDir, '_headers');
  if (!exists(siteHeaders)) {
    const kitHeaders = path.join(BRAND_KIT, '_headers');
    if (exists(kitHeaders)) copyFile(kitHeaders, siteHeaders);
  }
}

function reportSite(site) {
  const dir = path.join(ROOT, 'packages', site.pkg);
  if (!exists(dir)) return null;
  const files = walk(dir);
  const total = files.reduce((s, f) => s + fs.statSync(f).size, 0);
  return { pkg: site.pkg, files: files.length, bytes: total };
}

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

/**
 * Replace legacy <script src="/js/site.js"> with the 4-file split.
 *
 * Pattern A (homepage + non-tool pages, no #calcBtn):
 *   <script src="/js/site.js"></script>
 *     →
 *   <script src="/js/site-core.js" defer></script>
 *   <script src="/js/site-icons.js" defer></script>
 *   <script src="/js/site-enhance.js" defer></script>
 *
 * Pattern B (tool pages, has #calcBtn / result area):
 *   <script src="/js/site.js"></script>
 *     →
 *   <script src="/js/site-core.js" defer></script>
 *   <script src="/js/site-enhance.js" defer></script>
 *   <script src="/js/site-meters.js" defer></script>
 *
 * (Site-icons is omitted from tool pages because tool cards don't have emoji grids.)
 *
 * Idempotent: running twice is safe (the second pass finds no /js/site.js to replace).
 */
function replaceLegacySiteJs(siteDir) {
  const htmlFiles = walk(siteDir).filter(p => p.endsWith('.html'));
  let touched = 0;
  for (const f of htmlFiles) {
    let html = fs.readFileSync(f, 'utf8');
    // match <script src="/js/site.js"> optionally with defer
    const m = html.match(/<script\s+src=["']\/js\/site\.js["'](\s+defer)?\s*><\/script>/);
    if (!m) continue;
    // Detect tool page by presence of #calcBtn (heuristic)
    const isToolPage = /id=["']calcBtn["']/.test(html) || /window\.__renderMeters/.test(html);
    const replacement = isToolPage
      ? '<script src="/js/site-core.js" defer></script>\n  <script src="/js/site-enhance.js" defer></script>\n  <script src="/js/site-meters.js" defer></script>'
      : '<script src="/js/site-core.js" defer></script>\n  <script src="/js/site-icons.js" defer></script>\n  <script src="/js/site-enhance.js" defer></script>';
    html = html.replace(m[0], replacement);
    fs.writeFileSync(f, html);
    touched++;
  }
  return touched;
}

/**
 * Cache-busting: append ?v=<content-hash> to /css/*.css and /js/*.js
 * references inside every .html of the site.
 *
 * Why: _headers gives /css/* and /js/* `max-age=31536000, immutable`.
 * Without versioned URLs, every CSS/JS update is stuck in browser caches
 * (and old service workers) for up to a year. Versioned URLs make each
 * deploy instantly effective for all visitors.
 */
function cacheBustSite(siteDir) {
  const assets = {};
  for (const rel of walk(siteDir).map(p => path.relative(siteDir, p).replace(/\\/g, '/'))) {
    if (/^(css|fonts)\/.+\.css$/.test(rel) || /^js\/.+\.js$/.test(rel)) {
      const hash = crypto.createHash('md5').update(fs.readFileSync(path.join(siteDir, rel))).digest('hex').slice(0, 8);
      assets['/' + rel] = hash;
    }
  }
  if (Object.keys(assets).length === 0) return 0;
  const htmlFiles = walk(siteDir).filter(p => p.endsWith('.html'));
  let touched = 0;
  for (const f of htmlFiles) {
    let html = fs.readFileSync(f, 'utf8');
    const before = html;
    for (const [rel, v] of Object.entries(assets)) {
      const esc = rel.replace(/[.\/]/g, m => '\\' + m);
      const re = new RegExp('((?:href|src|data-src)=["\']' + esc + ')(\\?[^"\']*?)?["\']', 'g');
      html = html.replace(re, (_m, p1) => p1 + '?v=' + v + '"');
    }
    if (html !== before) { fs.writeFileSync(f, html); touched++; }
  }
  return touched;
}

/**
 * UI-FIX 2026-11-10 — inject the shared design-system repair layer.
 *
 * One CSS + one JS, both copied from brand-kit by syncBrandKit(). Injecting
 * here (rather than editing 235 HTML files) means every page, including the
 * generator-produced /compare/ pages, gets the same fixes on every build.
 * Idempotent: re-running never duplicates the tags.
 *
 * Must run BEFORE cacheBustSite() so the new asset URLs get their ?v= hash.
 */
function injectUiFix(siteDir) {
  const htmlFiles = walk(siteDir).filter(p => p.endsWith('.html'));
  let touched = 0;
  for (const f of htmlFiles) {
    let html = fs.readFileSync(f, 'utf8');
    const before = html;
    if (!html.includes('/css/ui-fix.css')) {
      html = html.replace('</head>', '  <link rel="stylesheet" href="/css/ui-fix.css">\n</head>');
    }
    if (!html.includes('/js/site-uifix.js')) {
      html = html.replace('</body>', '  <script src="/js/site-uifix.js" defer></script>\n</body>');
    }
    if (html !== before) { fs.writeFileSync(f, html); touched++; }
  }
  return touched;
}

/**
 * Build-time contrast gate (P1-3). The three semantic ink tokens are the
 * single source for every WCAG AA fix in ui-fix.css; if one disappears in a
 * future edit, fail the build instead of silently regressing contrast.
 */
function assertContrastTokens() {
  const css = fs.readFileSync(path.join(BRAND_KIT, 'css', 'ui-fix.css'), 'utf8');
  const required = ['--tap-min:', '--text-on-brand:', '--success-ink:', '--text-dim:', '--danger-ink:'];
  const missing = required.filter(t => !css.includes(t));
  if (missing.length) {
    throw new Error(`UI-FIX contrast gate failed — missing tokens in ui-fix.css: ${missing.join(', ')}`);
  }
}

/**
 * Inject AdSense-ready ad slots into every HTML page.
 * Slots are empty containers (data-ad=...) with reserved heights via CSS
 * (brand-kit/css/site.css). They stay invisible until real AdSense <ins>
 * code is pasted inside. Idempotent: re-running won't duplicate slots.
 *
 * Positions:
 *   data-ad="header"     → leaderboard strip right after </header> (位①)
 *   data-ad="incontent"  → block before the first <h2> in <main> (位②, highest value)
 *   data-ad="mobile"     → fixed bottom bar, mobile-only via CSS (位④)
 */
const AD_SLOTS = {
  header: '<div class="ad-slot ad-header" data-ad="header"></div>',
  incontent: '<div class="ad-slot ad-incontent" data-ad="incontent"></div>',
  mobile: '<div class="ad-slot ad-sticky-mobile" data-ad="mobile"></div>',
};

function injectAdSlots(siteDir) {
  const htmlFiles = walk(siteDir).filter(p => p.endsWith('.html'));
  let touched = 0;
  for (const f of htmlFiles) {
    let html = fs.readFileSync(f, 'utf8');
    const before = html;
    if (!html.includes('data-ad="header"')) {
      html = html.replace(/(<\/header>)/, `$1\n${AD_SLOTS.header}`);
    }
    if (!html.includes('data-ad="incontent"') && /<h2[\s>]/.test(html)) {
      html = html.replace(/(<h2(?:\s[^>]*)?>)/, `${AD_SLOTS.incontent}\n$1`);
    }
    if (!html.includes('data-ad="mobile"')) {
      html = html.replace(/(<\/body>)/, `${AD_SLOTS.mobile}\n$1`);
    }
    if (html !== before) { fs.writeFileSync(f, html); touched++; }
  }
  return touched;
}

/**
 * C1 — inject the verifiability panel into finance tool pages.
 *
 * Rendered from tools/verification-data.mjs (single source of truth), so the
 * checked-in HTML and the CI build output are byte-identical. Idempotent: any
 * previously injected panel is removed first, then re-rendered. Standalone
 * templates (404 / compare) are deliberately excluded — they do not live in
 * site-finance/tools and have their own injection path.
 */

/**
 * P2-1 — build-time brand injection (matrix + footer chips).
 *
 * Renders two placeholder divs from packages/brand-kit/matrix.json (single
 * source of truth), so adding/removing a cross-brand entry updates every
 * site without editing 4 index.html files:
 *   1) <div class="matrix" data-matrix="site-xxx">   -> matrix chips
 *   2) <div class="footer-brand-chips" data-source>  -> footer chips
 * Idempotent: placeholders keep data-* attrs; injected content is wrapped
 * in a marker comment and re-injected (not duplicated) on rebuild.
 */
function injectBrandMatrix(siteDir) {
  const matrixFile = path.join(BRAND_KIT, 'matrix.json');
  if (!exists(matrixFile)) return 0;
  const matrix = JSON.parse(fs.readFileSync(matrixFile, 'utf8'));
  const items = matrix.items || [];

  // 2) footer chips: all items, external get target=_blank, current gets aria-current
  const chip = (it) => {
    const ext = it.external ? ' target="_blank" rel="noopener"' : '';
    const cur = it.current ? ' aria-current="page"' : '';
    return '<a href="' + it.href + '"' + ext + cur + ' class="footer-brand-chip"><strong>' + it.label + '</strong><span>' + it.desc + '</span></a>';
  };
  const footerHtml = '<!-- footer chips: from brand-kit/matrix.json -->\n' + items.map(chip).join('\n') + '\n';

  // 1) matrix: external entries only (the "other brands" you can jump to);
  // current entry is this site itself, skip it to avoid a self-link.
  const matrixHtml = '<!-- matrix: from brand-kit/matrix.json -->\n' +
    items.filter(it => it.external).map((it, idx) => {
      const cls = ['js','fin','hea','med'][idx] || 'x';
      return '<a class="m-go m-' + cls + '" href="' + it.href + '" target="_blank" rel="noopener" style="display:flex;align-items:center;gap:10px;padding:14px 18px;border:1px solid var(--line);border-radius:var(--radius-md);background:var(--bg);text-decoration:none;transition:transform .15s,box-shadow .15s" onmouseover="this.style.transform=\'translateY(-2px)\';this.style.boxShadow=\'var(--shadow-md)\'" onmouseout="this.style.transform=\'none\';this.style.boxShadow=\'none\'"><span class="m-ico" style="display:flex"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"><path d="M12 3v18M3 12h18"/></svg></span><span><b>' + it.label + '</b><span>' + it.desc + '</span></span></a>';
    }).join(' ') + '\n';

  const htmlFiles = walk(siteDir).filter(p => p.endsWith('.html'));
  let touched = 0;
  for (const f of htmlFiles) {
    let html = fs.readFileSync(f, 'utf8');
    const before = html;
    // footer-brand-chips placeholder
    html = html.replace(/(<div class="footer-brand-chips"[^>]*>)([\s\S]*?)(<\/div>)/g,
      (m, open, inner, close) => inner.includes('footer-brand-chip<') ? m : open + footerHtml + close);
    // matrix placeholder
    html = html.replace(/(<div class="matrix" data-matrix="[^"]*">)([\s\S]*?)(<\/div>)/g,
      (m, open, inner, close) => inner.includes('m-go m-') ? m : open + matrixHtml + close);
    if (html !== before) { fs.writeFileSync(f, html); touched++; }
  }
  return touched;
}

/**
 * P1-1：为工具实体注入 Person 作者 + Organization 发布方 + 逐页真实日期。
 * 日期取自 git 历史，因此 deploy.yml 必须 fetch-depth: 0，否则会塌缩成同一天。
 */
function injectAuthor(pkg) {
  const gen = path.join(__dirname, 'inject-author.mjs');
  if (!exists(gen)) return 0;
  try {
    const out = execFileSync(process.execPath, [gen, pkg], { stdio: 'pipe', encoding: 'utf8' });
    process.stdout.write(out);
    return 1;
  } catch (e) {
    console.error('   ❌ inject-author 失败:', e.message);
    process.exit(1);
  }
}

function injectVerification(siteDir) {
  const dir = path.join(siteDir, 'tools');
  if (!exists(dir)) return 0;
  let touched = 0;
  for (const f of walk(dir).filter(p => p.endsWith('.html'))) {
    let html = fs.readFileSync(f, 'utf8');
    html = html.replace(/\n?<!-- C1:VERIFY:START -->[\s\S]*?<!-- C1:VERIFY:END -->\n?/g, '\n');
    const slug = path.basename(f, '.html');
    const panel = buildVerificationPanel(slug);
    const marker = '</main>';
    if (!html.includes(marker)) continue;
    html = html.replace(marker, panel + '\n' + marker);
    fs.writeFileSync(f, html);
    touched++;
  }
  return touched;
}

/**
 * Regenerate llms.txt for every site.
 *
 * llms.txt is the entry point AI assistants read to decide what a site is
 * for, so it has to list the tools that actually exist. Generating it during
 * the build (rather than committing a static copy) means a newly added tool
 * page is discoverable by assistants on the next deploy without anyone
 * remembering to update a list.
 */
function genLlmstxt() {
  const gen = path.join(__dirname, 'gen-llms.mjs');
  if (!exists(gen)) return 0;
  try {
    // EBUSY here is a Windows-only artifact of spawnSync re-entering the same
    // node binary while this process still holds it. The files are still
    // written on Linux CI, so treat a spawn failure as non-fatal rather than
    // failing the deploy over a diagnostic counter.
    execFileSync(process.execPath, [gen], { stdio: 'pipe' });
    return SITES.length;
  } catch (e) {
    const benign = /EBUSY|ENOENT/.test(e.code || e.message || '');
    if (!benign) console.error('   ⚠️ llms.txt generation failed:', e.message);
    return 0;
  }
}

function injectP0Growth(sitePkg) {
  const script = path.join(__dirname, 'p0-growth.mjs');
  if (!exists(script)) return 0;
  try {
    const out = execFileSync(process.execPath, [script, sitePkg], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    process.stdout.write(out);
    return 1;
  } catch (e) {
    console.error('   ⚠️ P0 growth injection failed:', e.message);
    return 0;
  }
}

function injectP1Engagement(sitePkg) {
  const script = path.join(__dirname, 'p1-engagement.mjs');
  if (!exists(script)) return 0;
  try {
    const out = execFileSync(process.execPath, [script, sitePkg], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    process.stdout.write(out);
    return 1;
  } catch (e) {
    console.error('   ⚠️ P1 engagement injection failed:', e.message);
    return 0;
  }
}

function injectP1DeepContent(sitePkg) {
  const script = path.join(__dirname, 'p1-deep-content.mjs');
  if (!exists(script)) return 0;
  try {
    const out = execFileSync(process.execPath, [script, sitePkg], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    process.stdout.write(out);
    return 1;
  } catch (e) {
    console.error('   ⚠️ P1 deep-content injection failed:', e.message);
    return 0;
  }
}

function injectP1Share(sitePkg) {
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, 'p1-share.mjs'), sitePkg], { encoding: 'utf8' });
    const m = /P1SHARE: (\d+) tool pages/.exec(out);
    return m ? Number(m[1]) : 0;
  } catch (e) {
    console.error('   ⚠️ P1 share injection failed:', e.message);
    return 0;
  }
}

function injectP1Embeds(sitePkg) {
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, 'gen-embeds.mjs'), sitePkg], { encoding: 'utf8' });
    const m = /P1EMBED [^:]+: (\d+) embed pages/.exec(out);
    return m ? Number(m[1]) : 0;
  } catch (e) {
    console.error('   ⚠️ P1 embed generation failed:', e.message);
    return 0;
  }
}

// === P4 tool page upgrade: privacy strip + duo TOC + related cards ===
// 仅 tools/*.html。幂等（含 mqc-privacy 即跳过）。TOC 锚点：前 6 个无 style 的内容 h2 自动加 slug id。
function injectToolPageUpgrade(siteDir) {
  const toolsDir = path.join(siteDir, 'tools');
  if (!exists(toolsDir)) return 0;
  const PRIVACY = '<div class="mqc-privacy" role="note" aria-label="Privacy promise"><span class="mqc-privacy__item"><span class="dot"></span>Runs 100% in your browser</span><span class="mqc-privacy__item"><span class="dot"></span>No sign-up, no API key</span><span class="mqc-privacy__item"><span class="dot"></span>Your input is never uploaded</span></div>';
  let n = 0;
  for (const f of walk(toolsDir).filter(p => p.endsWith('.html'))) {
    let html = fs.readFileSync(f, 'utf8');
    if (html.includes('mqc-privacy')) continue;
    const seen = new Set();
    const tocItems = [];
    html = html.replace(/<h2([^>]*)>([\s\S]*?)<\/h2>/g, (m, attrs, text) => {
      if (attrs.includes('id=') || attrs.includes('style=') || tocItems.length >= 6) return m;
      const plain = text.replace(/<[^>]+>/g, '').trim();
      if (!plain) return m;
      const slug = plain.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-');
      if (!slug || seen.has(slug)) return m;
      seen.add(slug);
      tocItems.push({ slug, title: plain });
      return '<h2 id="' + slug + '"' + attrs + '>' + text + '</h2>';
    });
    if (!tocItems.length) continue;
    const toc = '<nav class="mqc-toc" aria-label="On this page"><p class="toc-label">On this page</p><ul>' +
      tocItems.map(t => '<li><a href="#' + t.slug + '">' + t.title + '</a></li>').join('') + '</ul></nav>';
    if (/<p class="lede">[\s\S]*?<\/p>/.test(html) && html.includes('</main>')) {
      html = html.replace(/(<p class="lede">[\s\S]*?<\/p>)/, '$1' + PRIVACY + '<div class="mqc-duo"><div class="mqc-duo__main">');
      html = html.replace('</main>', toc + '</div><!-- /mqc-duo --></main>');
    } else {
      html = html.replace(/(<p class="lede">[\s\S]*?<\/p>)/, '$1' + PRIVACY);
    }
    fs.writeFileSync(f, html);
    n++;
  }
  return n;
}

// === ⌘K global search (P2) ===
// 数据单一源：各站 tools/*.html 的 canonical + h1 + meta description。
// 必须在 cacheBustSite() 之前跑 —— 生成的 js/mqc-search-data.js 才能拿到 ?v= 哈希。
function genSearchData(siteDir) {
  const toolsDir = path.join(siteDir, 'tools');
  if (!exists(toolsDir)) return 0;
  const items = [];
  for (const f of walk(toolsDir).filter(p => p.endsWith('.html')).sort()) {
    const html = fs.readFileSync(f, 'utf8');
    const can = /rel="canonical" href="([^"]+)"/.exec(html);
    const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html);
    const desc = /name="description" content="([^"]*)"/.exec(html);
    if (!can || !h1) continue;
    const url = can[1].replace(/^https?:\/\/[^/]+/, '');
    const title = h1[1].replace(/<[^>]+>/g, '').trim();
    if (!title || !url) continue;
    const slug = url.split('/').pop() || '';
    const keywords = [...new Set([
      ...slug.split('-'),
      ...title.toLowerCase().split(/\s+/),
    ])].filter(w => w.length > 1);
    items.push({ title, description: desc ? desc[1].trim() : '', href: url, keywords });
  }
  if (!items.length) return 0;
  fs.mkdirSync(path.join(siteDir, 'js'), { recursive: true });
  const out = '/* AUTO-GENERATED by tools/build.mjs — do not edit. Source: tools/*.html canonical/h1/description. */\nwindow.__MQC_TOOLS__ = ' + JSON.stringify(items) + ';\n';
  fs.writeFileSync(path.join(siteDir, 'js', 'mqc-search-data.js'), out);
  return items.length;
}

// 注入搜索入口：header 内按钮 + </body> 前 dialog + modal JS。幂等（含 id 即跳过）。
function injectSearchModal(siteDir) {
  const btnHtml = '<button type="button" id="open-search" class="search-btn" aria-label="Search tools (Ctrl+K)" aria-haspopup="dialog"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg><span class="sb-hint">Search</span><kbd class="sb-kbd">Ctrl K</kbd></button>';
  const modalHtml = '<dialog id="search-modal" class="search-modal" aria-label="Search tools" data-src="/js/mqc-search-data.js"><div class="search-card"><div class="search-row"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg><input type="search" id="search-input" placeholder="Search calculators..." autocomplete="off" aria-label="Search tools" spellcheck="false"/><kbd class="search-kbd">esc</kbd></div><ul class="search-results" id="search-results" role="listbox"></ul><div class="search-empty" id="search-empty" hidden>No calculators match your search.</div><div class="search-foot"><span><kbd>\u2191</kbd><kbd>\u2193</kbd> navigate</span><span><kbd>\u21b5</kbd> open</span><span><kbd>esc</kbd> close</span></div></div></dialog><script src="/js/mqc-search-modal.js" defer></' + 'script>';
  let n = 0;
  for (const f of walk(siteDir).filter(p => p.endsWith('.html'))) {
    let html = fs.readFileSync(f, 'utf8');
    if (html.includes('id="search-modal"') || !html.includes('</header>')) continue;
    if (html.includes('</nav>')) html = html.replace('</nav>', '</nav>' + btnHtml);
    else html = html.replace('</header>', btnHtml + '</header>');
    html = html.replace('</body>', modalHtml + '</body>');
    fs.writeFileSync(f, html);
    n++;
  }
  return n;
}

// === Main ===
const targetArg = process.argv[2];const sites = targetArg
  ? SITES.filter(s => s.pkg === targetArg)
  : SITES;

if (targetArg && sites.length === 0) {
  console.error(`❌ 未知 site: ${targetArg}`);
  console.error(`   可选: ${SITES.map(s => s.pkg).join(', ')}`);
  process.exit(1);
}

console.log(`🔧 build ${sites.length} site(s)...\n`);
assertContrastTokens();
console.log('   ✅ UI-FIX contrast token gate passed\n');

for (const site of sites) {
  const siteDir = path.join(ROOT, 'packages', site.pkg);
  if (!exists(siteDir)) {
    console.error(`❌ ${site.pkg}: 目录不存在 ${siteDir}`);
    continue;
  }
  syncBrandKit(siteDir);
  const replaced = replaceLegacySiteJs(siteDir);
  const uifix = injectUiFix(siteDir);
  const ads = injectAdSlots(siteDir);
  const brands = injectBrandMatrix(siteDir);
  const p0 = injectP0Growth(site.pkg);
  const p1 = injectP1Engagement(site.pkg);
  const p1deep = injectP1DeepContent(site.pkg);
  const p1share = injectP1Share(site.pkg);
  const p1author = injectAuthor(site.pkg);
  const verified = site.pkg === 'site-finance' ? injectVerification(siteDir) : 0;
  // embeds are regenerated after all page injectors so iframe pages stay chrome-free
  const p1embeds = injectP1Embeds(site.pkg);
  const searchN = genSearchData(siteDir);
  const modalN = injectSearchModal(siteDir);
  const toolUpN = injectToolPageUpgrade(siteDir);
  const llms = genLlmstxt();
  // cache-bust 必须最后跑：p0-growth.mjs 会整页重写 all-tools.html / editorial-policy.html，
  // 若在其之前版本化，这两页的 /css/* /js/* 引用会退回无 ?v= 形态，而 _headers 里
  // /css/* 是 max-age=31536000 immutable —— 样式更新一年内不会生效（2026-12-08 线上实测）。
  const busted = cacheBustSite(siteDir);
  const r = reportSite(site);
  console.log(`   ✅ ${site.pkg.padEnd(15)} ${r.files} 文件, ${(r.bytes/1024).toFixed(1)} KB  ${replaced ? `(replaced ${replaced} site.js refs)` : ''}  (ui-fix ${uifix} html)  (cache-busted ${busted} html)  (ad-slots ${ads}) (brand-matrix ${brands})  (p0-growth ${p0})  (p1-engage ${p1})  (p1-deep ${p1deep})  (p1-share ${p1share})  (p1-embeds ${p1embeds})  (p1-author ${p1author})  (verify-panels ${verified})  (llms.txt ×${llms}) (search-data ${searchN}) (⌘K ${modalN}) (tool-up ${toolUpN})  → deploy: wrangler pages deploy packages/${site.pkg} --project-name=${site.cfProject}`);
}

// After build: regenerate sitemap.xml with real lastmod from git history
console.log(`\n🗺  regenerating sitemaps...`);
try {
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'gen-sitemap.mjs')], { stdio: 'inherit' });
} catch (e) {
  console.error('   ⚠️ sitemap generation failed (non-fatal):', e.message);
}

// After sitemap: regenerate _redirects from JSON data (site-main only)
// finance/health don't use SEO shortlinks (their URLs are /tools/<name>-calculator)
console.log(`\n🔀 regenerating _redirects from data...`);
try {
  execFileSync('node', [path.join(ROOT, 'tools', 'gen-redirects.mjs')], { stdio: 'inherit' });
} catch (e) {
  console.error('   ⚠️ redirects generation failed (non-fatal):', e.message);
}

console.log(`\n🎉 done.`);

