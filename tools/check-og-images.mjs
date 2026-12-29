#!/usr/bin/env node
/**
 * check-og-images.mjs — Gate: compare pages must ship distinct 1200x630 JPEG OG images.
 *
 * Zero external dependencies (pure Node). Validates post-build HTML in every
 * packages/site-xxx/compare/ directory (or site-main/compare/ specifically):
 *  - og:image / og:title / og:description / twitter:card / twitter:image present
 *  - each compare page uses a distinct og:image URL
 *  - referenced local image exists inside the site package and is a JPEG of 1200x630
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SITES = ['site-main', 'site-finance', 'site-health', 'site-insurance'];

function walk(d, out = []) {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let off = 2;
  while (off + 9 < buf.length) {
    if (buf[off] !== 0xff) { off++; continue; }
    const marker = buf[off + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { off += 2; continue; }
    const len = buf.readUInt16BE(off + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
    }
    off += 2 + len;
  }
  return null;
}

const problems = [];
const seenImages = new Map();
let checked = 0;

for (const site of SITES) {
  const siteDir = path.join(ROOT, 'packages', site);
  const pages = walk(path.join(siteDir, 'compare'));
  if (site === 'site-main' && pages.length < 4) {
    problems.push('site-main/compare has only ' + pages.length + ' HTML files (expected >= 4)');
  }
  for (const file of pages) {
    const rel = path.relative(ROOT, file);
    const html = fs.readFileSync(file, 'utf8');
    checked++;
    const ogImg = /<meta property="og:image" content="([^"]+)">/.exec(html);
    const ogTitle = /<meta property="og:title" content="([^"]+)">/.exec(html);
    const ogDesc = /<meta property="og:description" content="([^"]+)">/.exec(html);
    const twCard = /<meta name="twitter:card" content="summary_large_image">/.test(html);
    const twImg = /<meta name="twitter:image" content="([^"]+)">/.test(html);
    if (!ogImg || !ogTitle || !ogDesc || !twCard || !twImg) {
      problems.push(rel + ': missing og:title/og:description/og:image/twitter:card/twitter:image');
      continue;
    }
    const url = new URL(ogImg[1]);
    if (seenImages.has(url.href)) {
      problems.push(rel + ': og:image duplicates ' + seenImages.get(url.href));
    } else {
      seenImages.set(url.href, rel);
    }
    const localImg = path.join(siteDir, decodeURIComponent(url.pathname));
    if (!fs.existsSync(localImg)) {
      problems.push(rel + ': og:image file missing -> ' + url.pathname);
      continue;
    }
    const dim = jpegSize(fs.readFileSync(localImg));
    if (!dim || dim.width !== 1200 || dim.height !== 630) {
      problems.push(rel + ': og:image must be 1200x630 JPEG, got ' + JSON.stringify(dim) + ' (' + url.pathname + ')');
    }
  }
}

console.log('[check-og-images] checked ' + checked + ' compare pages');
if (problems.length) {
  console.error('FAIL (' + problems.length + '):');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log('PASS: all compare pages have distinct 1200x630 JPEG OG images and Twitter cards.');
