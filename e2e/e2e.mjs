// End-to-end: real Chrome instances (host + friends) with the built extension, paired over WebRTC.
//   npm run build && npm run e2e                      sync room, host + 2 friends, on cinejoy
//   MODE=stream npm run e2e                           tab-stream room, host + 1 friend
//   MOVIE=<url> SEEKS=120,400 npm run e2e            any site; seek targets must be inside the video
//   MOVIE=<url> NOSEEK=1 npm run e2e                  skip far seeks (YouTube throttles automated browsers)
//   MOVIE=<url> LIVE=1 npm run e2e                    live streams (Twitch/Kick): same channel + chat, no playback sync
//   FRIENDS=1 ...                                     fewer browsers (some sites throttle many automated ones)
//   HEADED=1 ...                                      watch it happen
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIST = resolve(import.meta.dirname, '../dist');
// Chrome derives an unpacked extension's id from its path; needed for the test-only tabCapture allowlist flag.
const EXT_ID = [...createHash('sha256').update(DIST).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const MOVIE = process.env.MOVIE ?? 'https://cinejoy.pk/watch/movie/389';
const MODE = process.env.MODE ?? 'sync';
const LIVE = !!process.env.LIVE; // live stream: friends follow the channel; playback is each player's own
const NOSEEK = LIVE || !!process.env.NOSEEK; // skip far seeks (YouTube throttles automated browsers past the first buffer)
const [SEEK1, SEEK2] = (process.env.SEEKS ?? '900,1500').split(',').map(Number); // seek targets (s) inside the video
const FRIENDS = ['Ali', 'Sara'].slice(0, Number(process.env.FRIENDS ?? (MODE === 'stream' ? 1 : 2)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const fails = [];
const check = (name, ok, info = {}) => { log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(info)); if (!ok) fails.push(name); };

async function launch(name) {
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), `wt-${name}-`)), {
    channel: 'chrome', headless: !process.env.HEADED, viewport: { width: 1280, height: 720 },
    args: ['--autoplay-policy=document-user-activation-required', '--enable-unsafe-extension-debugging', `--allowlisted-extension-id=${EXT_ID}`],
    ignoreDefaultArgs: ['--disable-extensions'],
  });
  const { id } = await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', { path: DIST });
  if (id !== EXT_ID) throw new Error(`extension id ${id} != expected ${EXT_ID}`);
  const ext = await ctx.newPage();
  await ext.goto(`chrome-extension://${id}/popup.html`);
  await ext.evaluate((n) => chrome.storage.local.set({ name: n }), name);
  return { ctx, ext, name, url: (p) => `chrome-extension://${id}/${p}` };
}
const vstate = (page) => page.evaluate(() => {
  const v = [...document.querySelectorAll('video')].filter((v) => v.clientWidth > 0).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  return v && { t: +v.currentTime.toFixed(1), paused: v.paused, muted: v.muted };
});
const onVideo = (page, js) => page.evaluate(`(() => { const v = [...document.querySelectorAll('video')].filter((v) => v.clientWidth > 0).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]; ${js} })()`);
// Friend actions must look like a real click/keypress (the extension ignores non-user events in friends' tabs).
const userAct = async (page, js) => {
  const cdp = await page.context().newCDPSession(page);
  const r = await cdp.send('Runtime.evaluate', { expression: `(() => { const v = [...document.querySelectorAll('video')].filter((v) => v.clientWidth > 0).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]; ${js} })()`, userGesture: true });
  await cdp.detach();
  return r;
};
// Press the site's own Play/Pause button like a person would (falls back to the element).
const pressJs = (want) => `const re = /^${want}\\s*(\\(|$)/i; let b; for (let r = v.parentElement, i = 0; r && i < 10 && !b; r = r.parentElement, i++) b = [...r.querySelectorAll('button,[role=button]')].find((x) => re.test(x.getAttribute('aria-label') ?? x.title ?? '')); b ? b.click() : v.${want}();`;
const waitVideo = (page) => page.waitForFunction(() => [...document.querySelectorAll('video')].some((v) => v.clientWidth > 0 && v.readyState >= 1), null, { timeout: 90000 });
const near = (a, b) => NOSEEK || Math.abs(a.t - b.t) < 3;
const SHOTS = process.env.SHOTS; // directory to save UI screenshots in
const shot = (page, name) => SHOTS && page.screenshot({ path: join(SHOTS, `${MODE}-${name}.png`) }).catch(() => {});
const chatFrame = async (page) => { // the bubble iframe reloads when moved in/out of fullscreen: wait for it
  for (let i = 0; i < 120; i++, await sleep(250)) { const f = page.frames().filter((fr) => !fr.isDetached() && fr.url().endsWith('/chat.html')).at(-1); if (f && (await f.$('[data-testid=bubble], [data-testid=bubble-panel]').catch(() => null))) return f; }
};
const chatTexts = (page) => page.$$eval('.msg .text', (els) => els.map((e) => e.textContent));

