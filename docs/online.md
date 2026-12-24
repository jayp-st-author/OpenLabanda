# Online songs

Two or more people can work on the same song at the same time: they see each other's edits, selections and playheads, chat beside the song, and go on without a connection. Everything online is optional. Without a server's address the studio shows no online control and never loads the client library.

The server is a [Supabase](https://supabase.com) project: accounts, a database, file storage and notifications.

## Trying it on your own computer

You need Docker and Node 22 or newer.

```sh
npx --yes supabase@latest start -x studio,imgproxy,edge-runtime,logflare,vector,supavisor,postgres-meta
node test/online/seed.mjs
```

The first command downloads and starts the server and applies the [migrations](../supabase/migrations). The second makes two people, Anna and Ben, for this computer only, and prints the command that starts the studio with the right address and key. Open it as `http://localhost:5181` and `http://127.0.0.1:5181`: to the browser these are two places, so you can be both people at once.

- Mails such as sign-in links aren't sent. They arrive at `http://127.0.0.1:54324`.
- `npx supabase db reset` empties the server and applies the migrations again. Run the seed script after it.
- `npx supabase stop` ends it and keeps the data.

The two-person test needs this server. `npx supabase status -o env` shows the values:

```sh
SUPABASE_LOCAL=1 SUPABASE_URL=... SUPABASE_KEY=<publishable key> SUPABASE_SECRET=<secret key> npx vitest run test/online-flow.test.ts
```

The other tests in `test/online-*` run without it. They execute the migrations in PGlite, with stand-ins for Supabase's own schemas.

## Setting up a real server

1. Create an empty **Free** project in the [Supabase dashboard](https://supabase.com/dashboard). Keep its database password in a password manager.
2. In **SQL Editor** run [001_studio.sql](../supabase/migrations/001_studio.sql), [002_sounds.sql](../supabase/migrations/002_sounds.sql) and [003_people.sql](../supabase/migrations/003_people.sql), in this order and once each. Keep the `studio` schema out of the exposed schemas. Under Realtime settings disable public channels. See [private channels](https://supabase.com/docs/guides/realtime/authorization).
3. In **Authentication → Providers → Email** set the minimum password length to 8. The hosted default is 6; only the server on your own computer takes it from `supabase/config.toml`.
4. In **Authentication → URL Configuration** set the site URL to the address of your studio, with the trailing slash, and allow it as a redirect URL. Do the same for a local address you develop with.
5. Leave email verification on. The [default email sender](https://supabase.com/docs/guides/auth/auth-smtp) only delivers to members of the project's team and only a few mails an hour. For anyone else set up a free SMTP sender, or use Google.
6. For [Google sign-in](https://supabase.com/docs/guides/auth/social-login/auth-google) make a Web application OAuth client in Google Cloud with Supabase's callback as the redirect address, and enter its id and secret in the Google provider settings.
7. Give the studio the project's address and **publishable** key when building it: `VITE_SUPABASE_URL`, `VITE_SUPABASE_KEY`, and `VITE_SUPABASE_GOOGLE=true` when Google is set up. Or write them into [config.ts](../src/online/config.ts). Both are public. Never put a secret key, service role key or password in the app.
8. Create and verify your own account in Authentication, then run this once in SQL Editor with your address and handle:

```sql
insert into public.passes(email) values ('owner@example.com');
insert into public.profiles(id,handle,name,admin)
select id,'owner','Studio owner',true from auth.users
where lower(email)='owner@example.com' and email_confirmed_at is not null;
```

## Who may come in

- An account alone opens nothing. The studio lets in addresses listed in `passes`, and addresses that an **admin** invited to a song or band by email. Accepting an admin's invitation adds the address to `passes`.
- Everyone else can invite people who are in already: by handle, by address, or with a link. An address that isn't in is refused, and the message names the admin to ask. Nobody can invite themselves.
- Nothing mails invitations. The Share window shows a link to send. It only works for the invited address.
- A link without an address lets in one person within 7 days, who has to be in the studio already. Invitations to a handle or an address wait 30 days.
- To shut someone out of the whole studio, delete their address from `passes`. That also deletes the invitations to and from them and takes them out of other people's songs and bands. Their own songs stay stored, closed to them, and are there again if they get a new pass. What they have published stays public until you delete it.
- People who are in can see each other's profiles. Without an account one can only look up a profile by its exact handle. Pictures and published mixes are public. Songs, messages and sounds are not.

## How it works

- `src/share` merges edits and knows nothing about the server. `src/online` talks to the server. `src/ui/online` holds the screens and ties both to the open song (`room.ts`).
- The database puts edits in order, checks roles and refuses edits over 1 MB. Notifications carry no song data: clients fetch what they miss under their present rights.
- A song has one id in the browser and another online. The browser remembers which belong together, the messages and unsent edits in the IndexedDB `openlab-online`, so a closed tab loses nothing. When the server refuses an edit, the song as you had it is offered or kept as a copy.
- New people start from the newest version that the **owner** saved, plus every edit after it, and those edits are never thrown away. The owner's app saves one by itself every 200 edits. Editors can save named versions to go back to, which changes nothing about where others start. The owner can delete versions.
- Whoever opens a song checks it, and each edit, before using it: an edit that would damage the song, change which song it is or keep the drawing busy forever is skipped whole.
- The same song in two tabs counts as two people. Edits that never went out are taken over by one tab only.
- Who is here, their selection and playhead go through the database, which adds the person and the name. Browsers can't send on a song's channel themselves.
- Sounds go up as they are, WAVs packed without loss, in parts of 8 MiB. An interrupted upload goes on when the song is open again.
- Publishing makes an MP3 of the mix. With copies allowed, invited people can also open the song as it was at that moment. Taking it back can't recall copies someone already has.

## Limits

The [Free plan](https://supabase.com/pricing) includes a 500 MB database, 1 GB of files and 5 GB of traffic a month. Supabase [may pause projects](https://supabase.com/docs/guides/platform/going-into-prod) that are hardly used. The optional scheduled health check runs only when the GitHub Actions variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are set. Every song keeps a full copy on the computers that opened it; never rely on the server as the only one.

| What | At most |
| --- | --- |
| Sounds of everybody together | 1 GB (1,000,000,000 bytes) |
| Sounds sent by one person | 300 MB; admins only share the total |
| Unfinished uploads | 20 a person; after a day without progress they are given up. Until then each counts as full 8 MiB parts |
| Songs | 100 a person |
| A song without its sounds | 5 MB |
| One edit | 1 MB |
| Named versions | 30 for each person and song |
| Messages | 2,000 characters, 60 a minute for each person |

The first two are in a table. To change them, run this in SQL Editor:

```sql
update studio.limits set total_bytes = 5000000000, person_bytes = 1000000000;
```

Nothing limits how many edits someone makes, so a person you let in could fill the 500 MB database on purpose. Parts of uploads that were given up are deleted by the browser of whoever began them; if that person never comes back, delete them in the dashboard.

Someone who was removed can't read or change the song, its messages or its sounds from that moment on. If they had it open, their notification channel can go on until their sign-in is renewed, **one hour at most** with Supabase's default. Until then they can see who is there, with selections and playheads, and that something was edited, but not what. To make this shorter, lower the access token expiry time in the dashboard's JWT settings.

## Who may do what

Everything is refused unless it is listed here; `test/online-rules.test.ts` checks the functions against this list. "In" means a verified address with a pass, or one an admin has invited. "Reader" is everyone in a song: its owner, editors, listeners and its band. "Editor" is all of them except listeners.

Tables. All have row level security. Those in `studio` (`limits`, `files`, `receipts`, `told`) can't be reached from outside.

| Table | Read | Write directly |
| --- | --- | --- |
| `passes` | admins | admins add and delete |
| `profiles` | whoever is in, without the admin mark | one's own, without the admin mark |
| `bands` | its members | its admins rename it |
| `band_members` | its members | its admins remove members who aren't admins |
| `songs` | readers | nobody |
| `members` | readers | the owner removes anyone, everyone themselves |
| `versions`, `sounds` | readers | nobody |
| `messages` | readers | readers add their own |
| `invites`, `batches` | nobody | nobody |

Storage and notifications:

| Policy | Who |
| --- | --- |
| `read_part` | readers of a song with this sound; anyone when it is a published mix; whoever has to delete it |
| `add_part` | who reserved the sound, while it is unfinished and they are an editor |
| `delete_part` | whoever has to clean it up |
| `my_picture` | one's own picture; the bucket can be read by anyone |
| `song_channel` | readers listen; nobody sends |

Functions:

| Function | Who |
| --- | --- |
| `published`, `find_profile`, `read_sound` | anyone; `read_sound` follows `read_part` |
| `whoami`, `my_invites`, `delete_account` | everyone signed in, about themselves |
| `make_band`, `new_song`, `my_songs`, `room`, `unused_sounds` | whoever is in |
| `copy_song` | whoever is in, when the owner allows copies |
| `accept_invite` | whoever is in and was invited, or has the link |
| `end_invite` | whoever was invited, or may invite there |
| `invite`, `sent_invites` | the song's owner, the band's admins |
| `catch_up`, `song_people`, `song_sounds`, `tell` | readers; `tell` at most 40 times in 10 seconds |
| `send_batch`, `save_version`, `reserve_sound` | editors; only the owner saves versions without a name |
| `finish_sound` | the editor who reserved it |
| `set_role`, `set_band`, `publish`, `delete_song`, `delete_version` | the owner |
| `leave_band` | its members |

The policies use the helpers `studio.active`, `admin`, `in_band`, `owns`, `can_read` and `part`. They only answer yes or no about the person who asks. All other functions in `studio` can only be called by the database itself.
