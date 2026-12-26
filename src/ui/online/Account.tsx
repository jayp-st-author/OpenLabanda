/** What the top bar and the Library show of the online studio. Nothing at all where it isn't set up. */
import { onlineAvailable } from '../../online/config.ts';
import { Button, Menu, type MenuItem, Tooltip } from '../controls.tsx';
import { showDialog } from '../dialogs/ask.tsx';
import { toastError } from '../toast.ts';
import { useView } from '../session.ts';
import { Face, Glyph } from './bits.tsx';
import { openChat } from './Chat.tsx';
import { watchRefusals } from './refused.tsx';
import { leaveAccount, screens } from './session.ts';
import { openShare } from './ShareDialog.tsx';
import { NameDialog, NotInvitedDialog, SignInDialog } from './SignIn.tsx';
import { SongsDialog } from './Songs.tsx';
import { colorsOf, lineText, unread, useOnline } from './state.ts';
import './online.css';

// Fetched when someone opens them, because most of the time nobody does.
const openBands = () => { import('./Bands.tsx').then((x) => showDialog(<x.BandsDialog />)).catch(toastError); };
const openAccount = () => { import('./YourAccount.tsx').then((x) => showDialog(<x.AccountDialog />)).catch(toastError); };
const openProfile = () => { import('./Profile.tsx').then((x) => showDialog(<x.ProfileDialog />)).catch(toastError); };
Object.assign(screens, {
  signIn: (about, instead) => showDialog(<SignInDialog about={about} instead={instead} />),
  notInvited: () => (useOnline.getState().me?.leaving ? openAccount() : showDialog(<NotInvitedDialog />)),
  account: openAccount,
  name: () => showDialog(<NameDialog first />),
  band: (id) => { import('./Bands.tsx').then((x) => x.openBand(id)).catch(toastError); },
  listen: (id) => { import('./Listen.tsx').then((x) => showDialog(<x.ListenDialog id={id} />)).catch(toastError); },
} satisfies typeof screens);
watchRefusals();

export function accountItems(): MenuItem[] {
  if (!onlineAvailable) return [];
  const { me, invites } = useOnline.getState();
  if (!me) return [{ label: 'Sign in', run: () => screens.signIn('') }];
  const out: MenuItem = { label: 'Sign out', icon: 'power', run: () => { leaveAccount().catch(toastError); } };
  const account: MenuItem = { label: 'Your account', icon: 'lock', run: openAccount };
  if (me.leaving) return [account, 'line', out];
  if (!me.invited) return [{ label: 'Why nothing is online yet', icon: 'info', run: screens.notInvited }, account, 'line', out];
  if (!me.name) return [{ label: 'Tell us your name', icon: 'pencil', run: screens.name }, account, 'line', out];
  return [
    { label: 'Your profile', icon: 'info', run: openProfile },
    { label: 'Change your name', icon: 'pencil', run: () => showDialog(<NameDialog />) },
    { label: 'Bands', icon: 'group', run: openBands },
    { label: `Online songs${invites.length ? ` (${invites.length} new)` : ''}`, icon: 'folder', run: () => showDialog(<SongsDialog />) },
    account, 'line', out,
  ];
}

/** The picture at the right end. Before signing in, a way to do that. */
export function AccountButton({ words }: { words?: boolean }) {
  const me = useOnline((s) => s.me);
  const invites = useOnline((s) => s.invites.length);
  if (!onlineAvailable) return null;
  if (!me) return words ? <Button onClick={() => screens.signIn('')}>Sign in</Button> : <Tooltip text="Sign in"><button type="button" className="ctl-icon bar-account" aria-label="Sign in" onClick={() => screens.signIn('')}><Glyph name="person" /></button></Tooltip>;
  const name = me.name ?? me.email;
  return (
    <Menu label={`Account, ${name}${invites ? `, ${invites === 1 ? '1 invitation' : `${invites} invitations`}` : ''}`} items={accountItems} className={`bar-account face-button${invites ? ' news' : ''}`}>
      <Face person={{ id: me.id, name }} color="var(--lamp)" />
    </Menu>
  );
}

/** Everyone else who has the song open. */
export function Faces() {
  const room = useOnline((s) => s.room);
  if (!room?.others.size || room.line !== 'online') return null;
  const me = useOnline.getState().me?.id;
  const colors = colorsOf(room.people);
  const here = [...new Map([...room.others.values()].filter(({ who }) => who.person !== me).map(({ who }) => [who.person, who])).values()];
  if (!here.length) return null;
  const shown = here.slice(0, here.length > 4 ? 3 : 4);
  const names = here.map((w) => `${w.name}${w.recording ? ' (recording)' : ''}`).join(', ');
  return (
    <Tooltip text={names}>
      <span className="faces" role="img" aria-label={`Also here: ${names}`}>
        {shown.map((w) => <Face key={w.person} size={26} color={colors.get(w.person) ?? w.color} person={room.people.find((p) => p.id === w.person) ?? { id: w.person, name: w.name }} />)}
        {here.length > shown.length && <span className="faces-more">+{here.length - shown.length}</span>}
      </span>
    </Tooltip>
  );
}

export function ChatButton() {
  const chat = useOnline((s) => s.chat);
  const online = useOnline((s) => !!s.room);
  const news = useOnline((s) => unread(s.room, s.me));
  if (!online) return null;
  return (
    <Tooltip text="Chat">
      <button type="button" className={`ctl-icon bar-chat${chat ? ' on' : ''}`} aria-pressed={chat} aria-label={news && !chat ? `Chat, ${news} new` : 'Chat'} onClick={() => openChat(!chat)}>
        <Glyph name="chat" />{news > 0 && !chat && <span className="count" aria-hidden="true">{news > 9 ? '9+' : news}</span>}
      </button>
    </Tooltip>
  );
}

export function ShareButton() {
  const phone = useView((v) => v.size === 'phone');
  if (!onlineAvailable) return null;
  if (phone) return <Tooltip text="Share"><button type="button" className="ctl-icon bar-share" aria-label="Share" onClick={openShare}><Glyph name="share" /></button></Tooltip>;
  return <Button className="bar-share" aria-label="Share" onClick={openShare}><Glyph name="share" /><span>Share</span></Button>;
}
/** For the song menu: what the top bar has no room for. The widths are those in online.css. */
export function hiddenItems(): MenuItem[] {
  const phone = useView.getState().size === 'phone';
  if (!onlineAvailable || (!phone && innerWidth >= 1000)) return [];
  return [...(phone || innerWidth >= 860 ? [] : [{ label: 'Share', run: openShare }]), ...accountItems(), 'line'];
}

/** The connection, instead of "Saved". Null for songs that are only here. */
export const useLine = (): string | null => useOnline((s) => lineText(s.room, !!s.me));
