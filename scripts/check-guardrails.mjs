import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT_DIR = process.cwd();
const SRC_DIR = path.join(ROOT_DIR, 'src');
const INDEX_HTML = path.join(ROOT_DIR, 'index.html');
const PUBLIC_HEADERS = path.join(ROOT_DIR, 'public', '_headers');
const CHANGELOG_MD = path.join(ROOT_DIR, 'CHANGELOG.md');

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

// UI craft guardrails (G16–G21)
const G16_CLICHE_ICON_REGEX = /\b(?:Sparkles|Wand2|Rocket|PartyPopper)\b/;
const G17_BORDER_STRIPE_REGEX = /\bborder-[lt]-[24]\b/;
const G17_BORDER_STRIPE_ALLOWLIST = new Set([
  'src/components/blocks/MarkdownRenderer.tsx',
]);
const G18_OFFSCALE_TEXT_REGEX = /\btext-\[(?!11px\])\d+(?:\.\d+)?px\]/;
const G18_HALF_ICON_REGEX = /\b[hw]-4\.5\b/;
const G18_ARB_SPACING_REGEX = /\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap)-\[\d+(?:\.\d+)?px\]/;
const G19_RAW_PALETTE_REGEX =
  /\b(?:bg|text|border|ring|accent|fill|stroke|from|via|to|outline|divide)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/;
const RAW_COLOR_ALLOWLIST = new Set([
  'src/components/WhipleashLogo.tsx',
  'src/components/setlists/SetlistPrintSheet.tsx',
]);
const STYLE_CONFIG_TS_FILES = new Set([
  'src/config/elementMeta.ts',
  'src/config/statusStyles.ts',
]);
const G20_JARGON_CASE_INSENSITIVE_REGEX =
  /\bIndexedDB\b|manifest\.json|mediaMeta\.json|\bpurged stubs\b|\borphan files\b|\bremoval tombstones\b|\bZero-Server\b|\bEnglish-only\b|\bWake Lock\b|\bNo Wake API\b|7-layer Esc|<= 30 KB|≤ 30 KB|\bdrive\.file\b|\bcanonically\b/i;
const G20_JARGON_ACRONYM_REGEX = /\b(?:BYOC|AGPL|PWA|OAuth)\b/;
const G20_V21_PLUMBING_REGEX =
  /\b(?:ID3|oEmbed|bookmarklet|SigV4|CORS|injectManifest|share_target|PROPFIND|Zip64)\b/i;
const G20_V21_WEBAPI_PLUMBING_REGEX =
  /\b(?:MediaRecorder|OfflineAudioContext|showDirectoryPicker|showSaveFilePicker)\b/i;
const G20_V22_PLUMBING_REGEX =
  /\b(?:ONNX|WASM|WebGPU|Viterbi|spectrogram|Basic Pitch|Beat This|alphaTex|Gp7Exporter|inference|logits|CQT|PCM|SharedArrayBuffer|COOP|COEP|A440|Guitab|Okarina|Harmonica|SCNet|HTDemucs|Demucs|BS-RoFormer|RoFormer|MuScriptor|unblend|STFT|iSTFT|Cloudflare R2|chords_lvc|Prisjam|Krumhansl|ISMIR|ADTOF|GAME|OpenVPI|SwiftF0|RMVPE|madmom|thebluescreen|D3PM|Transkun|Semi-CRF|pm2s|bulpara|MAESTRO|Kong|CRNN)\b/i;
const G20_V24_PLUMBING_REGEX =
  /\b(?:SCNet-XL|DrumSep|LarsNet|De-Reverb|Fretting-Transformer|OPFS|shader-f16|MatMulNBits|Graph Capture|IO Binding|Tier [0-3]|VRAM|KV-cache|iTunes|LRCLIB)\b/i;
