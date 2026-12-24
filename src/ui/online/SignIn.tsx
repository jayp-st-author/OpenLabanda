/** Signing in, and what to do when that isn't enough yet. */
import { useState } from 'react';
import type { FormEvent } from 'react';
import { emailLink, forgotPassword, google, newPassword, register, signIn } from '../../online/auth.ts';
import { config } from '../../online/config.ts';
import { Button, Dialog } from '../controls.tsx';
import { closeDialog } from '../dialogs/ask.tsx';
import { toast, toastError } from '../toast.ts';
import { Failed, Text, useJob } from './bits.tsx';
import { forget, leaveAccount, proceed, refreshMe } from './session.ts';
import { useOnline } from './state.ts';

type Way = 'password' | 'link' | 'new' | 'forgot';
const WAYS: Record<Way, { title: string; action: string }> = {
  password: { title: 'Sign in', action: 'Sign in' }, link: { title: 'Email me a link', action: 'Send link' },
  new: { title: 'Create account', action: 'Create account' }, forgot: { title: 'Reset password', action: 'Send link' },
};

export function SignInDialog({ about = '', way: first = 'password' }: { about?: string; way?: Way }) {
  const [way, setWay] = useState<Way>(first);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState('');
  const { busy, error, setError, run } = useJob();
  const go = (next: Way) => { setWay(next); setError(''); };
  const cancel = () => { forget(); closeDialog(); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const to = email.trim();
      if (way === 'password') { await signIn(to, password); closeDialog(); return; }
      if (way === 'new') {
        const { session } = await register(to, password);
        if (session) { closeDialog(); return; }
      } else await (way === 'link' ? emailLink : forgotPassword)(to);
      setSent(to);
    });
  };
  if (sent) {
    return (
      <Dialog title="Look in your email" onClose={closeDialog}>
        <p>
          {way === 'forgot' ? `If ${sent} has an account, a link to choose a new password is on its way.` : `A link is on its way to ${sent}. Open it on this device to come in.`}
          {' '}It can take a minute, and it may land in the spam folder.
        </p>
        <div className="ctl-dialog-actions"><Button onClick={() => setSent('')}>Use another address</Button><Button primary onClick={closeDialog}>Done</Button></div>
      </Dialog>
    );
  }
  const { title, action } = WAYS[way];
  return (
    <Dialog title={title} onClose={cancel}>
      <form className="form" onSubmit={submit}>
        <p>{about || 'With an account you can put songs online and work on them with others. Your songs here stay as they are.'}</p>
        {config.google && way !== 'forgot' && <Button large disabled={busy} onClick={() => void run(google)}>Continue with Google</Button>}
        <Text label="Email" type="email" autoComplete="email" required value={email} onChange={setEmail} />
        {(way === 'password' || way === 'new') && (
          <Text
            label="Password" type="password" autoComplete={way === 'new' ? 'new-password' : 'current-password'} required minLength={way === 'new' ? 8 : undefined}
            value={password} onChange={setPassword} note={way === 'new' ? 'At least 8 characters.' : undefined}
          />
        )}
        {way === 'link' && <p className="dim">No password needed. The link signs you in.</p>}
        <Failed>{error}</Failed>
        <Button primary large type="submit" disabled={busy}>{action}</Button>
        <div className="online-links">
          {way !== 'password' && <button type="button" onClick={() => go('password')}>Sign in with a password</button>}
          {way !== 'link' && <button type="button" onClick={() => go('link')}>Email me a link</button>}
          {way !== 'new' && <button type="button" onClick={() => go('new')}>Create account</button>}
          {way === 'password' && <button type="button" onClick={() => go('forgot')}>Forgot the password</button>}
        </div>
      </form>
    </Dialog>
  );
}

export function NewPasswordDialog() {
  const [password, setPassword] = useState('');
  const { busy, error, run } = useJob();
  return (
    <Dialog title="Choose a new password" onClose={closeDialog}>
      <form
        className="form" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => { await newPassword(password); closeDialog(); toast({ text: 'Your password is changed.' }); proceed(); });
        }}
      >
        <Text label="New password" type="password" autoComplete="new-password" required minLength={8} value={password} onChange={setPassword} note="At least 8 characters." />
        <Failed>{error}</Failed>
        <Button primary large type="submit" disabled={busy}>Save password</Button>
      </form>
    </Dialog>
  );
}

/** Signed in, but nobody has let this address in yet. */
export function NotInvitedDialog() {
  const me = useOnline((s) => s.me);
  const { busy, error, setError, run } = useJob();
  const look = () => void run(async () => {
    if (me) await refreshMe(me.id, me.email);
    if (!useOnline.getState().me?.invited) { setError('Still not invited.'); return; }
    closeDialog();
    proceed();
  });
  return (
    <Dialog title="You aren't invited yet" onClose={closeDialog}>
      <div className="form">
        <p>You are signed in as <b>{me?.email}</b>, but the online studio is only open to invited people while it is small.</p>
        <p>Ask the person who told you about it to invite exactly this email address to a song, under Share. Everything else in the studio works without that.</p>
        <Failed>{error}</Failed>
      </div>
      <div className="ctl-dialog-actions">
        <Button onClick={() => { closeDialog(); leaveAccount().catch(toastError); }}>Sign out</Button>
        <Button primary disabled={busy} onClick={look}>Look again</Button>
      </div>
    </Dialog>
  );
}
