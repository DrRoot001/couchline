import { useEffect, useRef, useState } from 'react';
import { Avatar, Icon } from './ui';
import type { ChatMsg } from './shared/types';

const time = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Messages grouped by sender (avatar + name once per run), system notes centred, composer at the bottom. */
export function ChatPanel({ msgs, onSend, disabled }: { msgs: ChatMsg[]; onSend: (text: string) => void; disabled?: boolean }) {
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' }); // braces matter: newer Chrome returns a Promise, which React would treat as cleanup
  }, [msgs.length]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    onSend(text);
    setText('');
  };

  const groups: { key: number; first: ChatMsg; items: ChatMsg[] }[] = [];
  msgs.forEach((m, i) => {
    const prev = groups.at(-1);
    if (!m.sys && prev && !prev.first.sys && prev.first.name === m.name && !!prev.first.mine === !!m.mine && m.ts - prev.items.at(-1)!.ts < 120000) prev.items.push(m);
    else groups.push({ key: i, first: m, items: [m] });
  });

  return (
    <div className="chat">
      <div className="msgs">
        {msgs.length === 0 && (
          <div className="chat-empty">
            <span className="ico"><Icon name="chat" size={20} /></span>
            <b style={{ color: 'var(--muted)' }}>No messages yet</b>
            <span className="small">Say hi. Everyone in the room sees it.</span>
          </div>
        )}
        {groups.map(({ key, first, items }) =>
          first.sys ? (
            <div key={key} className="sys">{first.text}</div>
          ) : (
            <div key={key} className={first.mine ? 'msg-group mine' : 'msg-group'}>
              {!first.mine && <Avatar name={first.name} />}
              <div>
                <div className="msg-meta" style={first.mine ? { justifyContent: 'flex-end' } : undefined}>
                  {!first.mine && <b>{first.name}</b>}
                  <span className="faint">{time(first.ts)}</span>
                </div>
                {items.map((m, i) => (
                  <div key={i} className="msg"><div className="text">{m.text}</div></div>
                ))}
              </div>
            </div>
          ),
        )}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={submit}>
        <input data-testid="chat-input" value={text} maxLength={500} disabled={disabled} onChange={(e) => setText(e.target.value)} placeholder={disabled ? 'Chat opens once you are connected' : 'Message the room…'} />
        <button className="btn primary icon" data-testid="chat-send" disabled={disabled || !text.trim()} aria-label="Send">
          <Icon name="send" />
        </button>
      </form>
    </div>
  );
}
