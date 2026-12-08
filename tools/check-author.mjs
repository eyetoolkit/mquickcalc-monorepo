#!/usr/bin/env node
/**
 * 门禁：校验构建产物中的作者实体与日期。
 *
 * 为什么必须校验「构建后产物」：
 *   P0-2 的教训 —— 构建期注入的产物只存在于部署目录，仓库里 grep 不到。
 *   线上错了也无从发现，所以门禁一律放在 build 之后。
 *
 * 校验项：
 *   1. 每个 WebApplication / SoftwareApplication 节点都有 author（Person）
 *   2. author 是 Person 且有 name 与可验证的 sameAs/url
 *   3. 有 publisher（Organization）
 *   4. datePublished / dateModified 存在、格式为 YYYY-MM-DD、且 published <= modified
 *   5. 有工具实体的页面必须同时有可见的作者条（结构化数据须描述可见内容）
 *   6. 日期不得全部塌缩为同一天（浅克隆的典型症状）
 *
 * 退出码：0 通过；1 违规
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const SITES = ['site-main', 'site-finance', 'site-health', 'site-insurance'];
const BLOCK_RE = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function walk(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc); else acc.push(p);
  }
  return acc;
}

const errors = [];
const modifiedDates = new Set();
const publishedDates = new Set();
let toolNodes = 0, scanned = 0;

for (const pkg of SITES) {
  const siteDir = path.join(ROOT, 'packages', pkg);
  if (!fs.existsSync(siteDir)) continue;

  for (const f of walk(siteDir).filter(p => p.endsWith('.html'))) {
    scanned++;
    const rel = path.relative(ROOT, f);
    const html = fs.readFileSync(f, 'utf8');
    BLOCK_RE.lastIndex = 0;
    let m, fileHasToolNode = false;

    while ((m = BLOCK_RE.exec(html)) !== null) {
      let obj;
      try {
        obj = JSON.parse(m[1]);
      } catch (e) {
        errors.push(`${rel}: JSON-LD 解析失败 — ${e.message.slice(0, 60)}`);
        continue;
      }
      const nodes = Array.isArray(obj) ? obj : [obj];

      for (const n of nodes) {
        if (!n || typeof n !== 'object') continue;
        const types = Array.isArray(n['@type']) ? n['@type'] : [n['@type']];
        if (!types.includes('WebApplication') && !types.includes('SoftwareApplication')) continue;

        fileHasToolNode = true;
        toolNodes++;
        const label = `${rel} [${types.join('/')}] ${n.name || n.url || ''}`;

        // 1 & 2 —— author
        if (!n.author) {
          errors.push(`${label}: 缺少 author`);
        } else {
          const a = Array.isArray(n.author) ? n.author[0] : n.author;
          if (a['@type'] !== 'Person') {
            errors.push(`${label}: author 的 @type 应为 Person，实为 ${a['@type']}`);
          }
          if (!a.name) errors.push(`${label}: author 缺少 name`);
          if (!a.url && !a.sameAs) {
            errors.push(`${label}: author 既无 url 也无 sameAs —— 无法验证，负面信号`);
          }
        }

        // 3 —— publisher
        if (!n.publisher) {
          errors.push(`${label}: 缺少 publisher`);
        } else {
          const p = Array.isArray(n.publisher) ? n.publisher[0] : n.publisher;
          if (p['@type'] !== 'Organization') {
            errors.push(`${label}: publisher 的 @type 应为 Organization，实为 ${p['@type']}`);
          }
          if (!p.name) errors.push(`${label}: publisher 缺少 name`);
        }

        // 4 —— 日期
        for (const key of ['datePublished', 'dateModified']) {
          if (!n[key]) {
            errors.push(`${label}: 缺少 ${key}`);
          } else if (!DATE_RE.test(n[key])) {
            errors.push(`${label}: ${key} 格式应为 YYYY-MM-DD，实为 "${n[key]}"`);
          }
        }
        if (n.datePublished && n.dateModified && DATE_RE.test(n.datePublished) &&
            DATE_RE.test(n.dateModified) && n.datePublished > n.dateModified) {
          errors.push(`${label}: datePublished(${n.datePublished}) 晚于 dateModified(${n.dateModified})`);
        }
        if (n.dateModified && DATE_RE.test(n.dateModified)) modifiedDates.add(n.dateModified);
        if (n.datePublished && DATE_RE.test(n.datePublished)) publishedDates.add(n.datePublished);
      }
    }

    // 5 —— 可见作者条
    if (fileHasToolNode && !html.includes('P1AUTHOR:START')) {
      errors.push(`${rel}: 有工具实体但缺少可见作者条（结构化数据须描述可见内容）`);
    }
  }
}

// 6 —— 浅克隆检测
// 真正的浅克隆症状是 datePublished 与 dateModified **同时**塌缩成同一天：
// 浅克隆下 `git log --diff-filter=A --follow` 也只能看到克隆那一个提交。
// 若只有 dateModified 塌缩而 datePublished 仍有多个值，那是**真实的批量改动**
// （例如一次全站内链规范化），属于正常现象，不应报错。
if (toolNodes > 5 && publishedDates.size === 1 && modifiedDates.size === 1) {
  errors.push(
    `全部 ${toolNodes} 个工具节点的 datePublished 与 dateModified 都塌缩为 ` +
    `${[...modifiedDates][0]} —— 疑似 git 浅克隆（fetch-depth 不足），` +
    `请确认 deploy.yml 已设 fetch-depth: 0`
  );
}

if (errors.length) {
  console.error(`❌ 作者实体/日期门禁失败：${errors.length} 处问题（扫描 ${scanned} 文件，${toolNodes} 个工具节点）`);
  const grouped = new Map();
  for (const e of errors) {
    // 归组键：取「文件路径之后」的部分，并去掉括号与「实为…」这类变量内容
    const afterPath = e.includes(': ') ? e.slice(e.indexOf(': ') + 2) : e;
    const key = afterPath.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '')
      .replace(/，实为.*$/, '').replace(/，请确认.*$/, '').trim();
    grouped.set(key, (grouped.get(key) || 0) + 1);
  }
  for (const [k, v] of [...grouped.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
    console.error(`   ${v}× ${k}`);
  }
  console.error('');
  console.error('示例：');
  errors.slice(0, 8).forEach(e => console.error('   ' + e));
  process.exit(1);
}

console.log(`✅ 作者实体/日期门禁通过：${scanned} 文件，${toolNodes} 个工具节点，` +
            `datePublished ${publishedDates.size} 种 / dateModified ${modifiedDates.size} 种`);
