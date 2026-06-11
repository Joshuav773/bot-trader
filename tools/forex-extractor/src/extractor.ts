/**
 * WSA Training Forex Course Extractor — Confluence Lessons
 *
 * Phase 1 — Auth:      Headed browser for manual first-time login; saves storageState
 * Phase 2 — Discovery: Load course sidebar; find .bb-lesson-title elements containing
 *                      "confluence", resolve their href from nearest <a> ancestor
 * Phase 3 — Scraping:  Per lesson: navigate, click Vimeo .vp-preview to trigger play,
 *                      wait for any transcript/notes panels to populate, extract text
 * Phase 4 — Gemini:    gemini-3.5-flash structures raw text into forex persona JSON
 */

import { chromium, BrowserContext, Page, Response } from 'playwright';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';

dotenv.config();

// ── Configuration ──────────────────────────────────────────────────────────────

const AUTH_STATE_PATH = path.resolve('./auth_state.json');
const OUTPUT_DIR = path.resolve('./output');
const MAX_CONCURRENT = parseInt(process.env.MAX_CONCURRENT_TABS ?? '3', 10);
const LOGIN_URL = process.env.LOGIN_URL ?? 'https://app.wsatraining.com/login';
const COURSE_URL =
  process.env.COURSE_URL ??
  'https://app.wsatraining.com/courses/alternative-course-layout/lessons/welcome-video/';


// ── Selectors ─────────────────────────────────────────────────────────────────

// Signals a successful login on the WSA homepage (before navigating to the course)
// WordPress adds .logged-in to <body> on every authenticated page
const LOGGED_IN_SELECTORS = [
  'body.logged-in',
  '[class*="dashboard"]',
  '.avatar',
  '.site-header',
].join(', ');

// Ordered list of text content selectors — first one with >100 chars wins
const CONTENT_SELECTORS = [
  '.transcript',
  '[class*="transcript"]',
  '.caption-line',
  '[class*="caption"]',
  '.captions',
  '.track',
  '[class*="notes"]',
  '[class*="lesson-notes"]',
  '[class*="lesson-content"]',
  '[class*="lesson-body"]',
  '[class*="content-body"]',
  'article',
  'main p',
  '[role="main"] p',
];

// ── Gemini system prompt ────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `
You are an elite financial data processor specializing in retail forex trading education.
Your sole job is to extract structured trading rules from raw course lesson text.

Return ONLY a single valid JSON object matching this exact schema — no markdown fences, no extra keys:

{
  "lesson_title": "string",
  "market_structure": ["rules about price structure, swing highs/lows, trend identification, BOS/CHoCH"],
  "entry_triggers": ["specific, actionable conditions that signal a long or short entry"],
  "stop_loss_rules": ["where to place stops — structure-based, ATR-based, etc."],
  "risk_management": ["position sizing rules, R:R minimums, max daily loss, correlation limits"],
  "temporal_filters": ["time-of-day rules, session filters (London/NY/Asian), news blackouts, days to avoid"],
  "key_concepts": ["important terms, patterns, or frameworks introduced — e.g. FVG, OB, liquidity sweep, confluence"],
  "raw_notes": "any insight that does not fit the above categories"
}

