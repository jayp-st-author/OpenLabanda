/** One dialog at a time, opened from anywhere, and the small "type a name" one. */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { create } from 'zustand';
import { Button, Dialog } from '../controls.tsx';

const useDialog = create<{ shown: ReactNode; count: number }>(() => ({ shown: null, count: 0 }));
export const showDialog = (shown: ReactNode): void => useDialog.setState((s) => ({ shown, count: s.count + 1 }));
export const closeDialog = (): void => useDialog.setState({ shown: null });

/** Mounted once by the app. */
export function DialogHost() {
  const { shown, count } = useDialog();
  return shown ? <div key={count} style={{ display: 'contents' }}>{shown}</div> : null;
}

interface Question { title: string; label: string; value: string; action: string; inputMode?: 'decimal'; done(text: string): void }

export const askText = (question: Question): void => showDialog(<AskText {...question} />);

function AskText({ title, label, value, action, inputMode, done }: Question) {
  const [text, setText] = useState(value);
  const ready = text.trim() !== '';
  return (
    <Dialog title={title} onClose={closeDialog}>
      <form onSubmit={(e) => { e.preventDefault(); if (ready) { closeDialog(); done(text.trim()); } }}>
        <label className="ctl-field" style={{ width: '100%' }}>
          <span>{label}</span>
          <input className="ctl-input" inputMode={inputMode} value={text} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="ctl-dialog-actions">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button primary type="submit" disabled={!ready}>{action}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** For the few things that can't be undone. */
export const askSure = (question: { title: string; text: string; action: string; done(): void }): void => showDialog(
  <Dialog title={question.title} onClose={closeDialog}>
    <p>{question.text}</p>
    <div className="ctl-dialog-actions">
      <Button onClick={closeDialog}>Cancel</Button>
      <Button danger onClick={() => { closeDialog(); question.done(); }}>{question.action}</Button>
    </div>
  </Dialog>,
);
