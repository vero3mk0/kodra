# Kodra

A free agent workspace that runs in the browser. No account, no payment, no
server of ours. You bring your own model API key.

## Use it

Open the GitHub Pages link for this repository in Chrome. Then:

1. Open Settings and paste your Anthropic API key. It stays in this browser.
2. Open a folder (Chrome or Edge on desktop), or use the sample project.
3. Pick a mode:
   - Plan: the agent writes steps, you approve, then it proposes changes.
   - Ask: a question with no edits.
   - Auto: steps and changes in one go.
4. Review each change hunk by hunk, then apply what you accept.

Without a key the agent runs in demo mode, with fixed offline changes.

## Limits

- The key is kept in browser storage. Anyone with access to this browser can
  read it. Do not use it on a shared device.
- Browser storage holds about 5 MB. Large folders may not fit.
- Sessions stay on this device. They do not sync.
- Only Chrome or Edge on desktop can write back to a folder on disk.

## Run it locally

Open `index.html` in Chrome or Edge. Tests (Node and Playwright): `node tests/smoke.js`.
