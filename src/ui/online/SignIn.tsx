/** Signing in, and what to do when that isn't enough yet. */
import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { forgotPassword, google, register, signIn, verifyMail } from '../../online/auth.ts';
import { config } from '../../online/config.ts';
import { Button, Dialog } from '../controls.tsx';
import { closeDialog } from '../dialogs/ask.tsx';
import { toast, toastError } from '../toast.ts';
import { Failed, PrivacyLink, TermsLink, Text, useJob } from './bits.tsx';
import { forget, leaveAccount, proceed, refreshMe, refreshQuietly, warmUp } from './session.ts';
import { useOnline } from './state.ts';

type Way = 'password' | 'new' | 'forgot';
const WAYS: Record<Way, { title: string; action: string }> = {
  password: { title: 'Sign in', action: 'Sign in' },
  new: { title: 'Create account', action: 'Create account' }, forgot: { title: 'Reset password', action: 'Send link' },
};

export function SignInDialog({ about = '', instead }: { about?: string; instead?: ReactNode }) {
  const [way, setWay] = useState<Way>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState('');
  const { busy, error, setError, run } = useJob();
  const [ready, setReady] = useState(false);
  // Also when it failed: then the press tries again and says why. Not `disabled`, which would lose the focus.
  useEffect(() => { warmUp().catch((e) => console.debug('Online:', e)).finally(() => setReady(true)); }, []);
  const go = (next: Way) => { setWay(next); setError(''); };
  const cancel = () => { forget(); closeDialog(); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const to = email.trim();
      if (way === 'password') { await signIn(to, password); closeDialog(); return; }
      if (way === 'new') {
        await register(to, password);
        // They are signed in now, and the next step says that the mail has to be opened first.
        closeDialog();
        verifyMail().catch(toastError);
        return;
      }
      await forgotPassword(to);
      setSent(to);
    });
  };
  if (sent) {
    return (
      <Dialog title="Look in your email" onClose={closeDialog}>
        <p>
          If {sent} has an account, a link to choose a new password is on its way. It can take a minute, and it may land in the spam folder.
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
        {config.google && way !== 'forgot' && <Button large disabled={busy} aria-disabled={!ready} onClick={() => { if (ready) void run(async () => { await google(); closeDialog(); }); }}>Continue with Google</Button>}
        <Text label="Email" type="email" autoComplete="email" required value={email} onChange={setEmail} />
        {way !== 'forgot' && (
          <Text
            label="Password" type="password" autoComplete={way === 'new' ? 'new-password' : 'current-password'} required minLength={way === 'new' ? 8 : undefined}
            value={password} onChange={setPassword} note={way === 'new' ? 'At least 8 characters.' : undefined}
          />
        )}
        <Failed>{error}</Failed>
        <Button primary large type="submit" disabled={busy}>{action}</Button>
        <div className="online-links">
          {way !== 'password' && <button type="button" onClick={() => go('password')}>Sign in with a password</button>}
          {way !== 'new' && <button type="button" onClick={() => go('new')}>Create account</button>}
          {way === 'password' && <button type="button" onClick={() => go('forgot')}>Forgot the password</button>}
        </div>
        {instead}
        <p className="dim">By signing in you accept what stands under <TermsLink />. What is stored about you stands under <PrivacyLink />.</p>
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