If a category has no applicable content, return an empty array [].
`.trim();

// ── Utilities ──────────────────────────────────────────────────────────────────

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80);
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// ── Phase 1: Authentication ────────────────────────────────────────────────────

async function ensureAuthenticated(): Promise<void> {
  if (fs.existsSync(AUTH_STATE_PATH)) {
    console.log('[AUTH] Saved session found — skipping manual login');
    return;
  }

  console.log('[AUTH] No session on disk. Launching visible browser for manual login...');
  console.log(`[AUTH] URL: ${LOGIN_URL}`);
  console.log('[AUTH] Log in — the script will take over once you reach the homepage.\n');

  const browser = await chromium.launch({ headless: false, slowMo: 50 });
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });

  // Step 1 — wait for post-login homepage (5-minute window for manual login)
  await page.waitForSelector(LOGGED_IN_SELECTORS, { timeout: 300_000 });
  console.log('[AUTH] Login detected — navigating to course page...');

  // Step 2 — navigate to the course page automatically
  await page.goto(COURSE_URL, { waitUntil: 'networkidle', timeout: 60_000 });

  // Step 3 — confirm the lesson sidebar loaded before saving
  await page.waitForSelector('.bb-lesson-title', { timeout: 30_000 });
  console.log('[AUTH] Course sidebar confirmed — saving session state...');

  await context.storageState({ path: AUTH_STATE_PATH });
  await browser.close();
  console.log('[AUTH] auth_state.json saved. Re-run the script to use the same session.\n');
}

// ── Phase 2: Confluence lesson discovery ─────────────────────────────────────

interface LessonRef {
  title: string;
  href: string;
}

async function discoverConfluenceLessons(context: BrowserContext): Promise<LessonRef[]> {
  console.log(`[DISCOVERY] Loading course page: ${COURSE_URL}`);
  const page = await context.newPage();

  await page.goto(COURSE_URL, { waitUntil: 'networkidle', timeout: 60_000 });

  // Wait for the lesson sidebar to hydrate
  try {
    await page.waitForSelector('.bb-lesson-title', { timeout: 30_000 });
  } catch {
    console.warn('[DISCOVERY] .bb-lesson-title not found within 30 s — page may not have loaded correctly');
  }

  // Grab all lesson titles — no name filter
  const refs: LessonRef[] = await page.$$eval('.bb-lesson-title', (nodes) => {
    return (nodes as HTMLElement[])
      .map((el) => {
        const title = el.textContent?.trim() ?? 'Untitled';
        // Walk up to find the wrapping <a> element
        let cursor: HTMLElement | null = el;
        while (cursor && cursor.tagName !== 'A') {
          cursor = cursor.parentElement;
        }
        const href = cursor ? (cursor as HTMLAnchorElement).href : '';
        return { title, href };
      })
      .filter((r) => r.href !== '');
  });

  await page.close();
  console.log(`[DISCOVERY] Found ${refs.length} lesson(s):`);
  refs.forEach((r) => console.log(`  • ${r.title}`));
  console.log('');

  return refs;
}

// ── VTT helpers ───────────────────────────────────────────────────────────────

/**
 * Attach a one-shot network response listener that resolves with the raw WebVTT
 * text when Vimeo fetches a caption track, or null after timeoutMs.
 * Must be called BEFORE page.goto() so it catches tracks loaded on first render.
 */
/** Detect English by scoring common EN vs ES function words against the text. */
function isEnglish(text: string): boolean {
  const s = text.slice(0, 3000).toLowerCase();
  const en = ['the ', ' and ', ' that ', 'this ', ' with ', ' are ', ' have ', ' from ', ' you ', ' when '];
  const es = [' que ', ' una ', ' los ', ' las ', ' del ', ' para ', ' con ', ' por ', ' esto ', ' voy '];
  return en.filter((w) => s.includes(w)).length >= es.filter((w) => s.includes(w)).length;
}

function listenForVTT(page: Page, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const candidates: { text: string }[] = [];

    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      page.off('response', handler);
      // Pick English track by content; fall back to first captured
      const en = candidates.find((c) => isEnglish(c.text));
      resolve(en?.text ?? candidates[0]?.text ?? null);
    }, timeoutMs);

    const handler = async (res: Response) => {
      if (done) return;
      const url = res.url();
      const isVTT =
        url.includes('.vtt') ||
        url.includes('texttrack') ||
        url.includes('/captions/') ||
        url.includes('/subtitles/') ||
        (res.headers()['content-type'] ?? '').includes('text/vtt');

      if (!isVTT) return;

      try {
        const text = await res.text();
        candidates.push({ text });
        // Resolve immediately if this one is English
        if (isEnglish(text)) {
          done = true;
          clearTimeout(timer);
          page.off('response', handler);
          resolve(text);
        }
      } catch { /* skip unreadable response */ }
    };

    page.on('response', handler);
  });
}

/** Strip WebVTT scaffolding and return clean prose text. */
function parseVTT(vtt: string): string {
  return vtt
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      return (
        t.length > 0 &&
        !t.startsWith('WEBVTT') &&
        !t.startsWith('NOTE') &&
        !t.startsWith('STYLE') &&
        // timestamp lines: 00:00:00.000 --> 00:00:00.000
        !/^\d{2}:\d{2}(:\d{2})?\.\d{3}\s*-->\s*\d{2}:\d{2}(:\d{2})?\.\d{3}/.test(t) &&
        // bare cue-sequence numbers
        !/^\d+$/.test(t)
      );
    })
    .map((line) =>
      line
        .replace(/<[^>]+>/g, '')   // strip Vimeo inline tags like <c.colorXXX>
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim()
    )
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── Video play: click Vimeo preview thumbnail to start playback ───────────────

// ── Phase 3 worker: navigate → play → enable CC → capture VTT ────────────────

interface LessonContent {
  title: string;
  content: string;
}

async function extractFromLesson(page: Page, ref: LessonRef): Promise<LessonContent> {
  // Listen for VTT network responses BEFORE navigation — Vimeo fetches the track file
  // as soon as CC is enabled, and we capture it at the HTTP layer regardless of origin.
  const vttPromise = listenForVTT(page, 40_000);

  // Phase Three lessons are already unlocked — navigate directly
  await page.goto(ref.href, { waitUntil: 'networkidle', timeout: 60_000 });

  // ── Detect and interact with video player ──────────────────────────────────
  const hasVimeo = await page.waitForSelector('iframe[src*="player.vimeo.com"]', { timeout: 15_000 })
    .then(() => true).catch(() => false);

  if (hasVimeo) {
    console.log('  [VIDEO] Vimeo iframe ready');
    const iframeEl = await page.$('iframe[src*="player.vimeo.com"]');
    const frame = await iframeEl!.contentFrame();
    if (!frame) throw new Error('Could not access Vimeo iframe frame');

    // Mute
    try {
      await frame.waitForSelector('[data-volume-button="true"], [data-mute-button="true"]', { timeout: 5_000 });
      await frame.click('[data-volume-button="true"], [data-mute-button="true"]');
      console.log('  [VIDEO] Muted');
    } catch { /* not critical */ }

    // Play
    await frame.waitForSelector('[data-play-button="true"]', { timeout: 10_000 });
    await frame.click('[data-play-button="true"]');
    console.log('  [VIDEO] Clicked play');
    await new Promise((r) => setTimeout(r, 2_000));

    // Open CC menu
    await frame.waitForSelector('#cc-control-bar-button', { timeout: 10_000 });
    await frame.click('#cc-control-bar-button');
    console.log('  [CC] Opened CC menu');
    await new Promise((r) => setTimeout(r, 1_000));

    // Try to select English from language submenu
    try {
      const enSel = ['button[data-lang="en"]', 'button[data-language="en"]', '[data-lang="en"]', 'li[data-lang="en"]'].join(', ');
      await frame.waitForSelector(enSel, { timeout: 3_000 });
      await frame.click(enSel);
      console.log('  [CC] Clicked English in language menu');
    } catch {
      try {
        await frame.locator('button, li').filter({ hasText: /^English$/ }).first().click({ timeout: 2_000 });
        console.log('  [CC] Clicked English by text');
      } catch {
        console.log('  [CC] No language menu found — using whatever track loaded');
      }
    }

    // postMessage fallback for English
    await page.evaluate(() => {
      const iframe = document.querySelector('iframe[src*="player.vimeo.com"]') as HTMLIFrameElement;
      iframe?.contentWindow?.postMessage(JSON.stringify({ method: 'enableTextTrack', value: 'en' }), '*');
    });

  } else {
    // Non-Vimeo fallback — YouTube, Wistia, or native <video>
    console.log('  [VIDEO] No Vimeo iframe — trying alternate players');
    const altIframe = await page.$('iframe[src*="youtube.com"], iframe[src*="youtu.be"], iframe[src*="wistia"]');
    if (altIframe) {
      const altFrame = await altIframe.contentFrame();
      if (altFrame) {
        try {
          await altFrame.click('button[aria-label*="Play" i], .ytp-play-button, .w-bpb-wrapper', { timeout: 5_000 });
          console.log('  [VIDEO] Clicked play on alternate player');
        } catch { /* best effort */ }
      }
    } else {
      // No iframe at all — native <video> or text-only lesson
      const hasVideo = await page.$('video');
      if (hasVideo) {
        try {
          await page.click('video', { timeout: 5_000 });
          console.log('  [VIDEO] Clicked native video element');
        } catch { /* best effort */ }
      } else {
        // Text/PDF lesson — skip video, go straight to DOM extraction
        console.log('  [TEXT] No video found — extracting page text directly');
        const domText = await extractDOMText(page);
        return { title: ref.title, content: domText };
      }
    }
  }

  // ── Wait for VTT ────────────────────────────────────────────────────────────
  const vttRaw = await vttPromise;

  if (!vttRaw) {
    // Last resort: extract whatever text is on the page
    console.warn('  [CC] No VTT — falling back to DOM text');
    const domText = await extractDOMText(page);
    return { title: ref.title, content: domText };
  }

  const content = parseVTT(vttRaw);
  console.log(`  [CC] Captured ${content.split(' ').length} words`);
  return { title: ref.title, content };
}

async function extractDOMText(page: Page): Promise<string> {
  // Try content-specific selectors first, then fall back to article/main
  const selectors = [
    '.learndash-wrapper .ld-lesson-content',
    '.entry-content',
    '.lesson-content',
    'article',
    '.bb-content-area',
    'main .content',
  ];
  for (const sel of selectors) {
    const text: string = await page.evaluate((s: string) => {
      const el = document.querySelector(s);
      return (el as HTMLElement)?.innerText?.trim() ?? '';
    }, sel);
    if (text.length > 100) {
      console.log(`  [TEXT] Extracted ${text.split(' ').length} words via ${sel}`);
      return text;
    }
  }
  return '';
}

// ── Parallel worker: one lesson → disk ────────────────────────────────────────

async function processLesson(context: BrowserContext, ref: LessonRef): Promise<void> {
  const page = await context.newPage();

  try {
    console.log(`  → "${ref.title}"`);
    const { title, content } = await extractFromLesson(page, ref);

    const slug = slugify(ref.title) || `lesson-${Date.now()}`;

    if (!content) {
      console.warn(`  ⚠ No transcript captured — manual review: ${ref.href}`);
      fs.writeFileSync(
        path.join(OUTPUT_DIR, `${slug}.md`),
        `# ${ref.title}\n\nSource: ${ref.href}\n\n> No transcript captured — video may not have CC enabled.\n`,
        'utf-8'
      );
      return;
    }

    // Save raw transcript as markdown — ready to drop into agents/forex-trader/context/
    const md = `# ${ref.title}\n\nSource: ${ref.href}\n\n${content}\n`;
    fs.writeFileSync(path.join(OUTPUT_DIR, `${slug}.md`), md, 'utf-8');
    console.log(`  ✓ Saved → output/${slug}.md (${content.split(' ').length} words)`);
  } catch (err) {
    console.error(`  ✗ Failed: "${ref.title}" —`, (err as Error).message);
  } finally {
    await page.close();
  }
}

