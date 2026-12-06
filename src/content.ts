// Runs in every page/frame. Idle unless this tab belongs to a Couchline room.
// Must only `import type`: content scripts are classic scripts, not modules.
import type { Role, SyncState } from './shared/types';

const NETFLIX = /(^|\.)netflix\.com$/.test(location.hostname);
let role: Role | undefined;
let heartbeat: number | undefined;
let last: { s: SyncState; at: number } | undefined; // last state applied from the room (echo detection)
let mine: { s: SyncState; until: number } | undefined; // viewer's own latest action, protected from in-flight room states
const EVENTS = ['play', 'pause', 'seeking', 'ratechange']; // 'seeking' fires at once with the target time; 'seeked' can wait for buffering

/** Main player = largest visible <video> (skips hover previews, hidden ad/preload elements). */
const video = () =>
  [...document.querySelectorAll('video')]
    .filter((v) => v.clientWidth > 0)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];

// Twitch reports 2^30 s for live streams; others use Infinity.
const isLive = (v: HTMLVideoElement) => !Number.isFinite(v.duration) || v.duration >= 2 ** 30 - 1;
// shortcut: YouTube ad detection only; add selectors for other ad-supported sites if their ads break sync.
const inAd = () => !!document.querySelector('.ad-showing, .ad-interrupting');

function seek(v: HTMLVideoElement, t: number) {
  // Setting currentTime on Netflix crashes its player (error M7375); netflix-main.ts uses Netflix's own API.
  if (NETFLIX) postMessage({ wt: 'netflix-seek', ms: Math.round(t * 1000) }, '*');
  else v.currentTime = t;
}

const snapshot = (v: HTMLVideoElement): SyncState => ({ playing: !v.paused, time: v.currentTime, rate: v.playbackRate, live: isLive(v) });

/** True if the player is just doing what the room told it (so the event is not a user action). */
function isEcho(v: HTMLVideoElement) {
  if (!last) return false;
  const { s, at } = last;
  if (v.paused === s.playing || v.playbackRate !== s.rate) return false;
  const expected = s.time + (s.playing ? ((performance.now() - at) / 1000) * s.rate : 0);
  return Math.abs(v.currentTime - expected) < 2 || Math.abs(v.currentTime - s.time) < 2;
}

function report(e?: Event) {
  const v = video();
  if (!v || inAd() || (e && e.target !== v)) return;
  // Viewers send only real user actions: a recent click/keypress, and not just obeying the room.
  // (Sites autoplay and seek on their own while loading; those must not steer everyone else.)
  if (role === 'viewer' && (isLive(v) || !e || !navigator.userActivation.isActive || isEcho(v))) return;
  const state = snapshot(v);
  if (role === 'viewer') mine = { s: state, until: performance.now() + 2000 };
  chrome.runtime.sendMessage({ type: 'wt-local', state }).catch(() => {});
}

function unmuteButton(v: HTMLVideoElement) {
  if (document.getElementById('wt-unmute')) return;
  const b = Object.assign(document.createElement('button'), { id: 'wt-unmute', textContent: '🔊 Couchline: click to turn on sound' });
  b.style.cssText = 'position:fixed;z-index:2147483647;top:16px;left:50%;transform:translateX(-50%);padding:10px 16px;border:0;border-radius:8px;background:#6c5ce7;color:#fff;font:14px system-ui;cursor:pointer';
  b.onclick = () => {
    v.muted = false;
    b.remove();
  };
  document.documentElement.append(b);
}

function play(v: HTMLVideoElement) {
  v.play().catch((e) => {
    if (e?.name !== 'NotAllowedError') return; // e.g. AbortError: the site's player interrupted; the next heartbeat retries
    // Autoplay with sound blocked (no click in this tab yet): play muted and offer an unmute button.
    v.muted = true;
    v.play().then(() => unmuteButton(v), () => {});
  });
}

function apply(s: SyncState) {
  const v = video();
  if (!v || inAd()) return; // player not loaded yet: the next heartbeat retries
  // Live streams have no shared timeline and their players reload on resume: sync the channel (URL), not playback.
  // Use stream mode for frame-exact live watching.
  if (s.live || isLive(v)) return;
  // A heartbeat sent before the host saw this viewer's own action would undo it: ignore conflicting states briefly.
  if (mine && performance.now() < mine.until && (s.playing !== mine.s.playing || (!s.live && Math.abs(s.time - mine.s.time) > 2))) return;
  last = { s, at: performance.now() };
  // shortcut: ignores network latency (P2P is usually <200 ms); tighten with timestamps if drift bothers you.
  // Skip while seeking/buffering when playing, or heartbeats would keep re-seeking on a slow connection.
  // (A paused background tab drops readyState as Chrome suspends it, so don't require it when paused.)
  const ready = !v.seeking && (v.readyState >= 2 || !s.playing);
  if (ready && Math.abs(v.currentTime - s.time) > 1.5) seek(v, s.time);
  if (v.playbackRate !== s.rate) v.playbackRate = s.rate;
  if (s.playing && v.paused) play(v);
  if (!s.playing && !v.paused) v.pause();
}

