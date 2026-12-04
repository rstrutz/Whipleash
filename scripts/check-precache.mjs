import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const DIST_DIR = path.resolve(process.cwd(), 'dist');
const SW_PATH = path.join(DIST_DIR, 'sw.js');

const FORBIDDEN_PATTERNS = [
  { label: 'alphatab/', regex: /(?:^|\/)alphatab\//i },
  { label: 'demo-assets/', regex: /(?:^|\/)demo-assets\//i },
  { label: 'og-banner.png', regex: /(?:^|\/)og-banner\.png$/i },
  { label: 'pdf.worker', regex: /pdf\.worker/i },
];

/**
 * Extracts every array slice passed as the first argument to precacheAndRoute([...]).
 */
function extractPrecacheArrays(source) {
  const arrays = [];
  const marker = 'precacheAndRoute(';
  let searchIdx = 0;

  while (searchIdx < source.length) {
    const callIdx = source.indexOf(marker, searchIdx);
    if (callIdx === -1) break;

    let i = callIdx + marker.length;
    while (i < source.length && /\s/.test(source[i])) i += 1;

    if (source[i] !== '[') {
      searchIdx = i;
      continue;
    }

    const start = i;
    let depth = 0;
    let inString = null;
    let escaped = false;

    for (; i < source.length; i += 1) {
      const ch = source[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === inString) {
          inString = null;
        }
        continue;
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        inString = ch;
      } else if (ch === '[') {
        depth += 1;
      } else if (ch === ']') {
        depth -= 1;
        if (depth === 0) {
          arrays.push(source.slice(start, i + 1));
          i += 1;
          break;
        }
      }
    }

    searchIdx = i;
  }

  return arrays;
}

/**
 * Parses precache URLs out of a precacheAndRoute([...]) array literal.
 */
function extractUrlsFromArrayLiteral(arrayLiteral) {
  const urls = [];

  // 1. Object entries: { url: "...", revision: ... } or { "url": "..." }
  const objectUrlRegex = /(?:^|[{,\s])["']?url["']?\s*:\s*["']([^"']+)["']/g;
  let match;
  while ((match = objectUrlRegex.exec(arrayLiteral)) !== null) {
    urls.push(match[1]);
  }

  // 2. Fallback for bare string entries inside array: ["index.html", ...]
  if (urls.length === 0) {
    const bareStringRegex = /["']([^"']+)["']/g;
    while ((match = bareStringRegex.exec(arrayLiteral)) !== null) {
      urls.push(match[1]);
    }
  }

  return urls;
}

/**
 * Collects local JS files imported by dist/sw.js (via importScripts or AMD define).
 */
function collectImportedScripts(swSource) {
  const referenced = new Set();

  const importScriptsRegex = /importScripts\(([^)]+)\)/g;
  let m;
  while ((m = importScriptsRegex.exec(swSource)) !== null) {
    const strRegex = /["']([^"']+)["']/g;
    let s;
    while ((s = strRegex.exec(m[1])) !== null) {
      referenced.add(s[1]);
    }
  }

  const defineDepsRegex = /define\(\s*\[([^\]]*)\]/g;
  while ((m = defineDepsRegex.exec(swSource)) !== null) {
    const strRegex = /["']([^"']+)["']/g;
    let s;
    while ((s = strRegex.exec(m[1])) !== null) {
      referenced.add(s[1]);
    }
  }

  const resolvedFiles = [];
  for (const raw of referenced) {
    if (/^https?:\/\//i.test(raw)) continue;
    const normalized = raw.endsWith('.js') || raw.endsWith('.mjs') ? raw : `${raw}.js`;
    const candidate = path.resolve(DIST_DIR, normalized.replace(/^\//, ''));
    if (candidate.startsWith(DIST_DIR) && fs.existsSync(candidate)) {
      resolvedFiles.push(candidate);
    }
  }

  return resolvedFiles;
}

function main() {
  if (!fs.existsSync(SW_PATH)) {
    console.error(`[check:precache] FAIL: Built service worker not found at ${SW_PATH}`);
    process.exit(1);
  }

  const swSource = fs.readFileSync(SW_PATH, 'utf8');
  const filesToInspect = [SW_PATH, ...collectImportedScripts(swSource)];

  const allUrls = [];
  for (const filePath of filesToInspect) {
    const content = filePath === SW_PATH ? swSource : fs.readFileSync(filePath, 'utf8');
    const arrays = extractPrecacheArrays(content);
    for (const arr of arrays) {
      allUrls.push(...extractUrlsFromArrayLiteral(arr));
    }
  }

  if (allUrls.length === 0) {
    console.error('[check:precache] FAIL: No precache entries found in dist/sw.js (or imported chunks).');
    process.exit(1);
  }

  const errors = [];
  const seen = new Map();

  for (const rawUrl of allUrls) {
    const normalized = rawUrl.replace(/^\.\//, '').replace(/^\/+/, '');
    const count = (seen.get(normalized) ?? 0) + 1;
    seen.set(normalized, count);

    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.regex.test(normalized)) {
        errors.push(`Forbidden precache URL matched "${rule.label}": ${rawUrl}`);
      }
    }
  }

  for (const [url, count] of seen.entries()) {
    if (count > 1) {
      errors.push(`Duplicate precache URL (${count}x): ${url}`);
    }
  }

  if (errors.length > 0) {
    console.error('[check:precache] FAIL:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`[check:precache] PASS: ${allUrls.length} unique precache URLs verified cleanly.`);
}

main();
