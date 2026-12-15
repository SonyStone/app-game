// Takes the storyboard of every feature, or of the slugs given: plays each story once in headless Chrome at
// `/ui-reference/<slug>?storyboard` and saves a picture at every `play.frame(caption)`, with the captions and when
// each frame falls, to `features/<slug>/storyboard/` (`01-<hash>.png`…, `frames.json`). Agents read these to see motion they
// cannot play. The page pauses its animations while a picture is taken, so the timing holds.
//
//   pnpm --filter @app-game/ui-reference storyboards [slug…]
//
// Needs the site running: UI_REFERENCE_URL (default http://localhost:3120) is its origin. Launches the system
// Chrome; set PLAYWRIGHT_CHANNEL to another Playwright channel if it is missing.
/* global process, console, setTimeout */
import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const features = join(root, 'features');
const origin = process.env.UI_REFERENCE_URL ?? 'http://localhost:3120';

const requested = process.argv.slice(2);
const slugs = requested.length ? requested : await featureSlugs();
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome' });
let failures = 0;

try {
  for (const slug of slugs) {
    try {
      const count = await takeStoryboard(slug);
      console.log(`${slug}: ${count} frames`);
    } catch (error) {
      failures += 1;
      console.error(`${slug}: ${error instanceof Error ? error.message : error}`);
    }
  }
} finally {
  await browser.close();
}

process.exitCode = failures ? 1 : 0;

/** Plays the story of `slug` once and writes its frames; resolves with how many it took. */
async function takeStoryboard(slug) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
  const frames = [];
  const errors = [];
  let finish;
  const finished = new Promise((resolveFinish) => (finish = resolveFinish));
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  await page.exposeFunction('uiReferenceFrame', async (caption, timing) => {
    const picture = await page.locator('[data-storyboard-stage]').screenshot({ animations: 'allow' });
    // The name carries a hash of the picture, so a browser that cached an older take of the frame loads the new one.
    const hash = createHash('sha1').update(picture).digest('hex').slice(0, 8);
    const image = `${String(frames.length + 1).padStart(2, '0')}-${hash}.png`;
    frames.push({ caption, image, ...timing, picture });
  });
  await page.exposeFunction('uiReferenceDone', () => finish());

  try {
    await page.goto(`${origin}/ui-reference/${slug}?storyboard`, { waitUntil: 'load' });
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('the story did not finish in 60 s')), 60_000)
    );
    await Promise.race([finished, timeout]);
  } finally {
    await page.close();
  }

  if (errors.length) {
    throw new Error(`the page reported errors:\n  ${errors.join('\n  ')}`);
  }

  if (!frames.length) {
    throw new Error('the story has no frames');
  }

  // New pictures overwrite the old ones and only then are leftovers removed: a running dev server serves this folder,
  // and a picture deleted while it reads it crashes the server.
  const folder = join(features, slug, 'storyboard');
  await mkdir(folder, { recursive: true });
  for (const frame of frames) {
    await writeFile(join(folder, frame.image), frame.picture);
  }

  const json = { frames: frames.map(({ caption, image, atMs, after }) => ({ caption, image, atMs, after })) };
  await writeFile(join(folder, 'frames.json'), JSON.stringify(json, null, 2) + '\n');
  const kept = new Set(['frames.json', ...frames.map((frame) => frame.image)]);
  for (const name of await readdir(folder)) {
    if (!kept.has(name)) {
      await rm(join(folder, name), { force: true });
    }
  }

  return frames.length;
}

async function featureSlugs() {
  const entries = await readdir(features, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}
