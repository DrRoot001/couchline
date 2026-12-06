<p align="center"><img src="public/logo.svg" width="96" alt="Couchline logo"></p>

<h1 align="center">Couchline</h1>

<p align="center"><b>Watch together with friends, browser to browser.</b><br>
Rooms, live chat, synced playback or tab streaming. No accounts, no servers, free.</p>

<p align="center">
  <a href="https://github.com/DrRoot001/couchline/releases/latest"><b>⬇ Download the latest release</b></a>
</p>

![Host's room: members and chat](docs/room-host.png)

## Features

- **Sync playback:** everyone plays the video on their own side, and play, pause and seek stay in step. Anyone in the room can control it.
- **Stream this tab:** share your tab's picture and sound. Friends don't need an account on the site.
- **Rooms with several friends:** each friend gets their own invite. Join and leave notes appear in the chat.
- **Live chat in three places:** the room tab, a 💬 bubble on the video page (it works in fullscreen too), and Chrome's side panel.
- **Private by design:** browsers connect directly over WebRTC. There is no Couchline server, and nothing is stored online.
- Works on YouTube, Twitch, Kick, Netflix, Prime Video and most sites with a `<video>` (see [Platforms](#platforms)).

## Install

Every person in the room installs the extension.

**From a release (easiest)**

1. Download `couchline-vX.Y.Z.zip` from the [latest release](https://github.com/DrRoot001/couchline/releases/latest) and unzip it.
2. Open `chrome://extensions` in Chrome, Edge, Brave or another Chromium browser (version 116 or newer).
3. Turn on **Developer mode** (top right), click **Load unpacked** and pick the unzipped folder.
4. Pin Couchline from the 🧩 puzzle menu so its icon is always in the toolbar.

**From source**

```bash
git clone https://github.com/DrRoot001/couchline.git
cd couchline
npm install
npm run build      # outputs dist/
```
Then load `dist/` with **Load unpacked** as above. To update later, run `git pull && npm run build`, then click ↻ on the extension card.

## How to watch together

1. Click the icon and enter your name.
2. **Host:** open the video and choose a room type:
   - **Sync playback**: everyone plays the video on their own side, and play, pause and seek stay in sync. Very low bandwidth.
   - **Stream this tab**: your tab's picture and sound go to everyone. Friends need no account. Uses your upload bandwidth for each friend.
3. A room tab opens with an **invite code**. Copy it and send it to a friend (WhatsApp, Discord, anything).
   When they send back a **reply code**, copy it and click **Paste & connect**.
   Click **Invite another** for each extra person (each code works once).
4. **Friends:** click the icon, choose **Join a friend's room**, click **Paste & join**, and send back the reply code that appears.
   In sync rooms, the video opens in a new tab and follows the host.

![A friend's view: in sync, with chat](docs/room-friend.png)

Chat is in three places: the room tab, the 💬 bubble on the video page (it also works in fullscreen), and Chrome's side panel (**Chat beside video** in the room, or **Chat in side panel** in the popup), which stays open next to whatever tab you're on.
In sync rooms anyone can play, pause or seek. In stream rooms friends get remote ⏯ and ±10 s buttons.

## Platforms

| Site | Sync room | Stream room |
|---|---|---|
| cinejoy.pk | ✅ tested: play / pause / seek, 3 people | ✅ tested: 1080p + audio |
| YouTube | ✅ tested: play / pause, chat (ads are skipped by sync) | ✅ (no DRM) |
| Twitch, Kick (live) | ✅ tested: everyone on the same channel + chat. Playback isn't synced: live has no shared timeline | ✅ use this for exact live sync |
| Netflix | ⚠️ built, not tested (needs an account). Seeks go through Netflix's own player API | ❌ DRM → black video |
| Prime Video, Disney+, Hulu, Max… | ⚠️ built, not tested (needs an account). Press play on the title once | ❌ DRM → black video |
| Most other `<video>` sites | ✅ generic (largest visible video) | ✅ unless DRM |

DRM sites encrypt video so that no extension can capture it; the popup warns and points you to sync.
In sync rooms on paid services, everyone needs their own login.

## Troubleshooting

- **Invite says "couldn't connect":** one of you is on a strict network (some mobile data or office Wi-Fi). Try another network or a phone hotspot. See *No TURN relay* under [Limits](#limits).
- **Video is black in a stream room:** the site uses DRM. Use a **Sync playback** room instead.
- **No 💬 bubble on the video page:** reload the video tab once.
- **Friend's video plays without sound:** click the "click to turn on sound" button on their video. Browsers block sound until the page gets a click.
- **After updating the extension:** click ↻ on its card in `chrome://extensions`, then reload your video tabs.

## Privacy

Couchline has no backend. Invite and reply codes hold only the connection details your browsers need to find each other: network addresses gathered through Google's public STUN server. After that, video, chat and controls go straight between browsers, encrypted by WebRTC. Your name is kept in the extension's local storage. Share codes only with people you want in the room.

## How it works

| Piece | File | Role |
|---|---|---|
| Popup | `src/popup.tsx` | Name, start room (captures the tab), join room, DRM warning |
| Room tab | `src/room.tsx`, `src/session.ts` | Holds the WebRTC peers. Host: invites, members, relay. Friend: join, watch, remote |
| Content script | `src/content.ts` | Reports and applies `<video>` state; site tweaks; injects the chat bubble |
| Netflix helper | `src/netflix-main.ts` | Page-world script: seeks with Netflix's player API (setting `currentTime` crashes it) |
| Chat bubble / side panel | `src/chat.tsx`, `src/ChatPanel.tsx` | Extension iframe shown as a top-layer popover (its own copy inside fullscreen players); `chat.html?mode=panel` is the side panel |
| UI kit | `src/ui.tsx`, `src/style.css`, `public/logo.svg` | Logo, icons, avatars, design tokens. `npm run icons` re-renders the PNG icons from the SVG |
| Codes and validation | `src/shared/codec.ts` | SDP → deflate → base64url codes; every peer message validated and clamped |

- **Star topology:** each friend connects to the host, and the host relays chat, membership and sync. One data channel per friend is used for everything; in stream rooms the host adds the captured tracks to every connection.
- **Sync:** the host's player sends its state on each event plus a 2 s heartbeat. Others re-seek only when more than 1.5 s off.
  A friend's tab sends only real clicks and keypresses (`navigator.userActivation`), so autoplay and site seeks can't steer the room. Echoes of applied state are ignored, and a friend's own action is protected for 2 s from older heartbeats.
- **Autoplay:** if a friend's tab blocks sound, it plays muted and shows a "click to turn on sound" button.

## Limits

- **No TURN relay:** strict NATs (some mobile or corporate networks) can't connect directly, and the invite then shows "Couldn't connect". Add a TURN server in `src/shared/rtc.ts` if needed.
- **The host is the hub.** If the host closes the room tab, the room ends. Stream rooms upload one copy per friend, so keep it to a few people.
- One room per browser at a time. Friends keep their room tab open.
- **Ads:** YouTube ads are detected and skipped by sync; other sites' ads may briefly desync until the 2 s heartbeat corrects it.
- **Fullscreen:** if a site fullscreens the bare `<video>` (rare), the bubble shows but Chrome won't let it be clicked. Use the room tab's chat.

## Development

```bash
npm test                                     # unit: codes + message validation
npm run zip                                  # build + couchline-vX.Y.Z.zip for a release
npm run build && npm run e2e                 # cinejoy sync room: host + 2 friends in real Chrome
MODE=stream npm run e2e                      # stream room
MOVIE=<url> NOSEEK=1 FRIENDS=1 npm run e2e   # e.g. YouTube (throttles automated browsers past the first buffer)
MOVIE=<url> LIVE=1 FRIENDS=1 npm run e2e     # Twitch / Kick live
HEADED=1 ...                                 # watch it
```
The e2e test drives several real Google Chrome instances with the built extension and pairs them over WebRTC with the real codes.
It loads `dist/` through the DevTools protocol, and in stream mode uses a test-only switch so tab capture runs without a toolbar click.

## Contributing

Issues and pull requests are welcome. Run `npm test` and the cinejoy e2e (`npm run build && npm run e2e`) before opening a PR.

## License

[MIT](LICENSE)
