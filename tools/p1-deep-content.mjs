#!/usr/bin/env node
/**
 * P1 deep-content injection for mQuickCalc (2026-12-20).
 *
 * 把 tools/deep-content/<pkg>/<slug>.html 片段注入 packages/<pkg>/tools/<slug>.html，
 * 位置在 FAQ 标题之前（没有 FAQ 的页面回退到「Related …」标题之前）。
 *
 * 为什么单独一层而不是直接改 HTML：正文片段与页面壳分离，便于批量校对与复用；
 * 构建期幂等重放（marker 剥离 → 重新插入），不会重复叠加。
 *
 * 用法：node tools/p1-deep-content.mjs [sitePkg] [--check]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(__dirname, 'deep-content');
const CHECK = process.argv.includes('--check');
const TARGET = process.argv.slice(2).find((a) => !a.startsWith('--'));

const START = '<!-- P1DEEP:START -->';
const END = '<!-- P1DEEP:END -->';
const ANCHOR = /<h2[^>]*>\s*(?:Frequently asked questions|Common questions)\s*<\/h2>|<h2[^>]*>\s*Related (?:calculators|converters|tools)[^<]*<\/h2>/i;

function processSite(pkg) {
  const srcDir = path.join(SRC, pkg);
  if (!fs.existsSync(srcDir)) return { injected: 0, missing: [] };
  let injected = 0;
  const missing = [];
  for (const file of fs.readdirSync(srcDir).filter((f) => f.endsWith('.html')).sort()) {
    const slug = file.replace(/\.html$/, '');
    const pagePath = path.join(ROOT, 'packages', pkg, 'tools', `${slug}.html`);
    if (!fs.existsSync(pagePath)) { missing.push(slug); continue; }
    const fragment = fs.readFileSync(path.join(srcDir, file), 'utf8').trim();
    let html = fs.readFileSync(pagePath, 'utf8');
    const original = html;
    const eol = html.includes('\r\n') ? '\r\n' : '\n';
    // 幂等：先剥掉上一次注入的块（含我们插入的块前换行与块后换行），按页面行尾匹配
    html = html.replace(new RegExp(`(?:\\r?\\n)+${START}[\\s\\S]*?${END}\\r?\\n?`, 'g'), '');
    const m = ANCHOR.exec(html);
    if (!m) { missing.push(`${slug} (no anchor)`); continue; }
    const frag = eol === '\n' ? fragment : fragment.split('\n').join('\r\n');
    const block = `${eol}${START}${eol}<div class="p1-deep">${eol}${frag}${eol}</div>${eol}${END}${eol}`;
    const next = html.slice(0, m.index) + block + html.slice(m.index);
    if (CHECK) {
      if (next !== original) { console.error(`  ✗ ${pkg}/${slug} 需要重新注入`); process.exitCode = 1; }
    } else if (next !== original) {
      fs.writeFileSync(pagePath, next);
    }
    injected++;
  }
  return { injected, missing };
}

const pkgs = TARGET ? [TARGET] : fs.readdirSync(SRC).filter((d) => fs.statSync(path.join(SRC, d)).isDirectory()).sort();
let total = 0;
for (const pkg of pkgs) {
  const { injected, missing } = processSite(pkg);
  total += injected;
  console.log(`   P1DEEP ${pkg}: ${injected} pages${missing.length ? ` · 跳过: ${missing.join(', ')}` : ''}`);
}
if (!CHECK) console.log(`   P1DEEP total: ${total}`);
