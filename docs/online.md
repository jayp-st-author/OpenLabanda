# Optional online songs

This is a developer preview. The database and TypeScript client are tested locally. The studio still opens local songs only. Changing the configuration enables the client library for integration work. It does not add a sign-in screen or upload any existing songs.

## Setting it up

1. Create an empty **Free** project in the [Supabase dashboard](https://supabase.com/dashboard). Keep its database password in a password manager. Use a separate project for testing. These migrations create new tables, policies and buckets.
2. In **SQL Editor**, open a new query. Paste and run [001_studio.sql](../supabase/migrations/001_studio.sql), then do the same with [002_sounds.sql](../supabase/migrations/002_sounds.sql). Run each once. Keep the `studio` schema out of the exposed schemas. The Data API must serve `public`. Under Realtime settings disable public channels. See [private channels](https://supabase.com/docs/guides/realtime/authorization) and [storage policies](https://supabase.com/docs/guides/storage/security/access-control).
3. In **Authentication → URL Configuration** set the site URL to `https://jayp-st-author.github.io/openlab-studio/`. Allow that exact redirect URL and the local Vite address you use for development, including the trailing slash. For a fork, use its own address.
4. Leave email verification enabled. The [default email sender](https://supabase.com/docs/guides/auth/auth-smtp) only delivers to project team members and is currently limited to two messages per hour. For other addresses configure a free SMTP sender or use Google. A studio invitation does not grant dashboard access.
5. For [Google sign-in](https://supabase.com/docs/guides/auth/social-login/auth-google), copy the callback URL from the Google provider in Supabase Authentication. In Google Cloud, set up the consent screen, add test users if needed and create a Web application OAuth client. Add the site origin and development origin as JavaScript origins. Use the Supabase callback as the authorized redirect URI. Put the client ID and client secret in the Supabase Google provider settings and enable it.
6. Copy the project URL and **publishable** key from the project Connect dialog to `url` and `key` in [config.ts](../src/online/config.ts). Never put a secret key, service role key, database password or Google client secret in the app.
7. In Authentication, create and verify the first user. Replace the example address and handle below. Run this once in SQL Editor for that account.

```sql
insert into public.passes(email) values ('owner@example.com');
insert into public.profiles(id,handle,name,admin)
select id,'owner','Studio owner',true from auth.users
where lower(email)='owner@example.com' and email_confirmed_at is not null;
```

8. Add each guest's verified email in lowercase to `passes`. They can create a profile after signing in. A song owner can invite them by handle or send a single-use invitation valid for seven days. Remove an email from `passes` to revoke studio access. Profile names, handles, pictures, biographies and published mixes are public.

## How to connect the interface

- Check `onlineAvailable` before offering online actions. Call `google`, `emailLink` or `register` and `signIn` from `auth.ts`. Use `watchPerson` and `signOut` for session changes.
- `putOnline` takes a project and a function to read local files. It uploads every available project asset, which can include unused takes. Use a project copy with unwanted material removed before sharing. The online song ID is separate from the local project ID. Never overwrite a local project by importing a remote ID.
- `openSong` returns the latest project and edit number. Use `sounds` to map its asset IDs to private file IDs and `download` to retrieve the audio. WAVs use the browser's lossless gzip stream when it saves space. Each upload uses 8 MiB parts. Call `upload` again with the same song, asset and file to resume. Existing parts are compared before continuing.
- `goLive` returns a shared song, the people present and a close function. Feed local changes into `song.edit`, including renames. Send incoming edits to the store's `receive`. Mark an asset uploaded only after `upload` resolves. Offer the returned local project as a separate copy on refusal. Offline edits queue in memory while the tab stays open. Save before closing. Refresh chat from `messages` on notifications.
- `saveVersion` takes a confirmed snapshot. Before publishing, save that version, then call `publish` with a compressed mix. Public listeners hear that mix. If copying is allowed, invited users can copy the published project and its associated sounds. Later edits stay private until republished. Unpublishing cannot recall files or copies already obtained.
- The database orders edits, checks roles and rejects changes over 1 MB. Clients validate the resulting project. A notification carries no song data. Clients fetch any missing edits or a newer version. Private channels can retain cached authorization until the next token refresh, so use presence only for display. See [Realtime authorization](https://supabase.com/docs/guides/realtime/authorization).

## Limits and checks

The [Free plan](https://supabase.com/pricing) includes a 500 MB database, 1 GB file storage, 50 MB per file and 5 GB egress. Reservations limit song audio to 1,000,000,000 bytes across all users. Pictures and other project storage also consume quota. Watch the dashboard. Remove abandoned songs and retry `cleanup()` after a failed storage deletion. Never rely on this service as the only copy.

Supabase [may pause low-activity projects](https://supabase.com/docs/guides/platform/going-into-prod). The optional scheduled health check runs only when GitHub Actions variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are set. A successful check does not guarantee uninterrupted service.

Run `npm test -- test/online --maxWorkers 2` with Node 22 or newer. PGlite executes both migrations. Local stand-ins supply Supabase's Auth, Storage and Realtime schemas. Before enabling this for users, verify OAuth redirects, email delivery, storage uploads and deletion, private channel access and reconnection on a real test project with two accounts.
