import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const GUARDRAILS_SCRIPT = path.resolve(process.cwd(), 'scripts/check-guardrails.mjs');

const V24_BANNED_TERMS = [
  'MuScriptor',
  'SCNet-XL',
  'DrumSep',
  'LarsNet',
  'De-Reverb',
  'Fretting-Transformer',
  'OPFS',
  'shader-f16',
  'MatMulNBits',
  'Graph Capture',
  'IO Binding',
  'Tier 0',
  'Tier 1',
  'Tier 2',
  'Tier 3',
  'VRAM',
  'KV-cache',
  'iTunes',
  'LRCLIB',
] as const;

function runGuardrailsInTempRepo(files: Record<string, string>) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whipleash-g20-'));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
    }
    const res = spawnSync(process.execPath, [GUARDRAILS_SCRIPT], {
      cwd: tmpDir,
      encoding: 'utf8',
    });
    return {
      status: res.status,
      output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('check-guardrails.mjs expanded V2.4 G20 gate', () => {
  it('rejects every V2.4 banned term when introduced in .tsx UI copy', () => {
    const tsxLines = [
      'export function Demo() {',
      '  return (',
      '    <div>',
      ...V24_BANNED_TERMS.map((term, idx) => `      <p key={${idx}}>Using ${term} engine</p>`),
      '    </div>',
      '  );',
      '}',
    ].join('\n');

    const res = runGuardrailsInTempRepo({
      'src/components/Demo.tsx': tsxLines,
    });

    expect(res.status).toBe(1);
    for (const term of V24_BANNED_TERMS) {
      expect(res.output).toContain(`"${term}"`);
    }
  });

  it('rejects every V2.4 banned term when introduced in CHANGELOG.md release notes', () => {
    const changelog = [
      '# Changelog',
      '',
      '## v2.4.0',
      ...V24_BANNED_TERMS.map((term) => `- Added ${term} support`),
    ].join('\n');

    const res = runGuardrailsInTempRepo({
      'CHANGELOG.md': changelog,
    });

    expect(res.status).toBe(1);
    for (const term of V24_BANNED_TERMS) {
      expect(res.output).toContain(`"${term}"`);
    }
  });
});
