# Online songs

Two or more people can work on the same song at the same time: they see each other's edits, selections and playheads, chat beside the song, and go on without a connection. People can also form bands that share songs, put a finished mix on their profile, and let others open their own copy of it. Their own sound files can follow them to their other devices. Everything online is optional. Without the settings below the studio shows no online control and never loads the code for it.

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
5. In its **Rules** tab replace everything with the content of [`firebase/database.rules.json`](../firebase/database.rules.json) and press **Publish**. Do this again whenever that file changes, and **before** the new doorman is deployed: it looks things up through indexes that are named in the rules, and is refused without them. **Without these rules nothing is protected.**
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

   Bands, profiles, published songs, copies and own sounds need no further value here, and nothing more at Backblaze.

   Two more are possible, and neither is secret. Both are in GB, with a point and not a comma, and at least `1`. Missing, or anything else, they are what the table says:

   | Name | Value | Without it |
   | --- | --- | --- |
   | `STORE_GB` | How much all sounds of everybody together may take. Above 10 it only helps when you pay Backblaze for more and raise the storage cap from step 2.5 too. Stay about 5 % below that cap. Songs that go online by themselves fill at most 80 % of it | `9.5` |
   | `DAY_GB` | How much may be sent in a day (UTC) before songs that go online by themselves wait for the next one | `9` |

4. Press **Deploy**. When you change a value later, press **Redeploy** too, or nothing happens.
5. Open the project's address with `/api` at the end, such as `https://example-doorman.vercel.app/api`. It should say `{"doorman":"here","missing":[],"rules":"current"}`. Names in `missing` still need a value, and if `rules` says `old`, publish the rules again (step 1.5). This address is the *doorman address*.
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
4. Press **Publish** in the Share window, and open the link it shows in the other browser.

## Who may come in

- An account alone opens nothing, not even a published song. A verified address needs a *pass*. `OWNER_EMAIL` always has one and is the first admin. Everyone else gets one by accepting an invitation that an **admin** sent to their address.
- Nothing mails invitations. The Share window shows a link to send. One made for an address works only for that address, for 30 days. One without an address lets in one person who has a pass, within 7 days.
- Someone who has chosen a username can also be invited by it, to a song or a band. The Share window says so if nobody has that username. That is the only thing anyone can find out by trying: there is no list of people and no search, and no address is ever shown. An invitation to a username never lets anyone new into the studio.
- Invitations to a band work like those to a song. Only its owner sends them.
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

**Bands**

| | Band's owner | Member | Anyone else |
| --- | --- | --- | --- |
| Open and edit all songs in the band, also those that came before them | yes | yes | no |
| See who is in it, read and write its chat | yes | yes | no |
| Move a song of their own in and out | yes | yes | no |
| Change name and picture, invite, remove people, delete the band | yes | no | no |
| Leave | deletes it instead | yes | |

- A song always stays with the person who owns it. Being the owner of a band gives no more rights over someone else's song than editing it.
- Whoever leaves takes their own songs along and loses the others at that moment, unless someone invited them to a song by name. Their name in the song's list says when they are there only through the band.
- The Library lists your bands on the left, on a phone at the top. A band's page has its own address, `#band/<id>`. The address opens nothing for people who aren't in the band.
- When a band is deleted, its chat goes and every song goes back to its owner with everything in it.

**Profiles, published songs and copies**

| | Whoever published it | Anyone with a pass | Anyone else |
| --- | --- | --- | --- |
| See a profile whose username they know | yes | yes | no |
| Open `#listen/<id>` and play the mix | yes | yes | no |
| Open their own copy | it is their song already | only while **Others may open their own copy** is on | no |
| Publish a newer version, change the words, take it down | yes | no | no |

- Only a song's owner can publish it. The page shows the names of everyone in the song at that moment.
- **Listening needs an account with a pass.** Opening the page to everyone wouldn't open anything else, but everybody's sounds share one free allowance for downloads. One link in a public place could use it up, and then nobody's songs would get their sounds until it is refilled.
- What is published is a mix of its own. Later changes in the song stay private until a newer version is published.
- A copy is made from the song as it was when it was last published with copies allowed, not from the song as it is now. It is a private song of whoever opened it, and says whose it was. It stays when the original is taken down or deleted.
- A copy of a song from BandLab doesn't say who worked on it there, nor what the import had to report. It does hold the song as it was when it came over, with takes that were removed since, because its sound depends on that. The Publish window says so.

