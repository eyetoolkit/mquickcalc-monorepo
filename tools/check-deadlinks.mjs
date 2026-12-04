#!/usr/bin/env node
/**
 * mquickcalc 死链检查（上线前门禁）
 *
 * 为什么不用 tools/scan-broken-links.mjs：它把 `/css/x.css?v=hash`（查询串）
 * 和 `/#anchor`（锚点）都当成路径去找文件，现有仓库上就报 1302 个假阳性，
 * 无法区分真假。本脚本只做「能真正判定」的检查：
 *
 * 判定规则（链接 → 是否有效）：
 *   1. 外链 http(s)://、mailto:、tel:、javascript:、data:  → 跳过
 *   2. 纯锚点 #xxx、查询串空路径                            → 跳过（同页内）
 *   3. 去掉 ?query 和 #hash 后再解析路径
 *   4. 站内路径命中以下任一即为有效：
 *      a) 对应文件存在（/a/b.css、/a/b.html）
 *      b) 补 .html 后存在（/tools/x → tools/x.html）
 *      c) 补 /index.html 后存在（/compare → compare/index.html）
 *      d) 命中本站 _redirects 的规则源
 *      e) 是根 /（有 index.html）
 *
 * 用法：node tools/check-deadlinks.mjs
 * 退出码：0 = 无死链；1 = 存在死链；2 = 脚本自身异常
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SITES = ['site-main', 'site-finance', 'site-health', 'site-insurance'];

const SKIP_RE = /^(https?:\/\/|mailto:|tel:|javascript:|data:|#|\/\/|\?)/i;

function loadRedirects(siteDir) {
  const f = path.join(siteDir, '_redirects');
  const set = new Set();
  if (!fs.existsSync(f)) return set;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const src = t.split(/\s+/)[0];
    if (src && src.startsWith('/')) {
      // 只收录精确源（跳过通配 *）
      if (!src.includes('*') && !src.includes(':')) set.add(src);
    }
  }
  return set;
}

function walkHtml(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkHtml(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

function extractLinks(html) {
  // 先剥离 <script>/<style>，避免把 JS 字符串拼接（'<a href="/tools/' + slug）
  // 里的残缺片段当成真实链接——那是运行时动态生成的，静态检查无法判定
  const stripped = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  const links = [];
  const re = /\bhref\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(stripped))) links.push(m[1]);
  return links;
}

let totalLinks = 0;
let totalChecked = 0;
const dead = [];

for (const site of SITES) {
  const siteDir = path.join(ROOT, 'packages', site);
  if (!fs.existsSync(siteDir)) continue;
  const redirects = loadRedirects(siteDir);
  const htmlFiles = walkHtml(siteDir);

  for (const file of htmlFiles) {
    const html = fs.readFileSync(file, 'utf8');
    for (const raw of extractLinks(html)) {
      totalLinks++;
      const link = raw.trim();
      if (!link || SKIP_RE.test(link)) continue;
      if (!link.startsWith('/')) continue; // 相对路径不易判定，跳过

      // 去 query / hash
      const clean = link.split('#')[0].split('?')[0];
      if (!clean) continue;
      totalChecked++;

      const rel = clean.replace(/^\/+/, '');
      const base = path.join(siteDir, rel);
      const candidates = rel === ''
        ? [path.join(siteDir, 'index.html')]
        : [
            base,
            base + '.html',
            path.join(base, 'index.html'),
          ];

      const fileOk = candidates.some(c => fs.existsSync(c) && fs.statSync(c).isFile());
      const redirectOk = redirects.has('/' + rel) || redirects.has(clean);
      if (!fileOk && !redirectOk) {
        dead.push({ site, file: path.relative(siteDir, file), link });
      }
    }
  }
}

console.log(`mquickcalc 死链检查：${SITES.length} 站，链接 ${totalLinks} 个，站内可判定 ${totalChecked} 个`);

if (dead.length) {
  console.log(`\n✗ 发现 ${dead.length} 个死链：`);
  const bysite = {};
  for (const d of dead) (bysite[d.site] ||= []).push(d);
  for (const [s, items] of Object.entries(bysite)) {
    console.log(`\n  [${s}] ${items.length} 个：`);
    for (const it of items.slice(0, 20)) {
      console.log(`    ✗ ${it.file} → "${it.link}"`);
    }
    if (items.length > 20) console.log(`    ... 还有 ${items.length - 20} 个`);
  }
  process.exit(1);
}

console.log('\n✓ 无死链');
process.exit(0);
