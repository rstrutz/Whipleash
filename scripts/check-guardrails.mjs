import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT_DIR = process.cwd();
const SRC_DIR = path.join(ROOT_DIR, 'src');
const INDEX_HTML = path.join(ROOT_DIR, 'index.html');

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);

const LEGACY_FIELD_ALLOWLIST = new Set([
  'src/sync/providers/googleDrive.ts',
  'src/sync/providers/dropbox.ts',
  'src/sync/providers/types.ts',
]);

const ESCAPE_LISTENER_ALLOWLIST = new Set([
  'src/config/shortcuts.ts',
  'src/hooks/useShortcuts.ts',
  'src/context/OverlayContext.tsx',
  'src/components/ui/Modal.tsx',
  'src/components/ui/DropdownMenu.tsx',
  'src/components/library/TagInput.tsx',
]);

function walkSourceFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(fullPath));
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Replaces JS/TS line & block comments with spaces while preserving line numbers
 * and string literals so guardrail comments never cause false positives.
 */
function stripCommentsPreserveLines(source) {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        out += '  ';
        i += 2;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    if (inSingle) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }

    if (inDouble) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (inTemplate) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '`') inTemplate = false;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      out += '  ';
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      out += '  ';
      i += 2;
      continue;
    }

    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '`') inTemplate = true;

    out += ch;
    i += 1;
  }

  return out;
}

function isTestFile(relPath) {
  return /\.test\.(ts|tsx|js|jsx|mjs)$/.test(relPath);
}

function main() {
  const violations = [];

  // 1. Check index.html for unconditional Google GSI script injection
  if (fs.existsSync(INDEX_HTML)) {
    const html = fs.readFileSync(INDEX_HTML, 'utf8');
    const htmlLines = html.split(/\r?\n/);
    htmlLines.forEach((line, idx) => {
      if (/accounts\.google\.com\/gsi\/client/i.test(line)) {
        violations.push(
          `index.html:${idx + 1}: Unconditional Google GSI script forbidden in index.html (must lazy-load).`,
        );
      }
    });
  }

  // 2. Scan src/ executable lines
  const sourceFiles = walkSourceFiles(SRC_DIR);
  for (const absPath of sourceFiles) {
    const relPath = path.relative(ROOT_DIR, absPath).replace(/\\/g, '/');
    const raw = fs.readFileSync(absPath, 'utf8');
    const stripped = stripCommentsPreserveLines(raw);
    const lines = stripped.split(/\r?\n/);
    const testFile = isTestFile(relPath);

    let hasKeydownListener = false;
    let escapeLineNumber = -1;

    lines.forEach((line, idx) => {
      const lineNo = idx + 1;

      if (/\bmediaBlobs\s*\.\s*toArray\s*\(/.test(line)) {
        violations.push(
          `${relPath}:${lineNo}: Forbidden executable mediaBlobs.toArray() call (use primaryKeys() + sequential get()).`,
        );
      }

      if (/\.\s*backendDB\s*\(/.test(line)) {
        violations.push(
          `${relPath}:${lineNo}: Forbidden executable .backendDB() raw IDB bypass (use Dexie transactions + WAL).`,
        );
      }

      if (!testFile && !LEGACY_FIELD_ALLOWLIST.has(relPath)) {
        if (/\bdriveFileId\b/.test(line)) {
          violations.push(
            `${relPath}:${lineNo}: Retired V1 field "driveFileId" is forbidden outside allowlisted provider/test files.`,
          );
        }
        if (/\bquickNote\b/.test(line)) {
          violations.push(
            `${relPath}:${lineNo}: Retired V1 field "quickNote" is forbidden outside allowlisted provider/test files.`,
          );
        }
      }

      if (!testFile && !ESCAPE_LISTENER_ALLOWLIST.has(relPath)) {
        if (/addEventListener\s*\(\s*['"]keydown['"]/.test(line) || /\bonKeyDown\b/.test(line)) {
          hasKeydownListener = true;
        }
        if (/\.key\s*===\s*['"]Escape['"]/.test(line) || /['"]Escape['"]\s*===\s*[\w.]+\.key/.test(line)) {
          escapeLineNumber = lineNo;
        }
      }
    });

    if (hasKeydownListener && escapeLineNumber !== -1) {
      violations.push(
        `${relPath}:${escapeLineNumber}: Unauthorized standalone Escape keydown listener (route through OverlayContext 7-layer stack).`,
      );
    }
  }

  if (violations.length > 0) {
    console.error('[check:guardrails] FAIL:');
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(
    `[check:guardrails] PASS: ${sourceFiles.length} source files + index.html verified cleanly.`,
  );
}

main();