const G20_TRANSCRIBE_UI_CENTS_REGEX = /\bcents\b/i;
const G20_R2_BYOC_ALLOWLIST = new Set([
  'src/components/sync/SelfHostedStoragePanel.tsx',
]);
const ALLOWED_COOP_HEADER_PATHS = new Set(['/audio-to-tab', '/audio-to-tab/']);
const ALLOWED_COEP_HEADER_PATHS = new Set([
  '/audio-to-tab',
  '/audio-to-tab/',
  '/transcribe-models/*',
  '/alphatab/alphaTab.worker.mjs',
]);
const G20_JARGON_ALLOWLIST = new Set([
  'src/pages/PrivacyPage.tsx',
  'src/pages/TermsPage.tsx',
  'src/sync/providers/dropbox.ts',
  'src/sync/providers/googleDrive.ts',
  'src/sync/providers/onedrive.ts',
  'src/sync/providers/webdav.ts',
  'src/sync/providers/s3.ts',
]);
const G21_COPY_SLOP_REGEX = /(?:—|Copied!|\bwhiplash\b)/i;
const G21_COPY_SLOP_ALLOWLIST = new Set([
  'src/components/setlists/SetlistPrintSheet.tsx',
]);
const CHANGELOG_JARGON_CASE_INSENSITIVE_REGEX =
  /schemaVersion|\bDexie\b|\bMediaBlobRecord\b|\bMediaMeta\b|\bSyncKV\b|\bsessionStorage\b|\bUnknownSongBlock\b|@coderline\/alphatab|\balphaTab\b|Bravura\.woff2|sonivox\.sf2|\bAudioCoordinator\b|\bpurgedAt\b|\bWCAG\b|og-banner\.png|demo\.gif|\bBlockReaderState\b|\bWelcomeModal\b|youtube-nocookie\.com|@media print|pointer:\s*coarse|CHANGELOG\.md|studio-grade|distraction-free|seamless|effortless|out of the box|\bwhiplash\b|\b(?:ID3|oEmbed|bookmarklet|SigV4|CORS|MediaRecorder|OfflineAudioContext|showDirectoryPicker|showSaveFilePicker|injectManifest|share_target|PROPFIND|Zip64)\b/i;
const CHANGELOG_JARGON_CASE_SENSITIVE_REGEX = /\b(?:WAL|PKCE|rAF)\b/;

/**
 * Strips legitimate TypeScript Web API code references (e.g. `new MediaRecorder(...)`,
 * `useRef<MediaRecorder | null>`, `window.showDirectoryPicker`) while preserving JSX text
 * and quoted string literals so user-visible plumbing leaks are strictly caught.
 */
