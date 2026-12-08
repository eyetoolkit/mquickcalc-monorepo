#!/usr/bin/env node
/**
 * 门禁：构建产物中不得出现指向站内 .html 的链接。
 *
 * 为什么需要它：
 *   CF Pages 的 clean-URL 机制会把 /tools/x.html 以 308 重定向到 /tools/x。
 *   仓库里的 HTML 早已全部改为无后缀形态，但 tools/p0-growth.mjs 与
 *   tools/p1-engagement.mjs 在**构建期**注入的"相关工具"与 all-tools 目录
 *   曾用 path.basename(p) 拼出带 .html 的 href —— 这类产物只存在于部署目录，
 *   仓库内 grep 查不到，因此必须对**构建后的产物**做检查。
 *
 * 用法：node tools/check-clean-urls.mjs
 * 退出码：0 = 通过；1 = 发现违规（打印文件与链接）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const SITES = ['site-main', 'site-finance', 'site-health', 'site-insurance'];

function walk(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

// 站内绝对路径 + .html 结尾（忽略 query/fragment），排除协议相对与外链
const RE = /(?:href|src)="(\/[^"#?]*?)\.html(?:[?#][^"]*)?"/g;

const violations = [];
let scanned = 0;

for (const pkg of SITES) {
  const siteDir = path.join(ROOT, 'packages', pkg);
  if (!fs.existsSync(siteDir)) continue;
  for (const f of walk(siteDir).filter(p => p.endsWith('.html'))) {
    scanned++;
    const html = fs.readFileSync(f, 'utf8');
    RE.lastIndex = 0;
    let m;
    while ((m = RE.exec(html)) !== null) {
      violations.push({
        file: path.relative(ROOT, f),
        link: m[1] + '.html',
      });
    }
  }
}

if (violations.length) {
  const byLink = new Map();
  for (const v of violations) {
    if (!byLink.has(v.link)) byLink.set(v.link, []);
    byLink.get(v.link).push(v.file);
  }
  console.error(`❌ 发现 ${violations.length} 处站内 .html 链接（CF Pages 会 308 重定向），涉及 ${byLink.size} 个目标：`);
  for (const [link, files] of [...byLink.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 25)) {
    console.error(`   ${link}  ← ${files.length} 个文件，例如 ${files[0]}`);
  }
  if (byLink.size > 25) console.error(`   … 另有 ${byLink.size - 25} 个目标未列出`);
  console.error('');
  console.error('修复：把 href 改成无后缀形态（/tools/x 而非 /tools/x.html）。');
  console.error('注意：构建期注入脚本（tools/p0-growth.mjs、tools/p1-engagement.mjs）');
  console.error('      必须在 href 拼接处使用 path.basename(p, ".html")。');
  process.exit(1);
}

console.log(`✅ clean-URL 检查通过：扫描 ${scanned} 个 HTML 文件，0 处站内 .html 链接`);
