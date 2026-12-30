# OpenLabanda.Studio on Android

## Build

Use JDK 25, Gradle 9.4.1, Android Studio's SDK platform 37.2 and build tools 36. Set JAVA_HOME and ANDROID_HOME for the shell doing the build. The Android Gradle plugin 9.2.1 uses Kotlin 2.4.21. Gradle downloads GeckoView from Mozilla's Maven repository. No Node installation or prebuilt website is needed for the APK.

From the repository root, with Gradle on PATH, run

```sh
gradle -p android apk
```

This builds one signed APK for arm64-v8a in `private/android/OpenLabanda.apk`. Android 10 or newer is required. The release uses https://openlabanda.studio/ and https://www.bandlab.com. It updates through the website, including the ordinary offline cache after the first successful visit. Changes to the browser or either extension need a new APK. To upgrade GeckoView, raise the pinned version in `android/build.gradle` to Mozilla's latest stable Maven release, rebuild both APKs and repeat the emulator checks below.

## Sign and link

Keep `private/android/release.jks` (alias `studio`) and `private/android/password` together, private and backed up securely outside Git. The password file contains just the random store and key password on one line. Keep using the same key for updates. On a new checkout restore both files before building. Never include them in an APK or site artifact.

For a new independent signing identity only, make the password file with a password manager, then run

```sh
keytool -genkeypair -keystore private/android/release.jks -alias studio -storepass:file private/android/password -keypass:file private/android/password -keyalg RSA -keysize 4096 -validity 12000 -dname CN=OpenLabanda.Studio
apksigner verify --print-certs private/android/OpenLabanda.apk
```

The SHA-256 certificate fingerprint in `public/.well-known/assetlinks.json` must match the installed APK. The Pages workflow includes that directory. Android can verify links after the file is served over HTTPS without redirection. The deployed studio must also contain the Android UI changes.

## What it can do

Press **Bring my BandLab songs**. Sign in on BandLab itself. BandLab restricts automation, so use this only for your own songs. Its built-in exporter comes from the same files as the browser extension. **Back to the studio** hides BandLab without closing the connection. **Show BandLab** returns to it to choose songs. When Android closes an active page or destroys the activity during an import, the studio tries to reopen BandLab through its original transfer path. The app keeps the chosen BandLab song IDs in the studio's local storage for recovery. If the selection is missing, choose the songs again. Stop leaves received files for the Library to assemble later, even during recording. After three page failures in a minute it waits for **Try again**. If a transfer stops, press **Go on** in the Library or bring the songs again. Saved originals, completed parts and edits stay in the studio's own IndexedDB. An interrupted file may download again. Clearing app data or uninstalling removes local songs.

The studio's separate extension accepts only a small set of actions from the top-level studio origin. The native side checks the session, origin and message again. Song data stays in the web transfer. Sign-in windows open above the studio or BandLab. Unrelated links open in the phone's browser. Splice sign-in is available outside the app only. The release uses HTTPS-only mode and blocks HTTP subframes. The app checks Android's network state to retry a failed first launch when the connection returns. The studio gets persistent storage and can request microphone access. Moving the app to the background releases idle armed microphones until the studio returns. File picking uses the Android document chooser. Gecko needs a path, so the app copies selected files to private cache and clears those copies on the next cold start. Exports go into Downloads. Android may limit disk space even for persistent sites.

While songs transfer or play the app requests a foreground service, a silent notification and a partial wake lock. Android 15 and later allow six hours of background data sync per 24 hours, reset when the app returns to the foreground. On timeout the service stops and asks the studio to pause transfers. Return to the app to continue. See [Android foreground service limits](https://developer.android.com/develop/background-work/services/fgs/timeout). There is no boot receiver. The app has no analytics SDK or crash submission service. Websites you visit still make their own requests.

## Local test

Run `npm run build`, serve `dist` on loopback port 8173, and run `node android/bandlab.mjs` in a second terminal. For example use `npm run preview -- --host 127.0.0.1 --port 8173`. Start a disposable x86_64 emulator on 5590, then run

```sh
gradle -p android apk assembleDebug
node android/origins.mjs
adb -s emulator-5590 reverse tcp:8173 tcp:8173
adb -s emulator-5590 reverse tcp:8174 tcp:8174
adb -s emulator-5590 install -r android/build/outputs/apk/debug/OpenLabanda-debug.apk
adb -s emulator-5590 shell am start -n studio.openlabanda.app.debug/studio.openlabanda.app.Studio
```

The debug APK is for x86_64 only and uses a separate application ID and profile. To change the origins pass `-Pstudio=http://localhost:8173 -Pband=http://127.0.0.1:8174` without trailing slashes. Only a localhost studio accepts a loopback exporter. The different hosts give Gecko separate content processes. Only loopback uses shorter API pauses.

For a 2 GB test device use `emulator -avd openlabanda -port 5590 -no-window -no-snapshot -no-audio -cores 2 -memory 2048 -qemu -m 2048`. Emulator 37.2.12 raises the first memory setting to 2560 MB with the API 35 Google image. Check the actual limit with `adb -s emulator-5590 shell head -1 /proc/meminfo`. Stop it with `adb -s emulator-5590 emu kill`.

After launching, change the system font scale to 1.3 and turn on **Don't keep activities**. Background and reopen during an import. On a disposable emulator only, identify the app's content processes with `adb -s emulator-5590 shell ps -A`, kill one at a time and verify that the saved count keeps increasing. Check the studio in both orientations at 360 ? 640 and 412 ? 915 dp with and without the keyboard.

The helper sends 60 made-up songs numbered 100 through 159. Song 140 has twenty 20 MB samples. Compare the SHA-256 values printed by the helper with the blobs in IndexedDB (`openlab-studio`, `originals.files` points into `assets`). Check that songs continue with BandLab hidden, the screen off and the phone rotated. Interrupt the server, force-stop the debug app, reopen and resume. Test low storage only on the disposable emulator. Play a song in the editor and measure the audio at the master output.
