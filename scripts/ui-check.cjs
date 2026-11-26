// Drives the real editor in Chromium and asserts the core interactions work.
//   node scripts/ui-check.cjs [projectId]   (needs `npm run dev` running)
const {chromium} = require('playwright');
const BASE = process.env.UVE_WEB ?? 'http://127.0.0.1:5173';
const API = process.env.UVE_API ?? 'http://127.0.0.1:4317';

const results = [];
const check = (name, ok, detail = '') => { results.push({name, ok, detail}); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`); };

(async () => {
  let pid = process.argv[2];
  if (!pid) pid = (await (await fetch(`${API}/api/projects`)).json())[0]?.id;
  if (!pid) throw new Error('No project — run `npm run demo` first');
  const b = await chromium.launch();
  const p = await b.newPage({viewport: {width: 1600, height: 1000}});
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const state = () => p.evaluate(() => {
    const s = window.__uve?.getState();
    const c = s?.cut();
    return c ? {items: c.tracks.reduce((n, t) => n + t.items.length, 0), v1: c.tracks.find((t) => t.id === c.captions.sourceTrackId).items.map((i) => ({id: i.id, start: i.start, duration: i.duration, edited: !!i.provenance.humanEdited})), dirty: s.dirty, rev: s.project.revision, cutId: c.id, playhead: s.playhead, style: c.captions.style.preset, texts: c.tracks.flatMap((t) => t.items.filter((i) => i.type === 'text').map((i) => i.text))} : null;
  });

  await p.goto(`${BASE}/#/p/${pid}/edit`);
  await p.waitForSelector('.clip.video', {timeout: 20000});
  await p.waitForTimeout(2500);
  let s0 = await state();
  check('editor loads with a cut', !!s0 && s0.v1.length > 0, `${s0?.v1.length} main-track clips`);

  // select a clip
  const clip = p.locator('.tl-track .clip.video').nth(2);
  const box = await clip.boundingBox();
  await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await p.waitForTimeout(300);
  check('click selects a clip and shows properties', await p.locator('.clip.video.sel').count() === 1 && await p.getByText('Framing & reframe').isVisible());

  // split at playhead via keyboard
  const before = (await state()).v1.length;
  await p.keyboard.press('s');
  await p.waitForTimeout(300);
  const afterSplit = (await state()).v1.length;
  check('S splits at the playhead', afterSplit === before + 1, `${before} → ${afterSplit}`);

  // undo / redo
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(200);
  check('⌘/Ctrl+Z undoes the split', (await state()).v1.length === before);
  await p.keyboard.press('Control+Shift+z');
  await p.waitForTimeout(200);
  check('⇧⌘/Ctrl+Shift+Z redoes it', (await state()).v1.length === afterSplit);
  await p.keyboard.press('Control+z');

  // trim by dragging the right edge
  const target = p.locator('.tl-track .clip.video').nth(1);
  await target.click();
  const tb = await target.boundingBox();
  const sBefore = await state();
  const idx = 1;
  const d0 = sBefore.v1[idx].duration;
  await p.mouse.move(tb.x + tb.width - 2, tb.y + tb.height / 2);
  await p.mouse.down();
  await p.mouse.move(tb.x + tb.width - 25, tb.y + tb.height / 2, {steps: 6});
  await p.mouse.up();
  await p.waitForTimeout(300);
  const sAfter = await state();
  const d1 = sAfter.v1[idx].duration;
  check('dragging an edge trims the clip', d1 < d0 - 0.05, `${d0.toFixed(2)}s → ${d1.toFixed(2)}s`);
  check('trimmed AI clip is marked as human-edited', sAfter.v1[idx].edited === true);

  // ripple delete closes the gap
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(200);
  const preDel = await state();
  await p.locator('.tl-track .clip.video').nth(3).click();
  await p.keyboard.press('Shift+Backspace');
  await p.waitForTimeout(300);
  const postDel = await state();
  const gapless = postDel.v1.every((it, i, arr) => i === 0 || Math.abs(arr[i - 1].start + arr[i - 1].duration - it.start) < 0.02);
  check('⇧⌫ ripple-deletes without leaving a gap', postDel.v1.length === preDel.v1.length - 1 && gapless);
  await p.keyboard.press('Control+z');

  // keyframe from properties
  await p.locator('.tl-track .clip.video').nth(0).click();
  await p.getByRole('button', {name: /Key at playhead|Update key/}).click();
  await p.waitForTimeout(200);
  check('keyframe button adds/updates a framing keyframe', (await p.locator('.kf').count()) >= 1);

  // add a title
  const tBefore = (await state()).texts.length;
  await p.getByRole('button', {name: 'Callout'}).click();
  await p.waitForTimeout(300);
  check('toolbar adds a text callout at the playhead', (await state()).texts.length === tBefore + 1);

  // captions style switch
  await p.getByRole('button', {name: 'Captions'}).click();
  await p.locator('.stylecard', {hasText: 'Pill Highlight'}).click();
  await p.waitForTimeout(300);
  check('caption style can be changed', (await state()).style === 'karaoke-pill');
  const words = await p.locator('.word').count();
  check('word-level caption list is shown', words > 20, `${words} words`);

  // regenerate a section
  await p.keyboard.press('Escape');
  await p.getByRole('button', {name: 'Properties'}).click();
  await p.evaluate(() => window.__uve.getState().set({range: [2, 8]}));
  await p.getByRole('button', {name: /Regenerate section/}).click();
  await p.locator('.modal').getByRole('button', {name: /Regenerate/}).click();
  await p.locator('.toast', {hasText: /Regenerated|Nothing to regenerate/}).first().waitFor({timeout: 15000}).catch(() => null);
  const toasts = await p.locator('.toast').allTextContents();
  check('regenerate section runs and reports what changed', toasts.some((t) => /Regenerated|Nothing to regenerate/.test(t)), toasts.join(' | ').slice(0, 160));

  // persistence
  await p.waitForTimeout(2500);
  const saved = await state();
  await p.reload();
  await p.waitForSelector('.clip.video', {timeout: 20000});
  await p.waitForTimeout(1500);
  const reloaded = await state();
  check('edits persist across reload', reloaded.texts.length === saved.texts.length && reloaded.style === 'karaoke-pill', `rev ${saved.rev} → ${reloaded.rev}`);

  // preview plays
  await p.keyboard.press(' ');
  await p.waitForTimeout(1500);
  await p.keyboard.press(' ');
  check('Space plays the preview (playhead advances)', (await state()).playhead > 0.3, `playhead ${(await state()).playhead.toFixed(2)}s`);
  await p.screenshot({path: process.env.UVE_SHOT ?? '/tmp/uve-editor.png'});

  check('no uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await b.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} UI checks passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
