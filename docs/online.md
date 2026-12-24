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
2. Open **Authentication** and press **Get started**. Under **Sign-in method** turn on **Email/Password**, and in the same place **Email link (passwordless sign-in)**. Turn on **Google** too if you want it, and choose your address as the support email.
3. In Authentication under **Settings → Authorized domains** add the domain of the studio, here `example.github.io`. Under **Settings → Password policy** ask for at least 8 characters.
4. Open **Realtime Database** (not Firestore), press **Create Database**, choose a place near you and start in **locked mode**.
5. In its **Rules** tab replace everything with the content of [`firebase/database.rules.json`](../firebase/database.rules.json) and press **Publish**. Do this again whenever that file changes. **Without these rules nothing is protected.**
6. Copy the address above the data, such as `https://example-default-rtdb.firebaseio.com`. That is the *database address*.
7. In **Project settings → General → Your apps** add a **Web app**, without Firebase Hosting. From the code it shows, note `apiKey`, `authDomain` and `projectId`. They are public.
8. In **Project settings → Service accounts** press **Generate new private key**. A file is downloaded. **It is secret: whoever has it can read and change everything.** You need it once, in step 3.

### 2. Backblaze B2

1. Make an account with B2 Cloud Storage. In **Buckets** press **Create a Bucket**, give it a name nobody else has, and keep the files **Private**.
2. Note the bucket's name and its **Endpoint**, such as `s3.eu-central-003.backblazeb2.com`.
3. In the bucket's **Lifecycle Settings** choose **Keep prior versions for this number of days** and enter `30`. The doorman deletes files by itself; this only clears away what it missed. Don't choose "Keep only the last version": links to sounds point to one exact version.
4. In **Application Keys** press **Add a New Application Key**. Allow access to only this bucket, with **Read and Write**, and leave the prefix and the duration empty. Note **keyID** and **applicationKey**. The second is secret and shown only this once. The master key at the top of that page doesn't work here.
5. In **Caps & Alerts** press **Edit Caps**, take away every **No Cap** and enter `0` dollars, or the least it takes. What is free stays free; a cap ends what would cost money. If a day's free downloads are used up, sounds come again the next day.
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
2. Put a song with a recording online. If the sounds don't go up, look at step 2.6 first.
3. Invite a second address of your own and open the link in another browser. Change something on both sides.

## Who may come in

- An account alone opens nothing. A verified address needs a *pass*. `OWNER_EMAIL` always has one and is the first admin. Everyone else gets one by accepting an invitation that an **admin** sent to their address.
- People who aren't admins can invite whoever is in already. An address without a pass is refused, and the message says whom to ask.
- Nothing mails invitations. The Share window shows a link to send. One made for an address works only for that address, for 30 days. One without an address lets in one person who has a pass, within 7 days.
- Only a fingerprint (SHA-256) of an invitation's code is stored, so nobody can read a working link out of the database.
- To shut someone out of the whole studio, open the database in the Firebase console and delete their address under `passes` (points are written as commas). From that moment they can't read or change any song, their own included. To let someone in by hand, add their address there. For another admin, set `admin` to `true` below it.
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
| `passes`, `people`, `invites`, `files`, `store` | who is let in, names, invitations, stored files, how full it is | only the doorman |

`edits`, `saves`, `messages` and `here` are the ones browsers write into as well. `test/online/rules.emulator.ts` and `test/doorman.test.ts` attack all of this as strangers, listeners, removed people and with forged sign-ins.

## How it works

- `src/share` merges edits and knows nothing about the server. `src/online` talks to the services. `src/ui/online` holds the screens and ties both to the open song (`room.ts`).
- **Order.** Every edit gets the next number of its song. The rules only take `last + 1`, never change an old edit, and take each edit of a client once. When two people want the same number, the slower one is refused, sees why and takes the next.
- Song content is stored as text. Whoever opens a song checks it, and each edit, before using it: an edit that would damage the song, change which song it is or keep the drawing busy forever is skipped whole.
- A song has one id in the browser and another online. The browser remembers which belong together, the messages and unsent edits in the IndexedDB `openlab-online`, so a closed tab loses nothing. When the rules refuse an edit for good, the song as you had it is offered or kept as a copy.
- New people start from the newest version that the **owner** saved, plus every edit after it. The owner's app saves one by itself every 200 edits. Editors can save named versions to go back to, which changes nothing about where others start.
- The same song in two tabs counts as two people. Edits that never went out are taken over by one tab only.
- **Sounds** never pass through the doorman, because Vercel takes only small requests. The app asks for room, the doorman checks the role and the space, and answers with a link that takes one file of exactly that size for ten minutes. WAVs are packed without loss. Files above 100 MB go in parts, and an upload that broke off goes on at the next part. Others hear of a sound when all of it is there.
- Whoever sends the same sound again, in another of the same owner's songs, takes no new room. Every computer keeps the sounds it has, and never gets one twice.
- Deleting a song deletes its sounds, unless another song uses them. A file waits until the last link to send it has run out.

## Limits

| What | At most |
| --- | --- |
| Sounds of everybody together | 10 GB (10,000,000,000 bytes). Then the app says so, and songs go on without sending new sounds |
| One sound | 1 GB |
| Songs | 100 a person |
| Invitations without an answer | 50 a song |
| A song without its sounds | 5 MB |
| One edit | 1 MB |
| A message | 2,000 characters |

What the free plans allow, as of December 2026:

| Service | Limit | What happens then |
| --- | --- | --- |
| [Realtime Database](https://firebase.google.com/docs/database/usage/limits) | 100 open lines at once. The app has one for each tab with an online song | Others wait for a free line and work offline meanwhile |
| | 1 GB stored, 10 GB downloaded a month | The database stops until there is room, or the next month |
| [Sign-in mails](https://firebase.google.com/docs/auth/limits) | 5 sign-in links, 150 password resets and 1,000 confirmations a day | The app says to try later, or to use a password or Google |
| Backblaze | 10 GB stored, and downloads of up to three times that a month | The caps from step 2.5 stop it until the next day |
| Vercel | About 4.5 MB for one request | Sounds don't go through it |

Nothing limits how many edits or messages someone makes, so a person you let in could fill the database on purpose. Old edits aren't cleared away yet. Every song keeps a full copy on the computers that opened it; never rely on the server as the only one.

Someone who was removed can't read, write or get links from that moment on, also with a sign-in that is still valid. A link to a sound that they got before works for up to ten minutes more.

## Tests

`npm test` checks the doorman and the screens without a network. The rules and the whole story with two people need the Firebase emulators, which run on your computer and need Java 21 or newer:

```sh
JAVA_HOME="/path/to/java-21" npm run test:online
```

It starts the emulators, runs `test/online/*.emulator.ts` with the real doorman and a stand-in for the bucket that checks every signature, and prints how long an edit takes and how much was stored and downloaded. No account is needed, and nothing leaves the computer except the download of the emulators.

The doorman accepts the emulator's unsigned sign-ins only with the setting `ACCEPT_TEST_TOKENS=yes`, and never on Vercel. Don't set it there anyway.
