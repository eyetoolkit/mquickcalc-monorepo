#!/usr/bin/env node
/**
 * check-asset-versioning.mjs — 门禁：所有 /css/*.css 与 /js/*.js 引用必须带 ?v=<hash>
 *
 * 为什么需要这道门禁：
 * _headers 给 /css/* 与 /js/* 配了长缓存（css 为 max-age=31536000 immutable）。
 * 唯一的失效手段是 URL 上的 ?v= 内容哈希。一旦某个页面丢了 ?v=，该页的样式/脚本
 * 就会在访客浏览器里被钉死一年 —— 2026-12-08 实测：p0-growth.mjs 在 cacheBustSite()
 * 之后整页重写 all-tools.html 与 editorial-policy.html，导致这两页丢失版本串，
 * 线上 /all-tools 与 /editorial-policy 返回无版本号引用，CSS 更新一年不生效。
 *
 * 本门禁在构建产物上运行（post-build），直接扫最终 HTML，不依赖任何注入器的自述。
 *
 * 退出码：0 = 全绿；1 = 存在未版本化引用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PKGS = path.join(ROOT, 'packages');
const SITES = ['site-main', 'site-finance', 'site-health', 'site-insurance'];

function walk(d, out = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const RE = /(?:href|src)="(\/(?:css|js)\/[^"]+)"/g;

const problems = [];
let scanned = 0;
let refs = 0;

for (const site of SITES) {
  const dir = path.join(PKGS, site);
  if (!fs.existsSync(dir)) {
    problems.push(site + ': 目录不存在 ' + dir);
    continue;
  }
  const htmls = walk(dir).filter((f) => f.endsWith('.html'));
  if (htmls.length === 0) {
    problems.push(site + ': 没有任何 .html，疑似构建未执行');
    continue;
  }
  for (const f of htmls) {
    scanned++;
    const h = fs.readFileSync(f, 'utf8');
    for (const m of h.matchAll(RE)) {
      refs++;
      if (!m[1].includes('?v=')) {
        problems.push(path.relative(ROOT, f) + ' -> ' + m[1]);
      }
    }
  }
}

console.log(`[check-asset-versioning] 扫描 ${scanned} 个 HTML，${refs} 处 /css/ /js/ 引用`);

if (problems.length) {
  console.error(`\n❌ 发现 ${problems.length} 处未版本化的资源引用（长缓存会钉死旧文件）：`);
  for (const p of problems.slice(0, 40)) console.error('   ' + p);
  if (problems.length > 40) console.error(`   ... 另有 ${problems.length - 40} 处`);
  console.error('\n修法：确认 tools/build.mjs 中 cacheBustSite() 在所有注入器（含 p0-growth）之后调用。');
  process.exit(1);
}

console.log('✅ 所有 /css/ /js/ 引用均带 ?v= 版本串');
