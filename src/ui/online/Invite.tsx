/** Asking people into a song, by email or with a link. */
import { useCallback, useEffect, useState } from 'react';
import { type Access, endInvite, invite, type SentInvite, sentInvites } from '../../online/invites.ts';
import { Button, Select } from '../controls.tsx';
import type { SongPerson } from '../../online/songs.ts';
import { plural } from '../format.ts';
import { useOnline } from './state.ts';
import { CopyField, Failed, inviteLink, Text, useJob } from './bits.tsx';

export const ACCESS: { value: Access; label: string }[] = [{ value: 'editor', label: 'Can edit' }, { value: 'listener', label: 'Can listen' }];
const roleText = (role: Access) => ACCESS.find((a) => a.value === role)!.label;
const daysLeft = (until: number) => plural(Math.max(1, Math.ceil((until - Date.now()) / 86_400_000)), 'day');

/** With the `people` in the song the list of invitations changes too: one was accepted, or ended because someone was removed. */
export function InvitePeople({ song, people }: { song: string; people: readonly SongPerson[] }) {
  const [to, setTo] = useState('');
  const [access, setAccess] = useState<Access>('editor');
  const [sent, setSent] = useState<SentInvite[]>([]);
  const [made, setMade] = useState<{ text: string; link: string } | null>(null);
  const { busy, error, run } = useJob();
  const admin = useOnline((s) => !!s.me?.admin);
  const load = useCallback(() => sentInvites(song).then(setSent, (e) => console.debug('Online:', e)), [song]);
  useEffect(() => { void load(); }, [load, people]);
  const send = () => run(async () => {
    const mail = to.trim();
    if (!mail) return;
    const code = await invite(song, access, mail);
    setMade({ text: `Nothing is mailed for you, so send this link to ${mail}. It only works for that address. ${admin ? 'It also lets in someone who is new here.' : 'Someone who is new here also needs an invitation from whoever runs this studio.'}`, link: inviteLink(code) });
    setTo('');
    await load();
  });
  const makeLink = () => run(async () => {
    const code = await invite(song, access);
    setMade({ text: 'This link lets one person in, within 7 days. Someone who is new here needs an invitation by email from whoever runs this studio.', link: inviteLink(code) });
    await load();
  });
  return (
    <section className="online-part">
      <h3>Invite someone</h3>
      <form className="online-invite" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Text label="Email" type="email" autoComplete="off" value={to} onChange={setTo} />
        <Select hideLabel label="What they may do" value={access} options={ACCESS} onChange={(v) => setAccess(v)} />
        <Button primary type="submit" disabled={busy || !to.trim()}>Invite</Button>
      </form>
      <div className="online-links"><button type="button" disabled={busy} onClick={() => void makeLink()}>Make an invitation link</button></div>
      <Failed>{error}</Failed>
      {made && <p role="status">{made.text}</p>}
      {made && <CopyField label="Invitation link" value={made.link} />}
      {sent.length > 0 && (
        <ul className="rows" aria-label="Invitations without an answer">
          {sent.map((i) => {
            const who = i.mail ?? 'Link for one person';
            return (
              <li key={i.id}>
                <span className="rows-main">{who}<small className="dim">{roleText(i.role)}. No answer yet, {daysLeft(i.until)} left</small></span>
                <Button aria-label={`Take back the invitation: ${who}`} disabled={busy} onClick={() => void run(async () => { await endInvite(i.id); setMade(null); await load(); })}>Take back</Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
