/** Small things the online screens share. */
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { Person } from '../../online/people.ts';
import { Button } from '../controls.tsx';
import { messageOf, toast } from '../toast.ts';
import { initials } from './state.ts';

const GLYPHS = {
  person: 'M8 8a2.800 2.800 0 1 0 0-5.600A2.800 2.800 0 0 0 8 8ZM2.500 14a5.500 5.500 0 0 1 11 0',
  share: 'M6.500 8a2.600 2.600 0 1 0 0-5.200 2.600 2.600 0 0 0 0 5.200ZM1.500 13.500a5 5 0 0 1 9.300-2.500M12.500 10v5M10 12.500h5',
  chat: 'M2.500 3.500h11v7.500H7L4 13.500V11H2.500V3.500Z',
};
export function Glyph({ name, size = 16 }: { name: keyof typeof GLYPHS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={GLYPHS[name]} />
    </svg>
  );
}

/** Someone's initials. Whoever shows it says the name too. */
export function Face({ person, color, size = 28 }: { person: Person; color?: string; size?: number }) {
  return <span className="face" style={{ '--face': color ?? 'var(--dim)', '--size': `${size}px` } as CSSProperties} aria-hidden="true">{initials(person.name)}</span>;
}

/** One thing at a time that takes a while: whether it is going on, and what went wrong. */
export function useJob() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try { await work(); return true; }
    catch (e) { console.debug('Online:', e); if (mounted.current) setError(plain(messageOf(e))); return false; }
    finally { if (mounted.current) setBusy(false); }
  };
  return { busy, error, setError, run };
}
export const Failed = ({ children }: { children: string }) => (children ? <p className="form-error" role="alert">{children}</p> : null);

/** The two pages next to the studio. In a tab of their own, because a song may be open. */
export const PrivacyLink = () => <a href="./privacy.html" target="_blank" rel="noreferrer">Privacy</a>;
export const TermsLink = () => <a href="./terms.html" target="_blank" rel="noreferrer">Terms</a>;

/** What the server says, in words that help. */
export function plain(message: string): string {
  const known: [RegExp, string][] = [
    [/fetch|network|load failed/i, 'There is no connection. Check the internet and try again.'],
    [/user-mismatch/i, 'That was another account. Choose the one you are signed in with.'],
    [/invalid-credential|wrong-password|user-not-found|invalid-login/i, 'That email and password don\'t belong together. Try again, or choose "Forgot the password".'],
    [/email-already-in-use/i, 'There is already an account with this email. Sign in instead.'],
    [/weak-password|password-does-not-meet/i, 'This password is too easy to guess. Use at least 8 characters.'],
    [/quota-exceeded|too-many-requests/i, 'Too many emails or attempts for now. Try again later.'],
    [/invalid-email|valid email address/i, 'That doesn\'t look like an email address.'],
    [/popup-blocked/i, 'The browser didn\'t let the window for signing in open. Allow it and try again.'],
    [/popup-closed|cancelled-popup/i, 'Signing in was cancelled.'],
    [/user-disabled/i, 'This account is closed.'],
  ];
  return known.find(([test]) => test.test(message))?.[1] ?? message;
}

/** Something to send to someone, to read and to copy. */
export function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="copy-field">
      <label className="ctl-field"><span>{label}</span><input className="ctl-input" readOnly value={value} onFocus={(e) => e.target.select()} /></label>
      <Button icon="copy" onClick={() => { navigator.clipboard.writeText(value).then(() => toast({ text: 'Copied.' }), () => toast({ text: 'The browser didn\'t allow copying. Mark the link and copy it by hand.', tone: 'error' })); }}>Copy</Button>
    </div>
  );
}
export const listenLink = (id: string): string => `${new URL('.', location.href).href}#listen/${id}`;
export const inviteLink = (code: string): string => `${new URL('.', location.href).href}#invite=${encodeURIComponent(code)}`;

export function Text({ label, value, onChange, note, ...rest }: {
  label: string; value: string; onChange(v: string): void; note?: ReactNode; type?: string; autoComplete?: string; maxLength?: number; required?: boolean; minLength?: number; placeholder?: string; disabled?: boolean;
}) {
  return (
    <label className="ctl-field wide">
      <span>{label}</span>
      <input className="ctl-input" value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
      {note && <small>{note}</small>}
    </label>
  );
}
