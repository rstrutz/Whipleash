import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT_DIR = process.cwd();
const SRC_DIST = path.join(ROOT_DIR, 'node_modules', '@coderline', 'alphatab', 'dist');
const TARGET_DIR = path.join(ROOT_DIR, 'public', 'alphatab');

const FILES_TO_COPY = [
  { from: 'alphaTab.core.min.mjs', to: 'alphaTab.core.min.mjs' },
  { from: 'alphaTab.worker.min.mjs', to: 'alphaTab.worker.mjs' },
  { from: 'alphaTab.worklet.min.mjs', to: 'alphaTab.worklet.mjs' },
  { from: path.join('font', 'Bravura.woff2'), to: path.join('font', 'Bravura.woff2') },
  { from: path.join('soundfont', 'sonivox.sf2'), to: path.join('soundfont', 'sonivox.sf2') },
  { from: path.join('soundfont', 'LICENSE'), to: path.join('soundfont', 'LICENSE') },
];

function main() {
  if (!fs.existsSync(SRC_DIST)) {
    console.error(`[sync:alphatab] Missing @coderline/alphatab dist directory at ${SRC_DIST}`);
    process.exit(1);
  }

  for (const { from, to } of FILES_TO_COPY) {
    const srcPath = path.join(SRC_DIST, from);
    const dstPath = path.join(TARGET_DIR, to);

    if (!fs.existsSync(srcPath)) {
      console.error(`[sync:alphatab] Required alphaTab asset missing: ${srcPath}`);
      process.exit(1);
    }

    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.copyFileSync(srcPath, dstPath);
  }

  console.log(`[sync:alphatab] Synced ${FILES_TO_COPY.length} assets to public/alphatab/.`);
}

main();