function cmd(op: string, sec?: number) {
  const v = video();
  if (!v) return;
  if (op === 'toggle') v.paused ? play(v) : v.pause();
  if (op === 'seek' && sec && !isLive(v)) seek(v, Math.max(0, v.currentTime + sec));
}

// ---- in-page chat bubble: an extension iframe (site CSS and hotkeys can't touch it) shown as a popover, so it
// sits in the browser's top layer: above any z-index and site dialogs.
let chatFrame: HTMLIFrameElement | undefined;
let fsFrame: HTMLIFrameElement | undefined; // temporary twin inside a fullscreen player

function makeFrame(parent: Element) {
  const f = document.createElement('iframe');
  f.src = chrome.runtime.getURL('chat.html');
  f.popover = 'manual';
  f.style.cssText =
    'position:fixed;inset:auto 16px 90px auto;margin:0;padding:0;width:64px;height:64px;border:0;overflow:hidden;background:transparent;color-scheme:normal;pointer-events:auto;visibility:visible;opacity:1';
  parent.append(f);
  f.showPopover();
  return f;
}

const show = (f: HTMLIFrameElement, on: boolean) => {
  if (f.matches(':popover-open')) f.hidePopover();
  if (on) f.showPopover(); // re-showing moves it to the top of the top layer
};

/**
 * Chrome only delivers clicks inside the fullscreen element, so a fullscreen player gets its own bubble (it loads
 * the chat history). The original never moves, so it keeps its state. A bare fullscreen <video> can't hold
 * children: there the original is re-stacked on top (visible, though Chrome won't let it be clicked).
 */
function onFullscreen() {
  if (!chatFrame) return;
  fsFrame?.remove();
  fsFrame = undefined;
  const fs = document.fullscreenElement;
  if (fs && fs.tagName !== 'VIDEO') fsFrame = makeFrame(fs);
  show(chatFrame, !fsFrame);
}

const onChatSize = (e: MessageEvent) => {
  const f = [chatFrame, fsFrame].find((f) => f && e.source === f.contentWindow);
  if (!f || e.data?.wt !== 'chat-size') return;
  f.style.width = e.data.open ? '330px' : '64px';
  f.style.height = e.data.open ? '440px' : '64px';
};

function mountChat() {
  chatFrame = makeFrame(document.documentElement);
  document.addEventListener('fullscreenchange', onFullscreen, true);
  addEventListener('message', onChatSize);
}

function attach(r: Role) {
  if (role) return;
  role = r;
  for (const ev of EVENTS) document.addEventListener(ev, report, true); // media events don't bubble; capture catches them
  if (r === 'host') heartbeat = window.setInterval(report, 2000); // corrects drift, catches late joiners
  if (window === top) mountChat();
}

function detach() {
  for (const ev of EVENTS) document.removeEventListener(ev, report, true);
  clearInterval(heartbeat);
  chatFrame?.remove();
  fsFrame?.remove();
  document.removeEventListener('fullscreenchange', onFullscreen, true);
  removeEventListener('message', onChatSize);
  role = last = mine = chatFrame = fsFrame = undefined;
}

function listen() {
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'wt-ping') reply(true);
  if (msg?.type === 'wt-attach') attach(msg.role);
  if (msg?.type === 'wt-detach') detach();
  if (msg?.type === 'wt-apply') {
    if (!role && msg.role) attach(msg.role); // covers a tab that loaded before the room knew its id
    apply(msg.state);
  }
  if (msg?.type === 'wt-cmd') cmd(msg.op, msg.sec);
  if (msg?.type === 'wt-probe') {
    const v = video();
    if (v) reply({ drm: !!v.mediaKeys, live: isLive(v) }); // frames without a player stay silent
  }
});

// On every (re)load, ask whether this tab belongs to a running room, so sync survives page navigations.
chrome.runtime.sendMessage({ type: 'wt-hello' }).then((r) => r?.role && attach(r.role), () => {});
}

// The room may inject this script into a tab that already has it (after an extension update): run once per frame.
const g = globalThis as { __couchline?: boolean };
if (!g.__couchline) {
  g.__couchline = true;
  listen();
}
