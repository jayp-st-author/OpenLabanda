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
3. In **Authentication → URL Configuration** set the site URL to the address of your studio, with the trailing slash, and allow it as a redirect URL. Do the same for a local address you develop with.
4. Leave email verification on. The [default email sender](https://supabase.com/docs/guides/auth/auth-smtp) only delivers to members of the project's team and only a few mails an hour. For anyone else set up a free SMTP sender, or use Google.
5. For [Google sign-in](https://supabase.com/docs/guides/auth/social-login/auth-google) make a Web application OAuth client in Google Cloud with Supabase's callback as the redirect address, and enter its id and secret in the Google provider settings.
6. Give the studio the project's address and **publishable** key when building it: `VITE_SUPABASE_URL`, `VITE_SUPABASE_KEY`, and `VITE_SUPABASE_GOOGLE=true` when Google is set up. Or write them into [config.ts](../src/online/config.ts). Both are public. Never put a secret key, service role key or password in the app.
7. Create and verify your own account in Authentication, then run this once in SQL Editor with your address and handle:

```sql
insert into public.passes(email) values ('owner@example.com');
insert into public.profiles(id,handle,name,admin)
select id,'owner','Studio owner',true from auth.users
where lower(email)='owner@example.com' and email_confirmed_at is not null;
```

## Who may come in

- An account alone opens nothing. The studio lets in addresses listed in `passes`, and addresses that someone invited to a song or band **by email**. Accepting such an invitation adds the address to `passes`.
- Nothing mails invitations. The Share window shows a link to send. It only works for the invited address.
- A link without an address lets in one person within 7 days, who has to be in the studio already. Invitations to a handle or an address wait 30 days.
- To shut someone out of the whole studio, remove the address from `passes`.
- Handles, names, pictures, texts about people and published mixes are public. Songs, messages and sounds are not.

## How it works

- `src/share` merges edits and knows nothing about the server. `src/online` talks to the server. `src/ui/online` holds the screens and ties both to the open song (`room.ts`).
- The database puts edits in order, checks roles and refuses edits over 1 MB. Notifications carry no song data: clients fetch what they miss under their present rights.
- A song has one id in the browser and another online. The browser remembers which belong together, the messages and unsent edits in the IndexedDB `openlab-online`, so a closed tab loses nothing. When the server refuses an edit, the song as you had it is offered or kept as a copy.
- Sounds go up as they are, WAVs packed without loss, in parts of 8 MiB. An interrupted upload goes on when the song is open again.
- Publishing makes an MP3 of the mix. With copies allowed, invited people can also open the song as it was at that moment. Taking it back can't recall copies someone already has.

## Limits

The [Free plan](https://supabase.com/pricing) includes a 500 MB database, 1 GB of files and 5 GB of traffic a month. Songs may use 1,000,000,000 bytes together, for all people. Supabase [may pause projects](https://supabase.com/docs/guides/platform/going-into-prod) that are hardly used. The optional scheduled health check runs only when the GitHub Actions variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are set. Every song keeps a full copy on the computers that opened it; never rely on the server as the only one.

Someone who was removed can no longer read or change the song at once, but a notification channel that is already open may last until their sign-in is renewed. It carries who is present, never the song.
