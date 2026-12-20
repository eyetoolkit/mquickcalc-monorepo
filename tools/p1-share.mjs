#!/usr/bin/env node
/**
 * P1-8 — inject the shareable-result-links script into every tool page.
 * Idempotent: the P1SHARE marker block is stripped and re-added on each run.
 * Must run BEFORE cacheBustSite() so the ?v= hash is applied to /js/p1-share.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SITES = ['site-main', 'site-finance', 'site-health', 'site-insurance'];
const TARGET = process.argv[2];
const START = '<!-- P1SHARE:START -->';
const END = '<!-- P1SHARE:END -->';

let touched = 0;
for (const pkg of (TARGET ? [TARGET] : SITES)) {
  const dir = path.join(ROOT, 'packages', pkg, 'tools');
  if (!fs.existsSync(dir)) continue;
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.html')) continue;
    const fp = path.join(dir, file);
    const html = fs.readFileSync(fp, 'utf8');
    const eol = html.includes('\r\n') ? '\r\n' : '\n';
    let next = html.replace(new RegExp(`(?:\\r?\\n)*${START}[\\s\\S]*?${END}`, 'g'), '');
    const block = `${START}<script src="/js/p1-share.js" defer></script>${END}`;
    if (/<\/body>/i.test(next)) next = next.replace(/<\/body>/i, block + eol + '</body>');
    else { console.error(`  ✗ ${pkg}/${file}: no </body>`); process.exitCode = 1; continue; }
    if (next !== html) { fs.writeFileSync(fp, next); touched++; }
  }
}
console.log(`   P1SHARE: ${touched} tool pages updated`);
