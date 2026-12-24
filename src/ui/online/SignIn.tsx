/** Signing in, and what to do when that isn't enough yet. */
import { useState } from 'react';
import type { FormEvent } from 'react';
import { emailLink, forgotPassword, google, openLink, register, signIn, verifyMail } from '../../online/auth.ts';
import { config } from '../../online/config.ts';
import { Button, Dialog } from '../controls.tsx';
import { closeDialog } from '../dialogs/ask.tsx';
import { toast, toastError } from '../toast.ts';
import { Failed, Text, useJob } from './bits.tsx';
import { forget, leaveAccount, proceed, refreshMe, refreshQuietly } from './session.ts';
import { useOnline } from './state.ts';

type Way = 'password' | 'link' | 'new' | 'forgot';
const WAYS: Record<Way, { title: string; action: string }> = {
  password: { title: 'Sign in', action: 'Sign in' }, link: { title: 'Email me a link', action: 'Send link' },
  new: { title: 'Create account', action: 'Create account' }, forgot: { title: 'Reset password', action: 'Send link' },
};

/** `link`: the studio was opened with this link from a mail, and only its address is missing. */
export function SignInDialog({ about = '', link }: { about?: string; link?: string }) {
  const [way, setWay] = useState<Way>('password');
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
      if (link) { await openLink(to, link); closeDialog(); return; }
      if (way === 'password') { await signIn(to, password); closeDialog(); return; }
      if (way === 'new') {
        await register(to, password);
        // They are signed in now, and the next step says that the mail has to be opened first.
        closeDialog();
        verifyMail().catch(toastError);
        return;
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
  if (link) {
    return (
      <Dialog title="Which address was this link sent to?" onClose={cancel}>
        <form className="form" onSubmit={submit}>
          <p>You asked for the link on another device, so this one doesn't know.</p>
          <Text label="Email" type="email" autoComplete="email" required value={email} onChange={setEmail} />
          <Failed>{error}</Failed>
          <Button primary large type="submit" disabled={busy}>Sign in</Button>
        </form>
      </Dialog>
    );
  }
  const { title, action } = WAYS[way];
  return (
    <Dialog title={title} onClose={cancel}>
      <form className="form" onSubmit={submit}>
        <p>{about || 'With an account you can put songs online and work on them with others. Your songs here stay as they are.'}</p>
        {config.google && way !== 'forgot' && <Button large disabled={busy} onClick={() => void run(async () => { await google(); closeDialog(); })}>Continue with Google</Button>}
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

/** What others see. `first`: right after signing in for the first time. */
export function NameDialog({ first }: { first?: boolean }) {
  const me = useOnline((s) => s.me);
  const [name, setName] = useState(me?.name ?? '');
  const { busy, error, run } = useJob();
  const save = () => void run(async () => {
    if (me) await refreshMe(me.id, me.email, name);
    closeDialog();
    refreshQuietly();
    if (first) proceed();
  });
  return (
    <Dialog title={first ? 'What is your name?' : 'Change your name'} onClose={closeDialog}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <p>This is what people you work with see.{first && ' You can change it later.'}</p>
        <Text label="Name" autoComplete="name" required maxLength={80} value={name} onChange={setName} />
        <Failed>{error}</Failed>
        <Button primary large type="submit" disabled={busy || !name.trim()}>{first ? 'Go on' : 'Save'}</Button>
      </form>
    </Dialog>
  );
}

/** Signed in, but the link in the mail wasn't opened, or nobody has let this address in yet. */
export function NotInvitedDialog() {
  const me = useOnline((s) => s.me);
  const { busy, error, setError, run } = useJob();
  const look = () => void run(async () => {
    if (me) await refreshMe(me.id, me.email);
    const now = useOnline.getState().me;
    if (!now?.invited) { setError(now?.verified ? 'Still not invited.' : 'The link in the email wasn\'t opened yet.'); return; }
    closeDialog();
    proceed();
  });
  if (me && !me.verified) {
    return (
      <Dialog title="Open the link in your email" onClose={closeDialog}>
        <div className="form">
          <p>We sent an email to <b>{me.email}</b>. Open the link in it, so it is certain that the address is yours. Then come back here.</p>
          <p>It can take a minute, and it may land in the spam folder.</p>
          <Failed>{error}</Failed>
        </div>
        <div className="ctl-dialog-actions">
          <Button onClick={() => { closeDialog(); leaveAccount().catch(toastError); }}>Sign out</Button>
          <Button disabled={busy} onClick={() => void run(async () => { await verifyMail(); toast({ text: 'The email is on its way again.' }); })}>Send it again</Button>
          <Button primary disabled={busy} onClick={look}>I opened it</Button>
        </div>
      </Dialog>
    );
  }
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
