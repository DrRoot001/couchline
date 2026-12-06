import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { APP, Avatar, Icon, Logo, errText } from './ui';
import type { Mode } from './shared/types';
import './style.css';

// Sites whose video is DRM-encrypted: tab capture shows black there, so steer to sync mode.
const DRM_SITES = /(^|\.)(netflix\.com|primevideo\.com|amazon\.[a-z.]+|disneyplus\.com|hotstar\.com|hulu\.com|max\.com|hbomax\.com|peacocktv\.com|paramountplus\.com|tv\.apple\.com|crunchyroll\.com|spotify\.com)$/;

async function roomTab() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] });
  return ctx.find((c) => c.documentUrl?.includes('/room.html'))?.tabId;
}

function Popup() {
  const [name, setName] = useState('');
  const [tab, setTab] = useState<chrome.tabs.Tab>();
  const [drm, setDrm] = useState(false);
  const [room, setRoom] = useState<number>();
  const [err, setErr] = useState('');

  useEffect(() => {
    chrome.storage.local.get('name').then((r) => setName((r.name as string) ?? ''));
    roomTab().then(setRoom);
    chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
      setTab(t);
      if (!t?.id || !t.url?.startsWith('http')) return;
      setDrm(DRM_SITES.test(new URL(t.url).hostname));
      chrome.tabs.sendMessage(t.id, { type: 'wt-probe' }).then((r) => r?.drm && setDrm(true), () => {});
    });
  }, []);

  const saveName = (n: string) => {
    setName(n);
    chrome.storage.local.set({ name: n.trim().slice(0, 32) });
  };
  const needName = () => {
    if (name.trim()) return false;
    setErr('Add your name first so friends know who you are.');
    document.querySelector<HTMLInputElement>('#name')?.focus();
    return true;
  };

  const start = async (mode: Mode) => {
    setErr('');
    if (needName()) return;
    try {
      if (!tab?.id || !/^https?:/.test(tab.url ?? '')) throw new Error('Open the page with your video first, then start a room.');
      // Captured here, while the popup click still counts as invoking the extension on this tab.
      const sid = mode === 'stream' ? await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }) : '';
      await chrome.tabs.create({ url: `room.html?role=host&mode=${mode}&tab=${tab.id}&sid=${sid}`, index: tab.index + 1 });
      window.close();
    } catch (e) {
      setErr(errText(e));
    }
  };

  const join = async () => {
    if (needName()) return;
    await chrome.tabs.create({ url: 'room.html?role=viewer' });
    window.close();
  };

  const openPanel = () => {
    if (tab?.windowId !== undefined) chrome.sidePanel.open({ windowId: tab.windowId }); // must run inside the click
    window.close();
  };

  return (
    <div className="popup">
      <div className="brandbar">
        <Logo size={34} />
        <div className="grow">
          <div className="name">{APP}</div>
          <div className="faint">Watch together, device to device</div>
        </div>
      </div>

      <label className="field">
        <span className="label">Your name</span>
        <span className="input-icon">
          <Avatar name={name || '?'} size={28} />
          <input id="name" value={name} maxLength={32} onChange={(e) => saveName(e.target.value)} placeholder="How friends see you" />
        </span>
      </label>

      {room !== undefined ? (
        <div className="card stack">
          <div className="row">
            <span className="dot live" />
            <b className="grow">Your room is live</b>
          </div>
          <p className="muted">Chat stays in the 💬 bubble on the video page, or open it beside any tab.</p>
          <div className="stack tight">
            <button className="btn primary block" onClick={() => (chrome.tabs.update(room, { active: true }), window.close())}>
              <Icon name="external" /> Open room
            </button>
            <button className="btn block" onClick={openPanel}>
              <Icon name="panel" /> Chat in side panel
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          <span className="label">Start a room from this tab</span>
          <button className="mode" onClick={() => start('sync')}>
            <span className="ico"><Icon name="sync" size={20} /></span>
            <span>
              <div className="title">Sync playback</div>
              <div className="desc">Everyone plays on their own side; play, pause and seek stay in step. Netflix, Prime, YouTube, Twitch…</div>
            </span>
            <span className="chev"><Icon name="chevron" /></span>
          </button>
          <button className={drm ? 'mode dim' : 'mode'} onClick={() => start('stream')}>
            <span className="ico"><Icon name="stream" size={20} /></span>
            <span>
              <div className="title">Stream this tab</div>
              <div className="desc">Share this tab's picture and sound. Friends need no account.</div>
            </span>
            <span className="chev"><Icon name="chevron" /></span>
          </button>
          {drm && (
            <div className="notice warn">
              <Icon name="alert" />
              <span>This site protects its video (DRM), so a stream would be black. Use <b>Sync playback</b>.</span>
            </div>
          )}
          <hr className="divider" />
          <button className="btn block" onClick={join}>
            <Icon name="userplus" /> Join a friend's room
          </button>
        </div>
      )}

      {err && (
        <div className="notice danger">
          <Icon name="alert" />
          <span>{err}</span>
        </div>
      )}
      <div className="foot">
        <Icon name="shield" size={13} /> Private · direct peer-to-peer · no servers
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Popup />);
