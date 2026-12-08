#!/usr/bin/env node
/**
 * P1-1：为 mquickcalc 构建产物注入 Person 作者实体 + 逐页真实日期。
 *
 * 为什么在构建期做：
 *   1. 日期必须来自 git（真实修改时间），不能手写 —— 手写会立刻过期。
 *   2. 173 个 WebApplication 节点分布在 253 个 HTML 里，逐页手改不可维护。
 *   3. 与既有 injectVerification / injectP0Growth 同一模式，幂等可重跑。
 *
 * 幂等性：每次先剥离旧注入（标记注释），再重新写入。
 *
 * 重要约束（来自 P0-2 的教训）：
 *   本脚本改的是**构建产物**，仓库里看不到。因此必须配套一个「构建后」门禁
 *   tools/check-author.mjs，否则线上错了也无从发现。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SITES, organizationFor, personFor } from './author-data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const TARGET = process.argv[2];
const SITES_TO_BUILD = TARGET ? SITES.filter(s => s.pkg === TARGET) : SITES;

const START = '<!-- P1AUTHOR:START -->';
const END = '<!-- P1AUTHOR:END -->';

function walk(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc); else acc.push(p);
  }
  return acc;
}

/**
 * 逐页真实日期 —— 从 git 历史取。
 *
 * 浅克隆（fetch-depth=1）下 `git log -1 -- <file>` 会返回克隆那天的日期，
 * 导致全站 lastmod 塌缩成同一个值。deploy.yml 已改为 fetch-depth: 0；
 * 这里若取不到仍回退到今天，但会打印警告以便发现。
 */
function gitDate(filePath, mode) {
  const rel = path.relative(ROOT, filePath);
  try {
    const args = mode === 'first'
      ? ['log', '--diff-filter=A', '--follow', '--format=%cs', '--', rel]
      : ['log', '-1', '--format=%cs', '--', rel];
    const out = execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
    if (!out) return null;
    if (mode === 'first') {
      const lines = out.split('\n').filter(Boolean);
      return lines[lines.length - 1];
    }
    return out;
  } catch {
    return null;
  }
}

const today = new Date().toISOString().slice(0, 10);
let shallowWarned = false;

function datesFor(filePath) {
  let published = gitDate(filePath, 'first');
  let modified = gitDate(filePath, 'last');
  if (!published || !modified) {
    if (!shallowWarned) {
      console.warn('   ⚠️  git 历史不可用（浅克隆？），日期回退到今天 —— 请确认 deploy.yml 已设 fetch-depth: 0');
      shallowWarned = true;
    }
    published = published || today;
    modified = modified || today;
  }
  // 防御：first 不应晚于 last（--follow 跨改名时可能异常）
  if (published > modified) published = modified;
  return { published, modified };
}

/**
 * 给单个 JSON-LD 节点补 author / publisher / 日期。
 * 只处理 WebApplication 与 SoftwareApplication —— 这两类是「工具」实体，
 * FAQPage / BreadcrumbList 等不需要作者。
 */
function enrichNode(node, site, dates) {
  const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
  if (!types.includes('WebApplication') && !types.includes('SoftwareApplication')) return false;

  // 幂等：已有则覆盖（重跑时用最新值）
  node.author = personFor(site);
  node.publisher = organizationFor(site);
  node.datePublished = dates.published;
  node.dateModified = dates.modified;
  return true;
}

/** 处理一个 HTML 文件里所有的 JSON-LD 块 */
function enrichHtml(html, site, dates) {
  let enriched = 0;
  const out = html.replace(
    /(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/g,
    (full, open, body, close) => {
      let obj;
      try {
        obj = JSON.parse(body);
      } catch {
        return full; // 解析失败就不动，保持原样（门禁会另行报错）
      }
      const nodes = Array.isArray(obj) ? obj : [obj];
      let changed = false;
      for (const n of nodes) {
        if (n && typeof n === 'object' && enrichNode(n, site, dates)) changed = true;
      }
      if (!changed) return full;
      enriched++;
      const serialized = Array.isArray(obj) ? nodes : nodes[0];
      return open + JSON.stringify(serialized) + close;
    }
  );
  return { html: out, enriched };
}

/**
 * 注入可见的作者/日期条 —— 必须与 JSON-LD 一致。
 * Google 要求结构化数据描述**页面上可见**的内容；只写 JSON-LD 不写可见文本
 * 属于「隐藏内容」，可能被判为操纵。
 */
function visibleBar(site, dates) {
  return START + '\n' +
    '<p class="p1-author" style="margin:14px 0 0;font-size:12.5px;line-height:1.6;color:var(--text-dim)">' +
    'Written by <a href="/about" rel="author">' + 'Jim' + '</a> · ' +
    'Published <time datetime="' + dates.published + '">' + dates.published + '</time> · ' +
    'Last updated <time datetime="' + dates.modified + '">' + dates.modified + '</time>' +
    '</p>\n' + END;
}

let total = { files: 0, blocks: 0, bars: 0 };

for (const site of SITES_TO_BUILD) {
  const siteDir = path.join(ROOT, 'packages', site.pkg);
  if (!fs.existsSync(siteDir)) continue;

  for (const f of walk(siteDir).filter(p => p.endsWith('.html'))) {
    let html = fs.readFileSync(f, 'utf8');
    const before = html;

    // 幂等：先剥旧条
    html = html.replace(new RegExp(START + '[\\s\\S]*?' + END + '\\n?', 'g'), '');

    const dates = datesFor(f);
    const r = enrichHtml(html, site, dates);
    html = r.html;
    total.blocks += r.enriched;

    // 可见条只加在有工具实体的页面（避免给 404 / 纯导航页加作者）
    if (r.enriched > 0) {
      const bar = visibleBar(site, dates);
      if (html.includes('</main>')) {
        html = html.replace('</main>', bar + '\n</main>');
        total.bars++;
      } else if (html.includes('</body>')) {
        html = html.replace('</body>', bar + '\n</body>');
        total.bars++;
      }
    }

    if (html !== before) {
      fs.writeFileSync(f, html);
      total.files++;
    }
  }
}

console.log('   ✅ P1 author: ' + total.files + ' files, ' + total.blocks +
            ' JSON-LD blocks enriched, ' + total.bars + ' visible author bars');