**Reports**

- Anyone with a pass can report somebody else's published song on its page. Only the account in `OWNER_EMAIL` sees the reports, under **Your account**, and can open the song, take it down or dismiss them. Other admins can't, and no browser can read them from the database.
- A dismissed report can't be sent again by the same person. Whoever published the song isn't told of a report, nor that it was taken down.

**Songs from BandLab that go online by themselves**

- They are private to whoever brought them over, exactly like a song put online by hand, until that person invites someone or both people agree to work together as described below.
- To know a song again on another computer, a hash of BandLab's id of the song is kept in it and goes online with it, never that id itself. The id of the version that came over is in the song as before. A copy of a published song has neither.

### When two people brought over the same BandLab song

With automatic upload on, the studio compares the codes of imported songs at startup, after an import or answer and every five minutes. Opening or returning to the Library checks again if at least 30 seconds have passed. It leaves out duplicates, unfinished imports and songs for which BandLab gives only one name. A code can be guessed. It lets someone with a pass see the studio name and username of another person with the same code and which of their own songs match. It never gives them an address, the other person's titles or access to a song.

- In the Library, **Work together** applies to every matching song with this person, also later imports. The other person must choose it too. **Keep apart** looks like waiting to the other person. Either answer can be changed under **Your account**. Songs already shared stay shared. The owner can remove someone in Share. Leaving or being removed closes this way back into that song.
- The doorman checks the owner and code against the saved base at registration and again when joining. Later checks use the song and membership records and restore missing Library rows. A song already joined by others keeps its place. A copy marked with `into` cannot be a destination. The song with the most people stays. Ties go to the oldest, then to the smallest id. Two copies that already have other people stay apart. Answers and joins use the same transaction on `together`. Both answers must be yes, both must have the code, and neither may have left the other's copy. Each code has one destination per person. Owners already hosting a join cannot join another copy, and a person who joined elsewhere cannot be a destination. After adding an editor the doorman checks both passes, the agreement, the entry and the song again. A listener cannot use this to gain editing rights.
- A match with an available song goes first, before sending private sounds. If the other upload has not started or matching fails, private uploads continue. Two private copies can be joined later.
- The sending tab waits for the local song to be closed in this browser. It saves `Before it was joined with <name>'s` here. Before sending a change it saves the shared song online as `Before <my name>'s changes were joined`. Changes go through the usual numbered edits. Different changes to the same track can both stay. Different values for one setting keep the songs separate. If the online backup exists without confirmation of this exact edit, both songs stay.
- For the same BandLab revision the two untouched songs give the correspondence between tracks, clips, sounds, takes, effects and automation lanes. Without a mix, the studio reads the stored BandLab original again and compares it with the shared song's saved base. If only one has a mix, the mix, mastering and import report can differ. Without a common base both copies stay. If the importer changed, an unchanged copy can still give way to the shared song. An edited copy with a different shape can replace an untouched one of that revision. A newer BandLab version can replace an untouched older one. A file here can serve under another id after a fingerprint check. A sound needed by a change must already be shared or known to have come from this person.
- If any change has nowhere to go, a sound cannot safely be sent, both changed incompatible copies, or the changes exceed a single 1 MB edit, the shared song appears beside `<name> (my version)`. The original keeps its local id, history and any existing online link. It is excluded from further comparisons here. A song still only here stays here. Results stay in this browser until you close them. For more than five songs, expand **Song names**.
- After reopening the shared song to confirm the edit, the owner of the private copy asks the doorman to mark it with the shared song and the private edit number. The owner must also be a member of the shared song. The private song stays writable, with its versions, messages and sounds. Identical files can take space twice under different owners.
- **Copies from before joining** holds unchanged copies while you still have the shared song. Only **Delete** in the Library, **Stop sharing** or deleting the account removes a marked copy. Automatic cleanup leaves it alone. After an edit or loss of access the copy returns as **(my version)**. Another device with nothing waiting switches to the shared song without merging again. Pending edits, renames and messages stay with the private song. A drop that would erase someone else's changes keeps the songs separate.
- Deploy the doorman before the app. The jobs are `matches`, `together`, `joinSong` and `into`. A report checks existing memberships before new agreements and clears broken reservations. Failed joins leave normal uploads running.

