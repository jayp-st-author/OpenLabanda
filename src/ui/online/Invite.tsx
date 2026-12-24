/** Asking people in, by handle, email or link. The same for a song and for a band. */
import { useCallback, useEffect, useState } from 'react';
import { type Access, endInvite, invite, type SentInvite, sentInvites, type Target } from '../../online/invites.ts';
import { Button, Select } from '../controls.tsx';
import { plural } from '../format.ts';
import { useOnline } from './state.ts';
import { CopyField, Failed, linkTo, Text, useJob } from './bits.tsx';

export const ACCESS: { value: Access; label: string }[] = [{ value: 'editor', label: 'Can edit' }, { value: 'listener', label: 'Can listen' }];
const roleText = (role: Access) => ACCESS.find((a) => a.value === role)!.label;
const daysLeft = (until: string) => plural(Math.max(1, Math.ceil((Date.parse(until) - Date.now()) / 86_400_000)), 'day');

export function InvitePeople({ target }: { target: Target }) {
  const { song, band } = target;
  const [to, setTo] = useState('');
  const [access, setAccess] = useState<Access>('editor');
  const [sent, setSent] = useState<SentInvite[]>([]);
  const [made, setMade] = useState<{ text: string; link?: string } | null>(null);
  const { busy, error, run } = useJob();
  const admin = useOnline((s) => !!s.me?.profile?.admin);
  const load = useCallback(() => sentInvites({ song, band }).then(setSent, (e) => console.debug('Online:', e)), [song, band]);
  useEffect(() => { void load(); }, [load]);
  const role = band ? 'editor' : access;
  const send = () => run(async () => {
    const name = to.trim().replace(/^@/, '');
    if (!name) return;
    const mail = name.includes('@');
    const code = await invite(target, role, mail ? { mail: name } : { handle: name });
    setMade(mail
      ? { text: `Nothing is mailed for you, so send this link to ${name}. It only works for that address${admin ? ', also for someone who is new here' : ''}.`, link: linkTo('invite', code) }
      : { text: `@${name.toLowerCase()} finds the invitation on the start screen.` });
    setTo('');
    await load();
  });
  const makeLink = () => run(async () => {
    const code = await invite(target, role);
    setMade({ text: 'This link lets one person in, within 7 days. Someone who is new here needs an invitation by email from whoever runs this studio.', link: linkTo('invite', code) });
    await load();
  });
  return (
    <section className="online-part">
      <h3>Invite someone</h3>
      <form className="online-invite" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Text label="Handle or email" autoComplete="off" value={to} onChange={setTo} />
        {!band && <Select hideLabel label="What they may do" value={access} options={ACCESS} onChange={(v) => setAccess(v)} />}
        <Button primary type="submit" disabled={busy || !to.trim()}>Invite</Button>
      </form>
      <div className="online-links"><button type="button" disabled={busy} onClick={() => void makeLink()}>Make an invitation link</button></div>
      <Failed>{error}</Failed>
      {made && <p role="status">{made.text}</p>}
      {made?.link && <CopyField label="Invitation link" value={made.link} />}
      {sent.length > 0 && (
        <ul className="rows" aria-label="Invitations without an answer">
          {sent.map((i) => {
            const who = i.handle ? `@${i.handle}` : i.email ?? 'Link for one person';
            return (
              <li key={i.id}>
                <span className="rows-main">{who}<small className="dim">{band ? '' : `${roleText(i.role)}. `}No answer yet, {daysLeft(i.expires_at)} left</small></span>
                <Button aria-label={`Take back the invitation: ${who}`} disabled={busy} onClick={() => void run(async () => { await endInvite(i.id); setMade(null); await load(); })}>Take back</Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
