// BotArena entry program (Node 22, standard library only).
//
// The app itself is the static site under game/ — open game/index.html via
// any static file server and it runs offline with no network requests.
// This program hands the entry in: it copies game/ and screenshots/ beside
// this file into the output directory (/output in the grader, or
// MAKEFUN_OUTPUT_DIR locally) and writes dossier.json with the vendored
// make.fun library, unchanged.
//
// Local check:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// The gate's caps: at most 4 screenshots of 256 KiB, game/ within the file,
// byte and path limits, and the dossier source text capped at 160 KiB.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

// Fail loudly before copying anything if the entry is incomplete: the gate
// needs game/index.html at the root and 3-4 screenshots, cover first by name.
const indexHtml = join(here, 'game', 'index.html');
if (!existsSync(indexHtml)) {
  console.error('BotArena: game/index.html is missing');
  process.exit(1);
}
const screenshotNames = existsSync(join(here, 'screenshots'))
  ? readdirSync(join(here, 'screenshots')).filter((name) => !name.startsWith('.')).sort()
  : [];
if (screenshotNames.length < 3 || screenshotNames.length > 4) {
  console.error(`BotArena: expected 3-4 screenshots, found ${screenshotNames.length}`);
  process.exit(1);
}
// Each screenshot must be an image the gate accepts and within its byte cap,
// checked here so an oversized render fails before anything is copied.
for (const name of screenshotNames) {
  if (!/\.(jpe?g|png)$/i.test(name)) {
    console.error(`BotArena: screenshot ${name} is not a .jpg or .png image`);
    process.exit(1);
  }
  const bytes = statSync(join(here, 'screenshots', name)).size;
  if (bytes > caps.screenshots.max_bytes) {
    console.error(`BotArena: screenshot ${name} is ${bytes} bytes, over the 256 KiB cap`);
    process.exit(1);
  }
}

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });

// Verify the copy landed whole: the gate reads the output tree, not the
// source, so a partial copy must fail here rather than at grading time.
if (!existsSync(join(out, 'game', 'index.html'))) {
  console.error('BotArena: copied output is missing game/index.html');
  process.exit(1);
}
const copiedScreenshots = readdirSync(join(out, 'screenshots'))
  .filter((name) => !name.startsWith('.')).sort();
if (copiedScreenshots.join(',') !== screenshotNames.join(',')) {
  console.error(
    `BotArena: copied screenshots ${copiedScreenshots.join(', ')} `
    + `do not match source ${screenshotNames.join(', ')}`,
  );
  process.exit(1);
}

try {
  const dossierPath = join(out, 'dossier.json');
  writeFileSync(dossierPath, buildDossier(out, caps));
  // Read the size back so a truncated or empty dossier fails here, in the
  // entry program's own log, instead of surfacing as a silent gate refusal.
  const dossierBytes = statSync(dossierPath).size;
  if (dossierBytes === 0) {
    console.error('BotArena: dossier.json was written empty');
    process.exit(1);
  }
  console.log(
    `BotArena: wrote game/, screenshots/ (${screenshotNames.join(', ')}) `
    + `and dossier.json (${dossierBytes} bytes)`,
  );
} catch (error) {
  if (error instanceof DossierError) {
    console.error(`BotArena: dossier refused: ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