**Own sounds**

- What someone keeps online under **Your sounds** is only for them, on every device where they sign in. Nobody else can see that it is there: not the people in their songs, and not an admin in the studio. Whoever runs the studio can get at it in the Firebase console and at Backblaze.
- When a sound of theirs is in a shared song, the people in that song get it with the song, as always.

The browser writes edits, messages, presence and versions straight into the database, where the rules check each one. All else goes through the doorman, the only one who can write these places:

| Place | What is in it | Who reads it |
| --- | --- | --- |
| `songs/<song>` | title, owner, which band it is in, where it is published, what it is a copy of, shared song and edit number in `into` after a join | people in the song |
| `members/<song>/<person>` | role, name, and the band if that is why they are in | people in the song |
| `sounds/<song>/<sound>` | which file, how large, whether it is all there | people in the song |
| `mine/<person>/<song>` | role, for the list of one's songs | that person |
| `edits/<song>` | `last` number, `list/<number>`, and how far each `clients/<client>` is | people in the song |
| `saves/<song>` | versions, and in `base` where new people start | people in the song |
| `messages/<song>`, `here/<song>` | chat; who has it open | people in the song |
| `bands/<band>`, `crew/<band>/<person>`, `pictures/<band>` | name and owner, who is in it, its picture | people in the band |
| `talk/<band>` | the band's chat | people in the band |
| `mybands/<person>/<band>` | role, for the list of one's bands | that person |
| `sounds/<person>/<sound>` | the same for someone's own sounds, as if the person were a song | only the doorman |
| `own/<person>/<sound>` | name, words, tempo, key, length and last change of an own sound, or when it was deleted | only the doorman |
| `bandsongs`, `names`, `published`, `masters` | songs of each band, whose username is whose, published songs, and the song text that copies are made from | only the doorman |
| `together/<person>` | BandLab codes and verified online ids in `songs`, that person's `answers`, songs they `left` and the song and owner under `joined/<code>` | only the doorman |
| `passes`, `people`, `invites`, `files`, `store`, `look`, `bucket` | who is let in, names and addresses, invitations, stored files, how full it is, how far the search for leftovers is, which bucket belongs to it | only the doorman |
| `reports/<published song>/<person>`, `reported/<person>` | open reports with reason, words and name, and what each person has reported and when | only the doorman |

`edits`, `saves`, `messages`, `here` and `talk` are the ones browsers write into as well. Pictures of people and published songs are under `pictures` too, but only the doorman reads those. `test/online/rules.emulator.ts` and `test/doorman.test.ts` attack all of this as strangers, listeners, removed people and with forged sign-ins.

## How it works

