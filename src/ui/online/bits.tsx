/** Small things the online screens share. */
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { type Person, pictureUrl } from '../../online/profiles.ts';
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

/** Someone's picture, or their initials. Whoever shows it says the name too. */
export function Face({ person, color, size = 28 }: { person: Pick<Person, 'id' | 'name'> & { picture?: string | null }; color?: string; size?: number }) {
  const url = pictureUrl({ handle: '', picture: null, ...person });
  return (
    <span className="face" style={{ '--face': color ?? 'var(--dim)', '--size': `${size}px` } as CSSProperties} aria-hidden="true">
      {initials(person.name)}
      {url && <img src={url} alt="" onError={(e) => { e.currentTarget.hidden = true; }} />}
    </span>
  );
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

/** What the server says, in words that help. */
export function plain(message: string): string {
  const known: [RegExp, string][] = [
    [/fetch|network|load failed/i, 'There is no connection. Check the internet and try again.'],
    [/invalid login credentials/i, 'That email and password don\'t belong together. Try again, or have a link sent to you.'],
    [/email not confirmed/i, 'Open the link in the email we sent you first. Then sign in.'],
    [/already registered/i, 'There is already an account with this email. Sign in instead.'],
    [/password should|weak password/i, 'This password is too easy to guess. Use at least 8 characters.'],
    [/different from the old/i, 'That is your old password. Choose a new one.'],
    [/rate limit|security purposes/i, 'Too many emails were asked for. Wait a minute and try again.'],
    [/validate email|invalid format|is invalid/i, 'That doesn\'t look like an email address.'],
    [/profiles_handle_check/, 'A handle has 2 to 32 small letters, digits or _.'],
    [/invites_email_check/, 'That doesn\'t look like an email address.'],
    [/invitation to the studio is required|An invitation is required/, 'You aren\'t invited to the online studio yet. Ask whoever sent you the link to invite your email address.'],
    [/There is no room left online/, 'There is no room left online for these sounds. Take an old song offline first.'],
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
export const linkTo = (what: 'invite' | 'u', value: string): string => `${new URL('.', location.href).href}#${what}=${encodeURIComponent(value)}`;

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