const host = await launch('Host');
const friends = [];
try {
  const H = await host.ctx.newPage();
  await H.goto(MOVIE, { waitUntil: 'domcontentloaded' }); // some sites (Twitch) never fire load
  await waitVideo(H);
  log('host video ready', await vstate(H));
  if (MODE === 'stream' && !NOSEEK) await onVideo(H, `v.muted = true; v.currentTime = ${SEEK1}; return v.play()`);

  // Same steps as the popup's "Start room" (the popup is driven as a tab, so the video tab is passed explicitly)
  const roomOpened = host.ctx.waitForEvent('page');
  await host.ext.evaluate(async ({ mode, movie }) => {
    const [tab] = await chrome.tabs.query({ url: new URL(movie).origin + '/*' });
    const sid = mode === 'stream' ? await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }) : '';
    await chrome.tabs.create({ url: `room.html?role=host&mode=${mode}&tab=${tab.id}&sid=${sid}` });
  }, { mode: MODE, movie: MOVIE });
  const R = await roomOpened;
  R.on('pageerror', (e) => log('host room error:', e.message));
  await R.waitForSelector('[data-testid=members]');

  // Invite each friend with their own code pair
  for (const [i, name] of FRIENDS.entries()) {
    if (i > 0) await R.getByTestId('invite-more').click();
    await R.waitForFunction(() => document.querySelector('[data-testid=invite-code]')?.value.startsWith('WT1.'), null, { timeout: 15000 });
    const invite = await R.locator('[data-testid=invite-code]').first().inputValue(); // newest invite is first
    const f = await launch(name);
    friends.push(f);
    f.V = await f.ctx.newPage();
    f.V.on('pageerror', (e) => log(`${name} room error:`, e.message));
    await f.V.goto(f.url('room.html?role=viewer'));
    await f.V.fill('[data-testid=join-input]', invite);
    await f.V.getByTestId('join-btn').click();
    await f.V.waitForFunction(() => document.querySelector('[data-testid=reply-code]')?.value.startsWith('WT1.'), null, { timeout: 15000 });
    const reply = await f.V.inputValue('[data-testid=reply-code]');
    if (i === 0) { await shot(f.V, 'viewer-reply'); await shot(R, 'host-invite'); }
    if (MODE === 'sync') f.tabOpened = f.ctx.waitForEvent('page', { timeout: 60000 }).catch(() => undefined);
    await R.locator('[data-testid=invite]').first().getByTestId('reply-input').fill(reply);
    await R.locator('[data-testid=invite]').first().getByTestId('connect').click();
    await R.waitForSelector(`[data-testid=invite-joined]:has-text("${name}")`, { timeout: 20000 });
    check(`${name} joined via own invite`, true);
  }
  await R.waitForFunction((n) => document.querySelector('[data-testid=member-count]')?.textContent === String(n), FRIENDS.length + 1, { timeout: 10000 });
  await shot(R, 'host-room');
  check('room shows everyone', true, { people: await R.$$eval('[data-testid=member]', (l) => l.map((x) => x.textContent)) });
  const last = friends.at(-1);
  await last.V.waitForFunction((names) => [...document.querySelectorAll('[data-testid=member]')].map((e) => e.textContent).join(',') === names, ['Host', ...FRIENDS].join(','), { timeout: 10000 }).then(() => check('friends see member list', true), () => check('friends see member list', false));

  // ---- chat: friend room -> everyone; host in-page bubble -> everyone ----
  const [ali] = friends;
  await ali.V.fill('[data-testid=chat-input]', 'hello from Ali');
  await ali.V.click('[data-testid=chat-send]');
  await R.waitForSelector('text=hello from Ali', { timeout: 5000 }).then(() => check('host room gets chat', true), () => check('host room gets chat', false));
  if (friends[1]) await friends[1].V.waitForSelector('text=hello from Ali', { timeout: 5000 }).then(() => check('chat relayed to other friend', true), () => check('chat relayed to other friend', false));
  let bubble = H.frames().find((fr) => fr.url().endsWith('/chat.html'));
  check('chat bubble injected in host video tab', !!bubble);
  if (bubble) {
    await H.bringToFront(); // the host is looking at the video tab when they chat
    const where = await H.evaluate(() => { const r = document.querySelector('iframe[src*="chat.html"]').getBoundingClientRect(); const e = document.elementFromPoint(r.right - 30, r.bottom - 30); return { x: r.right - 30, y: r.bottom - 30, top: e?.tagName }; });
    if (MODE === 'sync') {
      // A real click where the bubble is drawn must open it (proves it sits above the site's player and overlays).
      // Heavy SPAs (YouTube) hit-test nothing while still laying out: wait for that like a person would.
      await H.waitForFunction(({ x, y }) => document.elementFromPoint(x, y)?.tagName === 'IFRAME', where, { timeout: 15000 }).catch(() => {});
      await H.mouse.click(where.x, where.y);
      const opened = await bubble.waitForSelector('[data-testid=bubble-panel]', { timeout: 10000 }).then(() => true, () => false);
      check('bubble clickable above the site', opened, where);
      if (opened) await bubble.$eval('[data-testid=minimize]', (b) => b.click());
    } else check('bubble is above the site player', where.top === 'IFRAME', where);
    if (MODE === 'sync') { // (a captured tab renders at capture size, which skews mouse coordinates: sync only)
      const before = new Set(H.frames());
      await userAct(H, 'return v.parentElement.requestFullscreen()'); // like real players: fullscreen the player container
      await sleep(1000);
      const r = await H.evaluate(() => { const b = document.querySelector('iframe[src*="chat.html"]').getBoundingClientRect(); return { x: b.right - 30, y: b.bottom - 30, fs: document.fullscreenElement?.tagName }; });
      let fsBubble; // the fullscreen twin: a new frame
      for (let i = 0; i < 120 && !fsBubble; i++, await sleep(250)) fsBubble = H.frames().find((fr) => !before.has(fr) && !fr.isDetached() && fr.url().endsWith('/chat.html'));
      await fsBubble.waitForSelector('[data-testid=bubble]', { timeout: 30000 });
      await H.mouse.click(r.x, r.y); // a real click where the bubble is drawn
      const opened = await fsBubble.waitForSelector('[data-testid=bubble-panel]', { timeout: 3000 }).then(() => true, () => false);
      check('bubble clickable above a fullscreen player', !!r.fs && opened, r);
      if (opened) await fsBubble.$eval('[data-testid=minimize]', (b) => b.click()); // collapse again
      await H.evaluate(() => document.exitFullscreen());
      await sleep(1000);
      await bubble.waitForSelector('[data-testid=bubble]', { timeout: 30000 }); // the original bubble is back, state intact (heavy sites can be slow here)
    }
    // DOM click: a captured tab renders at capture size, which skews Playwright's coordinate clicks (test-only issue)
    await bubble.$eval('[data-testid=bubble]', (b) => b.click());
    await bubble.waitForSelector('text=hello from Ali', { timeout: 5000 }).then(() => check('bubble shows history', true), () => check('bubble shows history', false));
    await bubble.fill('[data-testid=chat-input]', 'popcorn ready 🍿');
    await bubble.press('[data-testid=chat-input]', 'Enter');
    await sleep(500);
    await shot(H, 'bubble-open');
    for (const f of friends) await f.V.waitForSelector('text=popcorn ready 🍿', { timeout: 5000 }).then(() => check(`${f.name} gets bubble chat`, true), () => check(`${f.name} gets bubble chat`, false));
  }

  if (MODE === 'stream') {
    const V = ali.V;
    await V.waitForSelector('video', { timeout: 20000 });
    await sleep(4000);
    const frame = () => V.evaluate(() => {
      const v = document.querySelector('video');
      const c = Object.assign(document.createElement('canvas'), { width: 64, height: 36 });
      const g = c.getContext('2d'); g.drawImage(v, 0, 0, 64, 36);
      const d = g.getImageData(0, 0, 64, 36).data; let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      return { w: v.videoWidth, t: +v.currentTime.toFixed(1), brightness: Math.round(sum / (d.length / 4) / 3), tracks: v.srcObject?.getTracks().map((t) => t.kind + ':' + t.readyState) };
    });
    const f1 = await frame(); await sleep(3000); const f2 = await frame();
    check('friend receives live video+audio', f1.w > 0 && f2.t > f1.t && f2.tracks.includes('video:live') && f2.tracks.includes('audio:live'), { f1, f2 });
    check('frames not black', f2.brightness > 5, { brightness: f2.brightness });
    await shot(V, 'viewer-stream');
    const before = await vstate(H);
    await V.getByTestId('remote-toggle').click();
    await sleep(1500);
    const after = await vstate(H);
    check('friend remote play/pause controls host', after.paused !== before.paused, { before, after });
    if (!NOSEEK) {
      await V.getByTestId('remote-fwd').click();
      await sleep(1500);
      const s2 = await vstate(H);
      check('friend remote +10s seeks host', s2.t - after.t > 8, { after, s2 });
    }
  } else {
    // Host plays -> each friend's own tab opens the same page and follows
    await onVideo(H, 'v.muted = true');
    await userAct(H, pressJs('play'));
    for (const f of friends) {
      f.T = await f.tabOpened;
      check(`${f.name}: synced tab opened`, f.T?.url() === MOVIE || !!f.T, { url: f.T?.url() });
      await waitVideo(f.T);
      let hasBubble = false;
      for (let i = 0; i < 20 && !hasBubble; i++, await sleep(250)) hasBubble = f.T.frames().some((fr) => fr.url().endsWith('/chat.html'));
      check(`${f.name}: chat bubble in synced tab`, hasBubble); // attaches on the first sync message (<= 2 s)
    }
    const all = async () => ({ host: await vstate(H), ...Object.fromEntries(await Promise.all(friends.map(async (f) => [f.name, await vstate(f.T)]))) });
    const agree = (st, playing) => Object.values(st).every((v) => v && v.paused === !playing && near(v, st.host));

    if (LIVE) {
      // Live: everyone is on the host's channel and the stream runs in each friend's own player
      await sleep(8000);
      const st = await all();
      check('live: friends on the same channel, stream playing', friends.every((f) => f.T.url() === MOVIE) && friends.every((f) => st[f.name] && !st[f.name].paused), st);
      await userAct(ali.T, pressJs('pause'));
      await sleep(4000);
      const st2 = await all();
      check('live: a friend pausing their own player does not pause others', !st2.host.paused, st2);
    } else {
    if (!NOSEEK) await onVideo(H, `v.currentTime = ${SEEK1}`);
    await sleep(9000);
    let st = await all();
    check('host play(+seek) -> all friends', agree(st, true), st);
    await shot(ali.V, 'viewer-synced');

    // A friend pauses in their own tab -> host and the other friend follow
    await userAct(ali.T, pressJs('pause'));
    await sleep(5000);
    st = await all();
    check('friend pause -> host + others', agree(st, false), st);

    if (!NOSEEK) {
      await userAct(ali.T, `v.currentTime = ${SEEK2}`);
      await sleep(7000);
      st = await all();
      check('friend seek -> host + others', agree(st, false) && Math.abs(st.host.t - SEEK2) < 3, st);
    }
    await userAct(friends.at(-1).T, pressJs('play'));
    await sleep(7000);
    st = await all();
    check('other friend play -> everyone', agree(st, true), st);
    await sleep(6000);
    st = await all();
    check('stays in sync (no echo ping-pong)', agree(st, true), st);
    }
  }

  if (SHOTS) { // last: resizing a page in this window breaks mouse input for the bubble frame
    await host.ext.setViewportSize({ width: 360, height: 640 });
    await host.ext.reload();
    await host.ext.waitForSelector('.popup');
    await shot(host.ext, 'popup-room-live');
  }

  // Host ends the room -> friends notice at once, bubble removed from host tab
  const t0 = Date.now();
  await R.getByTestId('end-room').click().catch(() => {}); // the room tab closes itself
  for (const f of friends) await f.V.waitForSelector('[data-testid=ended]', { timeout: 10000 }).then(() => check(`${f.name} sees room end`, true, { ms: Date.now() - t0 }), () => check(`${f.name} sees room end`, false));
  let gone = false;
  for (let i = 0; i < 12 && !gone; i++, await sleep(250)) gone = !H.frames().some((fr) => fr.url().endsWith('/chat.html'));
  check('bubble removed from host tab', gone);
} catch (e) {
  fails.push(String(e).split('\n')[0]); log('ERROR', e);
} finally {
  await Promise.all([host, ...friends].map((b) => b.ctx.close().catch(() => {})));
}
log(fails.length ? `FAILED: ${fails.join(', ')}` : 'ALL PASSED');
process.exit(fails.length ? 1 : 0);