- `src/share` merges edits and knows nothing about the server. `src/online` talks to the services. `src/ui/online` holds the screens and ties both to the open song (`room.ts`).
- **Start.** The Firebase library is loaded, and Google contacted, only when this browser remembers a sign-in, or when the **Sign in** window opens: from a button, an invitation or a link to a published song. A song on this computer that is still online starts it too. The window loads it at once, because browsers only let **Continue with Google** open its own window right after the press. After signing out, the next visit starts nothing.
- **Order.** Every edit gets the next number of its song. The rules only take `last + 1`, never change an old edit, and take each edit of a client once. When two people want the same number, the slower one is refused, sees why and takes the next.
- Song content is stored as text. Whoever opens a song checks it, and each edit, before using it: an edit that would damage the song, change which song it is or keep the drawing busy forever is skipped whole.
- A song has one id in the browser and another online. The browser remembers which belong together, the messages and unsent edits in the IndexedDB `openlab-online`, so a closed tab loses nothing. When the rules refuse an edit for good, the song as you had it is offered or kept as a copy.
- New people start from the newest version that the **owner** saved, plus every edit after it. The owner's app saves one by itself every 200 edits and keeps the newest 20 of those. Editors can save named versions to go back to, which changes nothing about where others start.
- The same song in two tabs counts as two people. Edits that never went out are taken over by one tab only.
- **Sounds** never pass through the doorman, because Vercel takes only small requests. The app asks for room, the doorman checks the role and the space, and answers with a link that takes one file of exactly that size for ten minutes. WAVs are packed without loss: as FLAC (`src/engine/flac.ts`) in a small envelope (`src/engine/packed.ts`) that keeps everything else in the file, so the very same bytes come out again. Before one is sent, it is unpacked and compared with the original. WAVs that aren't whole numbers of 16 or 24 bits, or don't come back the same, are packed with gzip. The doorman keeps with each file how it is packed: `false`, `true` for gzip, or `'flac'`. Files that went up with gzip stay as they are. **When this changes, deploy the doorman before the app**, and people with an older version open have to reload the page to get sounds in the new kind. Files above 16 MB go in parts, and an upload that broke off goes on at the next part. Others hear of a sound when all of it is there.
- **Which sounds are sent.** All songs in a browser share one store of sounds, and an editor can write any sound's id into a song. So the app sends a sound only if its own person brought it into this song: when the song was put online from here, or with a change made here since. Whoever names a sound first counts. This is kept for each online song beside its messages (`brought` in `src/ui/online/keep.ts`), so it survives a reload. A sound that only others brought still plays here if its file is here, but is never sent from here. Taking a copy and sharing that makes everything in the copy one's own.
- **Before a song goes online,** sounds that nothing in it needs, such as those of deleted clips, are taken off its list, so others don't learn of them. Undo brings such a clip back, and only then its sound is sent. Songs that were online before this was kept start with the sounds they play as the browser last had them.
- The owner's app takes a sound that the song let go of off the server only if it could send it again. A frozen track that somebody else made therefore keeps its file online until the song is deleted.
- **A sound that doesn't get through** is tried four times, with longer and longer waits, and then given up until someone presses **Try again** or opens the song anew. The studio names it from the first time on. A sound that the song plays but that nobody has online, or not all of it, is named too. The app looks once a minute whether it has come.
- Whoever sends the same sound again, in another of the same owner's songs, takes no new room. Every computer keeps the sounds it has, and never gets one twice.
- Deleting a song deletes its sounds, unless another song uses them. A file is deleted, and counts until then, only an hour after the last link to send it ran out: Backblaze looks at the time when an upload begins, so a slow one may arrive later than that.
- **Bands.** Everyone in a band has a line of their own in each of its songs. It counts only while the song is still in that band and the person is still in it. The rules and the doorman look at both each time, so removing someone closes all songs with one write, before anything is tidied up. The same write takes that person's own songs out of the band.
- **Usernames** are taken in one step that only one person can win, also when two ask in the same moment.
- **Published mixes** go up like any sound. The doorman takes only an MP3 or M4A file that the owner sent themselves. Names that begin with `published-mix-` are kept for these: only the owner can send a sound under one, and it has to match what is in the file. The whole file is fetched when someone presses **Play**, once, so seeking and playing again cost nothing more until the page is closed.
- **Copies** store no sound a second time. Each file knows which songs and published songs need it, and goes only when none does.
- **Own sounds** (`src/ui/sounds/sync.ts`). **Keep my sounds online** is off until someone turns it on, for each account and each device by itself, because it sends their files. The app then compares its list with the doorman's when **Your sounds** opens, when the connection comes back while it is open, and after a change. Nothing asks in between. New sounds go up, the small ones first. Those from other devices show up in the list, and each file is fetched when it is first used. The last change of a sound wins, and deleting it is a change too, so it is deleted on the other devices the next time they look. Songs keep what they use. When the switch is turned off, what is online stays there.
- **Several accounts in one browser** see the same list under **Your sounds**. Each stored sound remembers the account it came from or was first sent to, and never goes up under another one. Sounds that were never sent go to whoever turns the switch on first. Someone who deletes a sound of another account deletes it from this browser only.
- **When several devices change the same own sound at once,** the doorman replaces or takes away only exactly what it saw before. Each time a sound is put online it keeps its file under a new name, so a deletion that is still tidying up can't take the file from a sound that came back meanwhile.
- The app asks the doorman for this list and never reads it from the database, so own sounds needed no new rules. A file that a song and an own sound share is stored once, if the same person sent it and owns the song. It goes when neither needs it.
- **Songs from BandLab** (`src/ui/online/queue.ts`) go online by themselves, one after the other, for whoever is signed in and invited. This is on until someone turns it off, for each account and each browser by itself. Nothing is sent before the Library has said so for 20 seconds, or the choice was there in the dialog where the import starts. What waits isn't written down anywhere: it is every song from BandLab in this browser that belongs to that account and isn't online, or not all of it. Songs that are still coming over wait, and one that was taken offline stays offline. Copies made with **Duplicate** and songs under **Deleted songs** stay here.
- **One tab sends,** and it goes on after a reload, without a connection and in another tab when this one closes. Opening a song takes it away from the queue at once, and the open song sends the rest. A song is only tied to the one online while no tab has it open. If one opened it meanwhile, the song online is deleted again, and its turn comes when it is closed. As long as nobody has opened a song since it went online, what is in the browser counts, so a change made in between is an edit like any other. A song that fails is tried again later and holds up no other.
- **Turning it off, or deleting a song,** takes a song that is only halfway online down again, without a connection as soon as there is one. Complete ones stay, and so does one that somebody has opened since. When there is no room or the day is full, the song whose turn it is may already be online without all of its sounds, and gets them later.
- **Begun and not all there.** The doorman notes who asked for room (`by` under `store/open`) until the sound has arrived. One person can have at most 3 GB of that (`UNFINISHED`). Such a sound counts for as long as it takes room, which is up to 70 minutes after its last link was given out, also when it was given up or its song was deleted. Going on with the same sound doesn't count it twice. Beyond that the doorman answers 429. The open song then tries again every five minutes, and the queue after an hour.
- **The limit for a day** counts every sound that anyone asks room for, but only the queue waits for it. Sharing by hand always goes on. The doorman counts it in the same step as the room, under `store/day`, so that two at once can't pass it. What was asked for stays counted until midnight UTC, also when the sound was given up or never came. When the shared space is full, the queue looks again once an hour.
- **Only 80 % of the space is for the queue** (`SHARE` in the doorman), so that one person's old library can't take the room that everybody needs to share new songs. What was shared by hand counts too. Beyond that a sound from the queue is refused like in a full space, while sharing by hand goes on up to `STORE_GB`.
- **The same song on two computers** uses one private online copy per person. The id online is made from the person and the hash of BandLab's song, so the second computer finds the song that is there. If its own copy is as it came over, it becomes that song and sends nothing. If it was changed there, or BandLab has a newer version in it, it stays a song of its own on that computer and isn't sent. Sharing it by hand puts it online as a second one. When the song is taken offline on one computer, another one that hadn't found it yet puts it online again.
- **Several accounts in one browser:** a song from BandLab belongs to the account that is signed in when it begins to come over (`whose` in `src/storage/db.ts`), and never goes online by itself under another one. Songs that came while nobody was signed in, or before the studio kept that, never go up by themselves. The Library asks about them, and **Keep online** gives them to whoever is signed in then.
- **Leftovers.** Backblaze keeps every version of a file. The doorman counts all versions it finds when a sound is finished, and clears away the extra ones, a few with each new sound that anyone sends. In the same way it looks through the bucket, page by page. There it deletes objects older than a day that no file in the database belongs to, and versions of finished sounds that are older than an hour and aren't the ones the database names.
- **Which bucket belongs to which database.** With the wrong database, every sound would look like a leftover. So before the first song, while the bucket is empty and the database knows no files, the doorman makes up an id. It writes it into the database under `bucket`, and leaves an empty object `studio/<id>` in the bucket. It looks for leftovers only while both are there and equal. If not, Vercel's log says so, and all else goes on.
- A link can't be made to work only once: Backblaze's [Put Object](https://www.backblaze.com/apidocs/s3-put-object) doesn't list `If-None-Match` among the headers it takes. That is why parts are small and the caps matter.

## Splice

People with a Splice account can search Splice in the Sounds panel and get sounds with their own credits. This needs no account at our online studio and no further setting: [`doorman/api/splice.ts`](../doorman/api/splice.ts) is deployed with the doorman at `/api/splice` and uses its `ALLOWED_ORIGINS`. The studio has to be at the top of its address, because Splice's sign-in comes back only to `/splice.html` there.

- Splice's server answers no web page directly, so the function passes requests on: registering the studio, exchanging the sign-in for a token, the three free search tools, and getting one sound.
- It stores nothing and logs nothing. The person's Splice token is only in their own browser, which sends it along with each request.
- Only `get` can cost a credit. The studio sends it only after a press or a drop, and never again by itself after a failure that may have cost one.
- Every address it asks is written in the function, except that of a sound, which Splice names. The page can't name one.

To try it on this computer, run `node scripts/splice-local.mjs` (Node 22.18 or newer) and beside it the studio with `VITE_SPLICE_URL=http://localhost:8790 npm run dev`.
Searching is free there too, but it is the real Splice: getting a new sound uses a real credit.

## Limits

| What | At most |
| --- | --- |
| Sounds of everybody together | 9.5 GB (9,500,000,000 bytes) unless `STORE_GB` says otherwise, so that leftovers fit below Backblaze's 10 GB. Then the app says so, and songs go on without sending new sounds |
| Of that, for songs that go online by themselves | 80 %, which is 7.6 GB. The queue stops when everything stored together reaches it |
| Sent in a day before the queue waits | 9 GB (9,000,000,000 bytes) of everybody together, unless `DAY_GB` says otherwise. The day begins at midnight UTC |
| One sound | 1 GB |
| Sounds one person has begun to send that aren't all there yet | 3 GB |
| Own sounds | 500 MB and 500 sounds a person (`OWN` and `OWN_SOUNDS` in the doorman). They count towards the 9.5 GB like every sound. A file that a song has too counts once there, but also towards the 500 MB. When 500 is reached, those whose file never came make room, a day after sending them was last begun |
| Deleted own sounds that are remembered | The newest 500 a person. A device that wasn't used for longer than that sends an older one again |
| Songs | 500 a person |
| BandLab codes for matching | 500 a person, at most 500 in one request |
| Invitations without an answer | 50 a song or band |
| Bands | 20 that one person owns, 30 people and 100 songs in each |
| A published mix | 40 MB. It counts towards the 9.5 GB like every sound |
| A picture | 60 KB as text |
| A username | 2 to 30 letters, digits and underscores |
| The text of a profile or a published song | 1,000 characters |
| A song without its sounds | 5 MB |
| One edit | 1 MB |
| A message | 2,000 characters. The newest 500 are shown |
| Reports | One for each person and song, 20 a day for each person, 500 characters |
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

**What a published song costs.** For one of 4 minutes, and 20 people who each play it once:

| | Stored | Downloaded |
| --- | --- | --- |
| Mix as M4A, 128 kbps | about 3.8 MB at Backblaze | about 77 MB |
| Mix as MP3, 192 kbps, where the browser can't make M4A | about 5.8 MB at Backblaze | about 115 MB |
| Picture | up to 60 KB in the database | up to 1.2 MB, through the doorman |
| Allowing copies | the song without its sounds, at most 5 MB, in the database. No sound is stored again | that text and the song's sounds, once for each copy that is opened on a new computer |

Nothing limits how often someone plays a song, or how many edits, messages or named versions someone makes, so a person you let in could use up the free allowance on purpose. Old edits aren't cleared away yet. Every song keeps a full copy on the computers that opened it; never rely on the server as the only one.

Someone who was removed can't read, write or get links from that moment on, also with a sign-in that is still valid. A link to a sound that they got before works for up to ten minutes more.

## Moving to another database

One bucket belongs to one database. Never let two databases use the same bucket at the same time, and never delete `studio/<id>` from the bucket.

**Taking everything along:**

1. In Vercel, empty `ALLOWED_ORIGINS` and press **Redeploy**, so that nobody can send sounds meanwhile.
2. In the old database open the menu above the data and choose **Export JSON**. In the new one choose **Import JSON** with that file, at the very top. The id under `bucket` comes along, so the doorman goes on as before. Always take the whole and newest export: a day later, sounds that the new database doesn't know are deleted.
3. Publish the rules in the new database (step 1.5). Enter its address in Vercel and in `.env.production`, put `ALLOWED_ORIGINS` back, redeploy and build the app.
4. If the new database is in another Firebase project, accounts don't come along by themselves, and people's numbers have to stay the same. Move them first, with [`firebase auth:export` and `auth:import`](https://firebase.google.com/docs/cli/auth). The import needs the values from **Password hash parameters** in the menu above the list of users; they are secret. The service account and the other values from step 1 are new too.

**Starting anew, with an empty database:** make a new, empty bucket as in step 2, and enter its name and key in Vercel. Delete the old bucket when nobody needs its sounds any more. With the old bucket the studio would work, but the doorman wouldn't look for leftovers, and the old sounds would take room without being counted.

## Deleting an account

Everybody can do this themselves, under **Your account** in the account menu. It works without a pass too. The sign-in has to be at most ten minutes old.

- **First** the doorman writes `gone` under `people/<person>` and takes away the pass. From then on it refuses that account everything but going on with this. A request that was already under way looks for `gone` once more after its last write, and takes back what it wrote. An address that was never verified may be somebody else's, so its pass and invitations are left alone.
- **Then** it goes through everything in an order that can break off anywhere: bands, songs, own sounds, published songs, username and profile, reports, invitations. Files are let go of in the usual way. Each request does as much as fits, and the app asks until all is done. After a stop the person presses the button again, in the same tab or another, and doesn't have to sign in anew.
- **Last** it deletes the sign-in at Google. The service account of step 1 may do that. If Google refuses, Vercel's log says so and the app shows an error. Then it writes `done` under `people/<person>`, and whoever asks again gets that as the answer at once, without everything being looked through anew.
- **BandLab matches** go too, including answers in both directions. Removing a song clears its online id and the records of joining or leaving it.
- **Songs of theirs** go for everyone in them. The dialog names those songs and people before, and the songs that aren't in this browser.
- **Bands of theirs** go to whoever has been in them longest and still has a pass, going by the band's chat. Open invitations to such a band end. Without anyone like that the band is deleted, and its songs go back to their owners. The role in `crew/<band>` decides who owns a band, and `bands/<band>/owner` follows it, so whoever gets a band at the moment they leave it either can't leave or hands it on.
- **Messages** go in the songs and bands they are in at that moment. Those in songs and bands they left before stay, and so do their edits and sounds in other people's songs, their name on what others published, and copies others made.
- `people/<person>` keeps only the time in `gone` and that it is `done`, because a sign-in still works for up to an hour and mustn't bring anything back.

What is stored about people, and how long, is also in [`public/privacy.html`](../public/privacy.html). Whoever changes that here changes it there. **Put an address there that people can write to in private**; the place is marked `CONTACT`.

## Still by hand

There is no screen yet for this. It is done in the [Firebase console](https://console.firebase.google.com), under **Realtime Database → Data**.

**Taking back a pass**, so that someone is out of the whole studio:

1. Under `invites`, look for entries whose `mail` is their address or whose `person` is their number, and delete them. One that says `opens: true` would let them in again.
2. Under `passes`, delete their address. There it has commas instead of points. From that moment they can't read or change any song, their own included. A link to a sound that they already have works for up to ten minutes more.
3. Their songs stay, and the people in them can go on.

## Tests

`npm test` checks the doorman and the screens without a network. The rules and the whole story with two people need the Firebase emulators, which run on your computer. The test script pins Firebase tools 16.0.1, which needs Java 21 or newer. Android Studio's bundled Java works; on this computer it is Java 25 at `C:\Program Files\Android\Android Studio\jbr`:

```sh
JAVA_HOME="/path/to/java-21-or-newer" npm run test:online
# Windows, Git Bash, with Android Studio installed:
JAVA_HOME="C:\Program Files\Android\Android Studio\jbr" npm run test:online
```

It starts the emulators, runs `test/online/*.emulator.ts` with the real doorman and a stand-in for the bucket that checks every signature, and prints how long an edit takes and how much was stored and downloaded. No account is needed, and nothing leaves the computer except the download of the emulators.

The doorman accepts the emulator's unsigned sign-ins only with the setting `ACCEPT_TEST_TOKENS=yes`, and never on Vercel. Don't set it there anyway.