function stripTsWebApiCodeRefs(line) {
  return line
    .replace(/\b(?:new|typeof|instanceof)\s+(?:MediaRecorder|OfflineAudioContext|showDirectoryPicker|showSaveFilePicker)\b/g, ' ')
    .replace(/<[^"'<>]*\b(?:MediaRecorder|OfflineAudioContext|showDirectoryPicker|showSaveFilePicker)\b[^"'<>]*>/g, ' ')
    .replace(/:\s*(?:MediaRecorder|OfflineAudioContext)\b/g, ' ')
    .replace(/\b(?:MediaRecorder|OfflineAudioContext)\s*\.\s*(?:prototype|isTypeSupported)\b/g, ' ')
    .replace(/(?:window|globalThis|\w+)\s*\.\s*(?:OfflineAudioContext|webkitOfflineAudioContext|showDirectoryPicker|showSaveFilePicker)\b/g, ' ');
}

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

  // 1a. Check public/_headers strict per-route COOP/COEP scoping (/audio-to-tab ONLY)
  if (fs.existsSync(PUBLIC_HEADERS)) {
    const rawHeaders = fs.readFileSync(PUBLIC_HEADERS, 'utf8');
    const lines = rawHeaders.split(/\r?\n/);
    let currentPath = null;
    let audioToTabHasCoop = false;
    let audioToTabHasCoep = false;

    lines.forEach((rawLine, idx) => {
      const lineNo = idx + 1;
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      if (!/^\s/.test(rawLine)) {
        currentPath = trimmed;
        return;
      }
      if (!currentPath) return;

      if (/^Cross-Origin-Opener-Policy\s*:\s*same-origin$/i.test(trimmed)) {
        if (currentPath === '/audio-to-tab') audioToTabHasCoop = true;
        if (!ALLOWED_COOP_HEADER_PATHS.has(currentPath)) {
          violations.push(
            `public/_headers:${lineNo}: COOP: same-origin is strictly forbidden on "${currentPath}" (allowed only on /audio-to-tab).`,
          );
        }
      }
      if (/^Cross-Origin-Embedder-Policy\s*:/i.test(trimmed)) {
        if (currentPath === '/audio-to-tab' && /require-corp/i.test(trimmed)) {
          audioToTabHasCoep = true;
        }
        if (!ALLOWED_COEP_HEADER_PATHS.has(currentPath)) {
          violations.push(
            `public/_headers:${lineNo}: COEP header is strictly forbidden on "${currentPath}" (breaks YouTube embeds and core routes).`,
          );
        }
      }
    });

    if (!audioToTabHasCoop || !audioToTabHasCoep) {
      violations.push(
        'public/_headers: /audio-to-tab must define both Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp.',
      );
    }
  }

  // 1b. Check CHANGELOG.md release sections (rendered inside HomePage Update Log) for G20/G21
  if (fs.existsSync(CHANGELOG_MD)) {
    const changelog = fs.readFileSync(CHANGELOG_MD, 'utf8');
    const changelogLines = changelog.split(/\r?\n/);
    let inReleases = false;
    changelogLines.forEach((line, idx) => {
      const lineNo = idx + 1;
      if (/^##\s+/.test(line.trim())) {
        inReleases = true;
      }
      if (!inReleases) return;

      const g20Ci = line.match(G20_JARGON_CASE_INSENSITIVE_REGEX);
      if (g20Ci) {
        violations.push(
          `CHANGELOG.md:${lineNo}: [G20] Dev/storage/spec jargon "${g20Ci[0]}" is forbidden in musician-facing release notes.`,
        );
      }
      const g20Acronym = line.match(G20_JARGON_ACRONYM_REGEX);
      if (g20Acronym) {
        violations.push(
          `CHANGELOG.md:${lineNo}: [G20] Jargon/license term "${g20Acronym[0]}" is forbidden in musician-facing release notes.`,
        );
      }
      const clCi = line.match(CHANGELOG_JARGON_CASE_INSENSITIVE_REGEX);
      if (clCi) {
        violations.push(
          `CHANGELOG.md:${lineNo}: [G20] Internal jargon/buzzword/typo "${clCi[0]}" is forbidden in musician-facing release notes.`,
        );
      }
      const clCs = line.match(CHANGELOG_JARGON_CASE_SENSITIVE_REGEX);
      if (clCs) {
        violations.push(
          `CHANGELOG.md:${lineNo}: [G20] Internal acronym "${clCs[0]}" is forbidden in musician-facing release notes.`,
        );
      }
      const g20V22 = line.match(G20_V22_PLUMBING_REGEX);
      if (g20V22) {
        violations.push(
          `CHANGELOG.md:${lineNo}: [G20] V2.2 transcription plumbing term "${g20V22[0]}" is forbidden in musician-facing release notes.`,
        );
      }
      const g20V24 = line.match(G20_V24_PLUMBING_REGEX);
      if (g20V24) {
        violations.push(
          `CHANGELOG.md:${lineNo}: [G20] V2.4 internal plumbing/provider term "${g20V24[0]}" is forbidden in musician-facing release notes.`,
        );
      }
      const g21 = line.match(G21_COPY_SLOP_REGEX);
      if (g21) {
        violations.push(
          `CHANGELOG.md:${lineNo}: [G21] Forbidden copy token "${g21[0]}" in musician-facing release notes.`,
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
    const isTsx = relPath.endsWith('.tsx');

    let hasKeydownListener = false;
    let escapeLineNumber = -1;
    let inSettingsLegalFooter = false;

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

      if ((isTsx || STYLE_CONFIG_TS_FILES.has(relPath)) && !testFile) {
        // G18: Block off-scale pixel text sizes, h-4.5/w-4.5 half-icons, and arbitrary pixel spacing
        const g18TextMatch = line.match(G18_OFFSCALE_TEXT_REGEX);
        if (g18TextMatch) {
          violations.push(
            `${relPath}:${lineNo}: [G18] Off-scale font size "${g18TextMatch[0]}" is forbidden (use 5-step scale: text-[11px], text-xs, text-sm, text-base, text-xl).`,
          );
        }
        const g18HalfMatch = line.match(G18_HALF_ICON_REGEX);
        if (g18HalfMatch) {
          violations.push(
            `${relPath}:${lineNo}: [G18] Half-step icon size "${g18HalfMatch[0]}" is forbidden (use h-4/w-4 or locked icon scale).`,
          );
        }
        const g18SpacingMatch = line.match(G18_ARB_SPACING_REGEX);
        if (g18SpacingMatch) {
          violations.push(
            `${relPath}:${lineNo}: [G18] Arbitrary pixel spacing "${g18SpacingMatch[0]}" is forbidden (use 4px spacing scale).`,
          );
        }

        // G19: Block raw Tailwind palette classes in UI components outside allowlist
        if (!RAW_COLOR_ALLOWLIST.has(relPath)) {
          const g19Match = line.match(G19_RAW_PALETTE_REGEX);
          if (g19Match) {
            violations.push(
              `${relPath}:${lineNo}: [G19] Raw Tailwind palette class "${g19Match[0]}" is forbidden in UI chrome (use semantic --color-* tokens).`,
            );
          }
        }
      }

      if (isTsx && !testFile) {
        // Track single quiet Settings legal footer line for G20 AGPL-3.0 exemption
        if (relPath === 'src/pages/SettingsPage.tsx') {
          if (line.includes('data-testid="settings-legal-footer"')) {
            inSettingsLegalFooter = true;
          }
        }

        // G16: Block cliché icons in UI chrome
        const g16Match = line.match(G16_CLICHE_ICON_REGEX);
        if (g16Match) {
          violations.push(
            `${relPath}:${lineNo}: [G16] Cliché icon "${g16Match[0]}" is forbidden in UI chrome.`,
          );
        }

        // G17: Block colored border-l/t-[24] accent stripes on UI containers
        if (!G17_BORDER_STRIPE_ALLOWLIST.has(relPath)) {
          const g17Match = line.match(G17_BORDER_STRIPE_REGEX);
          if (g17Match) {
            violations.push(
              `${relPath}:${lineNo}: [G17] Decorative accent border stripe "${g17Match[0]}" is forbidden on UI containers.`,
            );
          }
        }

        // G20: Block dev/storage/spec/license/plumbing jargon in user-visible UI strings
        if (!G20_JARGON_ALLOWLIST.has(relPath) && !/^\s*import\b/.test(line)) {
          const visibleLine = line.replace(/\bdata-testid\s*=\s*["'][^"']*["']/g, '');
          const g20CiMatch = visibleLine.match(G20_JARGON_CASE_INSENSITIVE_REGEX);
          if (g20CiMatch) {
            violations.push(
              `${relPath}:${lineNo}: [G20] Dev/storage/spec jargon "${g20CiMatch[0]}" is forbidden in user-visible UI copy.`,
            );
          }
          const g20V21Match = visibleLine.match(G20_V21_PLUMBING_REGEX);
          if (g20V21Match) {
            violations.push(
              `${relPath}:${lineNo}: [G20] V2.1 plumbing term "${g20V21Match[0]}" is forbidden in user-visible UI copy.`,
            );
          }
          const g20WebApiMatch = stripTsWebApiCodeRefs(visibleLine).match(G20_V21_WEBAPI_PLUMBING_REGEX);
          if (g20WebApiMatch) {
            violations.push(
              `${relPath}:${lineNo}: [G20] V2.1 browser API term "${g20WebApiMatch[0]}" is forbidden in user-visible UI copy.`,
            );
          }
          const g20V22Match = visibleLine.match(G20_V22_PLUMBING_REGEX);
          if (
            g20V22Match &&
            !(G20_R2_BYOC_ALLOWLIST.has(relPath) && /^Cloudflare R2$/i.test(g20V22Match[0]))
          ) {
            violations.push(
              `${relPath}:${lineNo}: [G20] V2.2 transcription plumbing term "${g20V22Match[0]}" is forbidden in user-visible UI copy.`,
            );
          }
          const g20V24Match = visibleLine.match(G20_V24_PLUMBING_REGEX);
          if (g20V24Match) {
            violations.push(
              `${relPath}:${lineNo}: [G20] V2.4 internal plumbing/provider term "${g20V24Match[0]}" is forbidden in user-visible UI copy.`,
            );
          }
          if (
            relPath === 'src/pages/AudioToTabPage.tsx' ||
            relPath.startsWith('src/components/transcribe/')
          ) {
            const centsMatch = visibleLine.match(G20_TRANSCRIBE_UI_CENTS_REGEX);
            if (centsMatch) {
              violations.push(
                `${relPath}:${lineNo}: [G20] Transcription UI copy must avoid internal pitch jargon "${centsMatch[0]}".`,
              );
            }
          }
          const g20AcronymMatch = visibleLine.match(G20_JARGON_ACRONYM_REGEX);
          if (
            g20AcronymMatch &&
            !(inSettingsLegalFooter && g20AcronymMatch[0] === 'AGPL')
          ) {
            violations.push(
              `${relPath}:${lineNo}: [G20] Jargon/license term "${g20AcronymMatch[0]}" is forbidden outside legal footer & /privacy|/terms.`,
            );
          }
        }

        // G21: Block em-dashes (—) and "Copied!" in UI strings
        if (!G21_COPY_SLOP_ALLOWLIST.has(relPath)) {
          const g21Match = line.match(G21_COPY_SLOP_REGEX);
          if (g21Match) {
            violations.push(
              `${relPath}:${lineNo}: [G21] Forbidden UI copy token "${g21Match[0]}" (avoid em-dashes and "Copied!").`,
            );
          }
        }

        if (relPath === 'src/pages/SettingsPage.tsx' && inSettingsLegalFooter && line.includes('</footer>')) {
          inSettingsLegalFooter = false;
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
    `[check:guardrails] PASS: ${sourceFiles.length} source files + index.html + CHANGELOG.md verified.`,
  );
}

main();
