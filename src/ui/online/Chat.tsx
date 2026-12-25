/** Messages beside the song. A time in a message jumps there. */
import { Fragment, useEffect, useRef, useState } from 'react';
import { useStudio } from '../../model/store.ts';
import type { Message } from '../../online/chat.ts';
import type { Person } from '../../online/people.ts';
import { IconButton } from '../controls.tsx';
import { formatWhen } from '../format.ts';
import { useNotes } from '../notes.ts';
import { transport } from '../session.ts';
import { Face } from './bits.tsx';
import type { Outgoing } from './keep.ts';
import { LONGEST, markRead, say, showChat } from './room.ts';
import { colorsOf, type Room, useOnline } from './state.ts';

/** There is room for one panel beside the song. */
export function openChat(on: boolean): void {
  if (on) useNotes.setState({ open: false });
  showChat(on);
}
useNotes.subscribe((s) => { if (s.open && useOnline.getState().chat) showChat(false); });

const secondsOf = (time: string): number => time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
/** A message beside a song, with its times as buttons. */
function Words({ text }: { text: string }) {
  return text.split(/(?<![\d:])(\d{1,2}(?::[0-5]\d){1,2})(?![\d:])/).map((part, i) => (
    i % 2 ? <button key={i} type="button" className="chat-time" aria-label={`Go to ${part}`} onClick={() => transport.seek(secondsOf(part))}>{part}</button> : <Fragment key={i}>{part}</Fragment>
  ));
}

const clock = (at: number): string => {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return today ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : formatWhen(date);
};

export function ChatPanel() {
  const chat = useOnline((s) => s.chat);
  const room = useOnline((s) => s.room);
  return chat && room ? <Panel key={room.song} room={room} /> : null;
}

function Panel({ room }: { room: Room }) {
  const name = useStudio((s) => s.project.name);
  const count = room.messages.length + room.outbox.length;
  useEffect(markRead, [count]);
  return (
    <aside className="chat" aria-label="Chat" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); openChat(false); } }}>
      <header><h2>Chat</h2><IconButton icon="close" label="Close chat" onClick={() => openChat(false)} /></header>
      <Talk about={name} empty="No messages yet. Write a time such as 1:23 to point at a place in the song." people={room.people} messages={room.messages} outbox={room.outbox} send={say} times autoFocus />
    </aside>
  );
}

/** The messages and the place to write one, for a song or a band. `times`: a time in a message goes to that place in the open song. */
export function Talk({ about, empty, people, messages, outbox, send: give, times, autoFocus }: {
  about: string; empty: string; people: readonly Person[]; messages: readonly Message[]; outbox: readonly Outgoing[]; send(text: string): void; times?: boolean; autoFocus?: boolean;
}) {
  const me = useOnline((s) => s.me);
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  /** Whoever scrolled up to read stays there. */
  const atEnd = useRef(true);
  const count = messages.length + outbox.length;
  useEffect(() => {
    const el = list.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [count]);
  const colors = colorsOf(people);
  /** Who has left since is still called what they were called then. */
  const nameOf = ({ author: id, name }: Message) => people.find((p) => p.id === id)?.name ?? name;
  const send = () => {
    if (!text.trim()) return;
    atEnd.current = true;
    give(text.trim());
    setText('');
  };
  return (
    <>
      <div className="chat-list" ref={list} role="log" aria-label={`Messages about ${about}`} tabIndex={0} onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}><ul>
        {!count && <li className="chat-line">{empty}</li>}
        {messages.map((m, i) => {
          if (m.kind === 'joined') return <li key={m.key} className="chat-line">{nameOf(m)} joined</li>;
          const mine = m.author === me?.id;
          const before = messages[i - 1];
          const follows = before?.kind === 'text' && before.author === m.author && m.at - before.at < 5 * 60_000;
          return (
            <li key={m.key} className={mine ? 'mine' : undefined}>
              {!follows && !mine && <Face size={22} color={colors.get(m.author)} person={people.find((p) => p.id === m.author) ?? { id: m.author, name: nameOf(m) }} />}
              <div>
                {!follows && <small>{mine ? <span className="sr-only">You</span> : <b>{nameOf(m)}</b>} <time dateTime={new Date(m.at).toISOString()}>{clock(m.at)}</time></small>}
                <p>{times ? <Words text={m.text} /> : m.text}</p>
              </div>
            </li>
          );
        })}
        {outbox.map((m) => <li key={m.key} className="mine"><div><p>{times ? <Words text={m.text} /> : m.text}</p><small>waiting</small></div></li>)}
      </ul></div>
      <form onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea
          className="ctl-input" rows={2} maxLength={LONGEST} aria-label="Message" placeholder="Write a message" value={text} autoFocus={autoFocus} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
        />
        <IconButton icon="send" label="Send" type="submit" disabled={!text.trim()} />
      </form>
    </>
  );
}
