# Kodra

A free agent workspace. It runs in the browser or as an Android app.
No account, no payment, no server of ours. You bring your own model API key.

## What is in this repo

| File | What it is |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The app. Plain files, no build step. |
| `capacitor.config.json`, `package.json` | Wraps the same files as an Android app (Capacitor 7). |
| `.github/workflows/android.yml` | Builds a debug APK on GitHub's servers. |

## Get an API key

You need a key from at least one provider. Keys are free to create; usage is billed by the provider.

| Provider | Where to get a key |
| --- | --- |
| Anthropic (Claude) | https://platform.claude.com/docs/get-api-key |
| OpenAI | https://developers.openai.com/api/docs/quickstart |
| Google Gemini | https://aistudio.google.com/docs/api-key |
| Mistral | https://docs.mistral.ai/getting-started/quickstart |
| DeepSeek | https://api-docs.deepseek.com/ |

Paste the key in Settings. It stays on your device.
Without a key the agent runs in demo mode with fixed offline changes.

## Install

### Android: APK from GitHub Actions

1. Open the repo on GitHub, go to **Actions** and pick **Build Android APK**.
2. Press **Run workflow**, or wait for the latest run to finish green.
3. Open the run and download the artifact `kodra-debug-apk`. It is a zip; extract `app-debug.apk`.
4. On the phone, allow installs from the app you opened the file with, then open the APK.

Downloading an artifact needs you to be signed in to GitHub. The APK is a debug build, meant for personal use, not for the Play Store.

### Android or computer: web version

1. In repo **Settings → Pages**, choose **Deploy from a branch**, branch `main`, folder `/ (root)`. Do this once.
2. Open the Pages address (`https://<your-user>.github.io/kodra/`) in Chrome.
3. On Android: menu → **Add to Home screen**. On a computer, just keep the tab open.

You can also open `index.html` directly in Chrome or Edge.

## Use

1. Open Settings. Pick a provider, paste its key, and choose a model.
2. Open a folder (desktop Chrome or Edge), or use the sample project.
3. Pick a mode:
   - **Plan**: the agent writes steps, you approve, then it proposes changes.
   - **Ask**: a question with no edits.
   - **Auto**: steps and changes in one go.
4. Review each change hunk by hunk, then apply the hunks you accept.

Provider and model are chosen per session. Tap the model name at the top of the chat to switch quickly.

## Limits

- **Keys live in browser storage** (or the app's storage on the phone). Anyone with access to that browser can read them. Do not use this on a shared device.
- **Folder access works only in desktop Chrome or Edge.** The Android app edits the sample project and cannot open folders on disk.
- **Other providers and browsers.** OpenAI, Gemini, Mistral and DeepSeek may block browser calls (CORS). The app warns you when a provider might. The Android app sends requests through native HTTP, so it is not affected by that block. Test your provider before relying on it.
- **Storage holds about 5 MB.** Large projects may not fit.
- **Sessions stay on the device.** They do not sync.
- **No release signing.** The APK is debug-signed. A signed release needs your own keystore, which must not be committed to this repo.

## For developers

```bash
npm install
mkdir -p www && cp index.html styles.css app.js www/
npx cap add android
npx cap sync android
cd android && ./gradlew assembleDebug
```

The APK lands in `android/app/build/outputs/apk/debug/`. The `www/` and `android/` folders are generated and git-ignored.