// ── Main orchestrator ──────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('══════════════════════════════════════════════════════');
  console.log('  WSA Training — Confluence Lesson Extractor');
  console.log('══════════════════════════════════════════════════════\n');

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  // ── Phase 1: Auth ──
  await ensureAuthenticated();

  // ── Phase 2: Discovery + scraping — headed so Vimeo renders and you can observe ──
  const browser = await chromium.launch({
    headless: false,
    args: ['--disable-blink-features=AutomationControlled', '--mute-audio'],
  });
  const context = await browser.newContext({ storageState: AUTH_STATE_PATH });

  let lessons: LessonRef[];
  try {
    lessons = await discoverConfluenceLessons(context);
  } catch (err) {
    console.error('[DISCOVERY] Fatal:', (err as Error).message);
    await browser.close();
    process.exit(1);
  }

  if (lessons.length === 0) {
    console.warn('[DISCOVERY] No confluence lessons found.');
    console.warn('  → Verify COURSE_URL points to the lesson list page.');
    console.warn('  → Confirm .bb-lesson-title elements are present in the sidebar.');
    await browser.close();
    return;
  }

  // ── Phase 3 + 4: Parallel scrape + Gemini structuring ──
  const batches = chunk(lessons, MAX_CONCURRENT);
  console.log(`[PIPELINE] ${lessons.length} lesson(s) · ${batches.length} batch(es) · ${MAX_CONCURRENT} tabs/batch\n`);

  let completed = 0;
  for (const [i, batch] of batches.entries()) {
    console.log(`[BATCH ${i + 1}/${batches.length}]`);
    await Promise.all(batch.map((ref) => processLesson(context, ref)));
    completed += batch.length;
    console.log(`[PIPELINE] ${completed}/${lessons.length} complete\n`);
  }

  await browser.close();

  const saved = fs.readdirSync(OUTPUT_DIR).filter((f) => f.endsWith('.json'));
  console.log('══════════════════════════════════════════════════════');
  console.log(`  Done — ${saved.length} file(s) in ./output/`);
  console.log('  Next: feed output/*.json into agents/forex-trader/context/');
  console.log('══════════════════════════════════════════════════════');
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
