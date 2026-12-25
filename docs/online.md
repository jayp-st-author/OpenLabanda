# Online songs

Two or more people can work on the same song at the same time: they see each other's edits, selections and playheads, chat beside the song, and go on without a connection. Everything online is optional. Without the settings below the studio shows no online control and never loads the code for it.

Three services do the work, each on its free plan:

| Service | Job |
| --- | --- |
| [Firebase](https://firebase.google.com) | Accounts, and a Realtime Database with songs, edits, messages and who is here |
| [Vercel](https://vercel.com) | "The doorman", one small function in [`doorman/`](../doorman/api/index.ts). It alone decides who may do what, and hands out links to sounds |
| [Backblaze B2](https://www.backblaze.com/cloud-storage) | The sounds, in one private bucket |

The app itself stays on GitHub Pages.

## Setting it up

Do the steps in this order. You collect eight values for Vercel and six for the app. **Four of them are secret or private** and go into Vercel and nowhere else: not into the app, the repository, a chat or an issue.

In the examples the studio is at `https://example.github.io/studio/`. Its *origin* is only the first part, `https://example.github.io`.

### 1. Firebase

1. In the [Firebase console](https://console.firebase.google.com) create a project. Google Analytics isn't needed. Stay on the **Spark** plan and don't add a card.
2. Open **Authentication** and press **Get started**. Under **Sign-in method** turn on **Email/Password**. Leave **Email link** below it off: the studio doesn't use it, because the free plan sends only five of those mails a day. Turn on **Google** too if you want it, and choose your address as the support email.
3. In Authentication under **Settings → Authorized domains** add the domain of the studio, here `example.github.io`. Under **Settings → Password policy** ask for at least 8 characters.
4. Open **Realtime Database** (not Firestore), press **Create Database**, choose a place near you and start in **locked mode**.
5. In its **Rules** tab replace everything with the content of [`firebase/database.rules.json`](../firebase/database.rules.json) and press **Publish**. Do this again whenever that file changes. **Without these rules nothing is protected.**
6. Copy the address above the data, such as `https://example-default-rtdb.firebaseio.com`. That is the *database address*.
7. In **Project settings → General → Your apps** add a **Web app**, without Firebase Hosting. From the code it shows, note `apiKey`, `authDomain` and `projectId`. They are public.
8. In **Project settings → Service accounts** press **Generate new private key**. A file is downloaded. **It is secret: whoever has it can read and change everything.** You need it once, in step 3.

### 2. Backblaze B2

1. Make an account with B2 Cloud Storage, and **don't add a credit card**. In **Buckets** press **Create a Bucket**, give it a name nobody else has, and keep the files **Private**.
2. Note the bucket's name and its **Endpoint**, such as `s3.eu-central-003.backblazeb2.com`.
3. In the bucket's **Lifecycle Settings** choose **Keep all versions of the file (default)**, and add no rule of your own. **Backblaze must never delete anything by itself.** A song points to one exact version of each file, and that isn't always the newest: a lifecycle rule would delete it one day, and the sound would be gone. Only the doorman deletes. The bucket has to be new and empty, and only for this studio.
4. In **Application Keys** press **Add a New Application Key**. Allow access to only this bucket, with **Read and Write**, and leave the prefix and the duration empty. Note **keyID** and **applicationKey**. The second is secret and shown only this once. The master key at the top of that page doesn't work here.
5. **Required: set the caps.** In **Caps & Alerts** press **Edit Caps**, take away every **No Cap**, enter `0` dollars everywhere and press **Update Caps**. It can take ten minutes. **This is the only hard stop.** The doorman stops at 9.5 GB, but it counts what it knows of: a link to send a sound works for ten minutes, and whoever uses it more than once stores more than was counted until the doorman notices. Only Backblaze itself can refuse that. Look at this page again afterwards: if it doesn't take `0`, or still shows **No Cap** somewhere, don't invite anyone yet. What is free stays free, and if a day's free downloads are used up, sounds come again the next day.
6. The bucket has to allow the studio's page to send and get files. This needs the [Backblaze command line tool](https://www.backblaze.com/docs/cloud-storage-command-line-tools), once. Put this into a file `cors.json`, with the origin of your studio, without a path and without a slash at the end:

   ```json
   [
     {
       "corsRuleName": "studio",
       "allowedOrigins": ["https://example.github.io"],
       "allowedOperations": ["s3_put", "s3_get"],
       "allowedHeaders": ["content-type", "range"],
       "exposeHeaders": [],
       "maxAgeSeconds": 3600
     }
   ]
   ```

   Then, in the folder with that file, in Windows PowerShell:

   ```powershell
   b2 account authorize
   $rules = (Get-Content cors.json -Raw) -replace '\s', '' -replace '"', '\"'
   b2 bucket update --cors-rules $rules YOUR-BUCKET allPrivate
   ```

   On a Mac or Linux the last two lines are `b2 bucket update --cors-rules "$(cat cors.json)" YOUR-BUCKET allPrivate`.

   The first command asks for a key that may change buckets: use the master key for this moment, and `b2 account clear` afterwards. The choices in the bucket's own **CORS Rules** screen overwrite this rule, so leave them alone.

### 3. Vercel

1. Sign in to [Vercel](https://vercel.com) with GitHub, on the **Hobby** plan. Create a new **Project** and import the repository of the studio.
2. Beside **Root Directory** press **Edit** and choose `doorman`. As **Framework Preset** take **Other**. There is nothing to build.
3. Under **Environment Variables** add these eight. The name has to be exactly the one on the left.

   | Name | Value | Secret |
   | --- | --- | --- |
   | `FIREBASE_SERVICE_ACCOUNT` | The whole content of the file from step 1.8. Open it in a text editor, select all, copy | **yes** |
   | `FIREBASE_DATABASE_URL` | The database address from step 1.6 | no |
   | `B2_KEY_ID` | keyID from step 2.4 | **keep private** |
   | `B2_KEY` | applicationKey from step 2.4 | **yes** |
   | `B2_BUCKET` | The bucket's name | no |
   | `B2_ENDPOINT` | The bucket's endpoint | no |
   | `OWNER_EMAIL` | Your own address, with which you will sign in. It makes you the first admin | **keep private** |
   | `ALLOWED_ORIGINS` | The origin of the studio, here `https://example.github.io`. More than one: with a comma between them | no |

4. Press **Deploy**. When you change a value later, press **Redeploy** too, or nothing happens.
5. Open the project's address with `/api` at the end, such as `https://example-doorman.vercel.app/api`. It should say `{"doorman":"here","missing":[]}`. Names in `missing` still need a value. This address is the *doorman address*.
6. Now delete the key file from step 1.8 from your computer, also from the recycle bin. If it ever gets out, delete the key in the [Google Cloud console](https://console.cloud.google.com/iam-admin/serviceaccounts) and make a new one.

### 4. The app

Make a file `.env.production` beside `package.json`. All of this is public, so it can be in the repository:

```sh
VITE_FIREBASE_API_KEY=apiKey from step 1.7
VITE_FIREBASE_AUTH_DOMAIN=authDomain from step 1.7
VITE_FIREBASE_PROJECT_ID=projectId from step 1.7
VITE_FIREBASE_DATABASE_URL=the database address
VITE_DOORMAN_URL=the doorman address, with /api
VITE_GOOGLE=true
```

Leave out the last line if Google isn't turned on. The next build has the online studio in it. To switch it off, delete the file and build again: songs on people's computers stay.

GitHub may warn about the Firebase key. It only says which project is meant and [isn't a secret](https://firebase.google.com/docs/projects/api-keys). What people may do is decided by the rules and the doorman.

### 5. Trying it

1. Open the studio, sign in with the address in `OWNER_EMAIL`, and open the link in the mail if you made a password.
2. Put a song with a recording online. If that fails at once, look at the Backblaze values in step 3.3: with the first song the doorman leaves its mark in the bucket. If only the sounds don't go up, look at step 2.6.
3. Invite a second address of your own and open the link in another browser. Change something on both sides.

## Who may come in

- An account alone opens nothing. A verified address needs a *pass*. `OWNER_EMAIL` always has one and is the first admin. Everyone else gets one by accepting an invitation that an **admin** sent to their address.
- Nothing mails invitations. The Share window shows a link to send. One made for an address works only for that address, for 30 days. One without an address lets in one person who has a pass, within 7 days.
- Only a fingerprint (SHA-256) of an invitation's code is stored, so nobody can read a working link out of the database.
- Everyone who invites gets the same answer for every address, so nobody can find out this way who has an account or a pass. An invitation from someone who isn't an admin can be sent to anyone, but it lets nobody new into the studio.
- A link only lets in someone who isn't in the song. It never changes what a member may do. Someone who is in already and accepts an invitation to their address gets its role if that allows more. Either way the invitation is used up.
- When the owner removes someone or changes their role, open invitations to that person's address end. A link has no address, so nobody can tell who has it. Someone who was removed could come back with one, and so could someone who may only listen now, by leaving the song first. So when the owner removes someone or lets them only listen, the studio says how many links still work. The owner can take them back in the Share window.
- To let someone in by hand, add their address under `passes` in the database, with commas instead of points. For another admin, set `admin` to `true` below it.
- Closing the owner's pass isn't possible while the address is in `OWNER_EMAIL`.

## Who may do what

Everything is refused unless it is listed here. Everyone in the list has a verified address and a pass.

| | Owner | Editor | Listener | Anyone else |
| --- | --- | --- | --- | --- |
| Open the song, its messages and sounds, see who is here | yes | yes | yes | no |
| Write messages, show where they are | yes | yes | yes | no |
| Edit, add sounds, rename, save a named version | yes | yes | no | no |
| Invite, take back an invitation, change roles, remove people | yes | no | no | no |
| Delete versions, take the song offline | yes | no | no | no |
| Leave | takes it offline instead | yes | yes | |

The browser writes edits, messages, presence and versions straight into the database, where the rules check each one. All else goes through the doorman, the only one who can write these places:

| Place | What is in it | Who reads it |
| --- | --- | --- |
| `songs/<song>` | title, owner | people in the song |
| `members/<song>/<person>` | role, name | people in the song |
| `sounds/<song>/<sound>` | which file, how large, whether it is all there | people in the song |
| `mine/<person>/<song>` | role, for the list of one's songs | that person |
| `edits/<song>` | `last` number, `list/<number>`, and how far each `clients/<client>` is | people in the song |
| `saves/<song>` | versions, and in `base` where new people start | people in the song |
| `messages/<song>`, `here/<song>` | chat; who has it open | people in the song |
| `passes`, `people`, `invites`, `files`, `store`, `look`, `bucket` | who is let in, names and addresses, invitations, stored files, how full it is, how far the search for leftovers is, which bucket belongs to it | only the doorman |

`edits`, `saves`, `messages` and `here` are the ones browsers write into as well. `test/online/rules.emulator.ts` and `test/doorman.test.ts` attack all of this as strangers, listeners, removed people and with forged sign-ins.

## How it works

- `src/share` merges edits and knows nothing about the server. `src/online` talks to the services. `src/ui/online` holds the screens and ties both to the open song (`room.ts`).
- **Order.** Every edit gets the next number of its song. The rules only take `last + 1`, never change an old edit, and take each edit of a client once. When two people want the same number, the slower one is refused, sees why and takes the next.
- Song content is stored as text. Whoever opens a song checks it, and each edit, before using it: an edit that would damage the song, change which song it is or keep the drawing busy forever is skipped whole.
- A song has one id in the browser and another online. The browser remembers which belong together, the messages and unsent edits in the IndexedDB `openlab-online`, so a closed tab loses nothing. When the rules refuse an edit for good, the song as you had it is offered or kept as a copy.
- New people start from the newest version that the **owner** saved, plus every edit after it. The owner's app saves one by itself every 200 edits and keeps the newest 20 of those. Editors can save named versions to go back to, which changes nothing about where others start.
- The same song in two tabs counts as two people. Edits that never went out are taken over by one tab only.
- **Sounds** never pass through the doorman, because Vercel takes only small requests. The app asks for room, the doorman checks the role and the space, and answers with a link that takes one file of exactly that size for ten minutes. WAVs are packed without loss. Files above 16 MB go in parts, and an upload that broke off goes on at the next part. Others hear of a sound when all of it is there.
- **A sound that doesn't get through** is tried four times, with longer and longer waits, and then given up until someone presses **Try again** or opens the song anew. The studio names it from the first time on. A sound that the song plays but that nobody has online, or not all of it, is named too. The app looks once a minute whether it has come.
- Whoever sends the same sound again, in another of the same owner's songs, takes no new room. Every computer keeps the sounds it has, and never gets one twice.
- Deleting a song deletes its sounds, unless another song uses them. A file is deleted, and counts until then, only an hour after the last link to send it ran out: Backblaze looks at the time when an upload begins, so a slow one may arrive later than that.
- **Leftovers.** Backblaze keeps every version of a file. The doorman counts all versions it finds when a sound is finished, and clears away the extra ones, a few with each new sound that anyone sends. In the same way it looks through the bucket, page by page. There it deletes objects older than a day that no file in the database belongs to, and versions of finished sounds that are older than an hour and aren't the ones the database names.
- **Which bucket belongs to which database.** With the wrong database, every sound would look like a leftover. So before the first song, while the bucket is empty and the database knows no files, the doorman makes up an id. It writes it into the database under `bucket`, and leaves an empty object `studio/<id>` in the bucket. It looks for leftovers only while both are there and equal. If not, Vercel's log says so, and all else goes on.
- A link can't be made to work only once: Backblaze's [Put Object](https://www.backblaze.com/apidocs/s3-put-object) doesn't list `If-None-Match` among the headers it takes. That is why parts are small and the caps matter.

## Limits

| What | At most |
| --- | --- |
| Sounds of everybody together | 9.5 GB (9,500,000,000 bytes), so that leftovers fit below Backblaze's 10 GB. Then the app says so, and songs go on without sending new sounds |
| One sound | 1 GB |
| Songs | 100 a person |
| Invitations without an answer | 50 a song |
| A song without its sounds | 5 MB |
| One edit | 1 MB |
| A message | 2,000 characters. The newest 500 are shown |
| Tabs of one person that the others see in a song | 4 |
| Versions that saved themselves | 20 a song. Those with a name stay until the owner deletes them |

What the free plans allow, as of December 2026:

| Service | Limit | What happens then |
| --- | --- | --- |
| [Realtime Database](https://firebase.google.com/docs/database/usage/limits) | 100 open lines at once. The app has one for each tab with an online song | Others wait for a free line and work offline meanwhile |
| | 1 GB stored, 10 GB downloaded a month | The database stops until there is room, or the next month |
| [Mails](https://firebase.google.com/docs/auth/limits) | 150 password resets and 1,000 confirmations a day | The app says to try later |
| Backblaze | 10 GB stored, and downloads of up to three times that a month | The caps from step 2.5 stop it |
| Vercel | About 4.5 MB for one request | Sounds don't go through it |

Nothing limits how many edits, messages or named versions someone makes, so a person you let in could fill the database on purpose. Old edits aren't cleared away yet. Every song keeps a full copy on the computers that opened it; never rely on the server as the only one.

Someone who was removed can't read, write or get links from that moment on, also with a sign-in that is still valid. A link to a sound that they got before works for up to ten minutes more.

## Moving to another database

One bucket belongs to one database. Never let two databases use the same bucket at the same time, and never delete `studio/<id>` from the bucket.

**Taking everything along:**

1. In Vercel, empty `ALLOWED_ORIGINS` and press **Redeploy**, so that nobody can send sounds meanwhile.
2. In the old database open the menu above the data and choose **Export JSON**. In the new one choose **Import JSON** with that file, at the very top. The id under `bucket` comes along, so the doorman goes on as before. Always take the whole and newest export: a day later, sounds that the new database doesn't know are deleted.
3. Publish the rules in the new database (step 1.5). Enter its address in Vercel and in `.env.production`, put `ALLOWED_ORIGINS` back, redeploy and build the app.
4. If the new database is in another Firebase project, accounts don't come along by themselves, and people's numbers have to stay the same. Move them first, with [`firebase auth:export` and `auth:import`](https://firebase.google.com/docs/cli/auth). The import needs the values from **Password hash parameters** in the menu above the list of users; they are secret. The service account and the other values from step 1 are new too.

**Starting anew, with an empty database:** make a new, empty bucket as in step 2, and enter its name and key in Vercel. Delete the old bucket when nobody needs its sounds any more. With the old bucket the studio would work, but the doorman wouldn't look for leftovers, and the old sounds would take room without being counted.

## Still by hand

There is no screen yet for these two. Both are done in the [Firebase console](https://console.firebase.google.com), under **Realtime Database → Data** unless it says otherwise.

**Taking back a pass**, so that someone is out of the whole studio:

1. Under `invites`, look for entries whose `mail` is their address, and delete them. One that says `opens: true` would let them in again.
2. Under `passes`, delete their address. There it has commas instead of points. From that moment they can't read or change any song, their own included. A link to a sound that they already have works for up to ten minutes more.
3. Their songs stay, and the people in them can go on.

**Deleting an account:**

1. Ask the person to open the studio, press **Stop sharing** for each of their own songs and **Leave song** for all others. This deletes the sounds too. If that worked for every song, go on with step 4.
2. Otherwise find their number in **Authentication → Users**, under **User UID**, and look at `mine/<their number>`. For each song that says `owner`, make yourself the owner: write your own number at `songs/<song>/owner`, add `members/<song>/<your number>` with `role: "owner"` and `name`, add `mine/<your number>/<song>` with the value `"owner"`, and delete `members/<song>/<their number>`. Then press **Stop sharing** in the studio, or keep the song. Never delete a song in the console: its sounds would stay and go on counting.
3. For each song that says anything else, delete `members/<song>/<their number>`.
4. Take back the pass as above. Then delete `mine/<their number>` and `people/<their number>`.
5. In **Authentication → Users** delete the account. Do this last.
6. Messages they wrote stay in the songs of others, with their name. To remove those too, delete the entries under `messages/<song>` whose `by` is their number.

## Tests

`npm test` checks the doorman and the screens without a network. The rules and the whole story with two people need the Firebase emulators, which run on your computer. The test script pins Firebase tools 16.0.1, which needs Java 21 or newer. Android Studio's bundled Java works; on this computer it is Java 25 at `C:\Program Files\Android\Android Studio\jbr`:

```sh
JAVA_HOME="/path/to/java-21-or-newer" npm run test:online
# Windows, Git Bash, with Android Studio installed:
JAVA_HOME="C:\Program Files\Android\Android Studio\jbr" npm run test:online
```

It starts the emulators, runs `test/online/*.emulator.ts` with the real doorman and a stand-in for the bucket that checks every signature, and prints how long an edit takes and how much was stored and downloaded. No account is needed, and nothing leaves the computer except the download of the emulators.

The doorman accepts the emulator's unsigned sign-ins only with the setting `ACCEPT_TEST_TOKENS=yes`, and never on Vercel. Don't set it there anyway.
