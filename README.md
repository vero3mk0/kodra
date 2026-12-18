# Kodra

A free agent workspace. No account, no payment, no server of ours. You bring
your own model API key, and the requests go from your device to the provider.

## Get it on Android

1. Open the repository's **Actions** tab: github.com/vero3mk0/kodra/actions
2. Open the latest run of **Build Android APK**. Wait for the green check.
3. Under **Artifacts**, download `kodra-debug-apk`. It is a zip with `app-debug.apk` inside.
4. Extract it with the Files app, open `app-debug.apk`, and allow installing
   from this source when Android asks. This is a debug build, not a Play Store
   release.

To build again, open the Actions tab and run **Build Android APK** with
**Run workflow**, or push any change to `main`.

## Use it in a browser

After GitHub Pages is on (repository Settings, Pages, branch `main`, folder
`/`), open https://vero3mk0.github.io/kodra/ in Chrome.

## Model providers and where to get a key

The app currently calls Anthropic. The other providers are listed so you can
get keys ready for when they are added.

| provider | models (examples) | where to get the key |
| --- | --- | --- |
| Anthropic (supported now) | claude-sonnet-5, claude-haiku-5-5 | https://platform.claude.com/docs/get-api-key |
| OpenAI | GPT models | https://developers.openai.com/api/docs/quickstart |
| Google Gemini | Gemini models | https://aistudio.google.com/docs/api-key |
| Mistral | Mistral models | https://docs.mistral.ai/getting-started/quickstart |
| DeepSeek | DeepSeek models | https://api-docs.deepseek.com/ |

Links were checked against each provider's documentation on 2026-12-19. Pages
move, so if one is gone, search the provider's docs for "API key".

## Use

1. Open Settings and paste your Anthropic API key. It stays on this device.
2. Open a folder (Chrome or Edge on desktop), or use the sample project.
3. Pick a mode:
   - Plan: the agent writes steps, you approve, then it proposes changes.
   - Ask: a question with no edits.
   - Auto: steps and changes in one go.
4. Review each change hunk by hunk, then apply what you accept.

Without a key the agent runs in demo mode, with fixed offline changes.

## Limits

- The key is kept in browser storage. Anyone with access to this device can
  read it. Do not use it on a shared device.
- Browser storage holds about 5 MB. Large folders may not fit.
- Sessions stay on this device. They do not sync.
- Only Chrome or Edge on desktop can write back to a folder on disk. The
  Android app can only read and edit files in its own storage.

## Build yourself

The web app is three static files at the root: `index.html`, `styles.css`,
`app.js`. The Android app is a Capacitor wrapper of the same files
(`capacitor.config.json`, `package.json`). The workflow in
`.github/workflows/android.yml` does the build.

Tests (Node and Playwright, from the source archive): `node tests/smoke.js`.
