# Firebase sync – setup (one time, ~10 minutes)

The app code is done. You only need to finish these steps in the Firebase console.

## 1. Add a Web app and paste its settings
1. Firebase console → project **m-handlar** → gear icon → **Project settings** → **General**.
2. Scroll to **Your apps** → click the **</>** (Web) icon → name it `MoneyMate Web` → **Register app**.
3. Copy the `firebaseConfig` values it shows.
4. Open `src/firebaseConfig.js` and replace `PASTE_YOUR_WEB_API_KEY` and `PASTE_YOUR_WEB_APP_ID`
   (the other values are already filled in). These values are not secrets.

## 2. Publish the security rules  (IMPORTANT – without this nothing saves)
Firebase console → **Firestore Database** → **Rules** tab → replace everything with the
contents of `firestore.rules` → **Publish**.

## 3. Check sign-in is on
Firebase console → **Authentication** → **Sign-in method** → **Email/Password** must be *Enabled*.

## 4. Put the new app online (website / computer)
```
npm install --legacy-peer-deps
npm run build
npx firebase-tools login
npx firebase-tools deploy --only hosting
```

## 5. New Android APK
The GitHub Action (`android_build.yml`) builds it as before, or run the usual local build.
You do NOT need google-services.json for this. The app uses Firebase's web SDK.
Do not copy that file into `android/app`.

## How to use
- First launch asks you to create an account (email + password). Your existing phone data uploads automatically.
- On your second phone / computer, sign in with the same email. Your data appears.
- Works offline. Changes upload when internet returns.
- Settings → **Account & Sync** shows status and lets you sign out.
- PIN lock, PIN on/off and notifications stay separate on each device (never uploaded).

## Tests
```
node test-cloud-utils.mjs
cd test-sync && node --import ./register.mjs run.mjs
```
