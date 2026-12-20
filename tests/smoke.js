// Browser smoke tests for the Kodra app. Run: node tests/smoke.js
const { chromium } = require('playwright');
const path = require('path');
const url = 'file://' + path.resolve(__dirname, '..', 'repo', 'index.html');
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(ok ? 'PASS' : 'FAIL', name, extra); };

(async () => {
  const browser = await chromium.launch();

  // Every test page refuses calls to real provider hosts. A page's own page.route() mock
  // still wins, so a test only reaches a provider when it has mocked that call.
  async function newPage(options) {
    const context = await browser.newContext(options);
    await context.route(/^https:\/\/(api\.(anthropic\.com|openai\.com|deepseek\.com|mistral\.ai)|generativelanguage\.googleapis\.com)\//,
      (route) => route.abort('blockedbyclient'));
    return context.newPage();
  }

  // 1. Demo mode, Auto: task -> review -> apply -> README changed
  {
    const page = await newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'auto');
    await page.fill('#prompt', 'Add a changelog line');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Proposed changes (1)', { timeout: 5000 });
    check('demo auto shows a review card', true);
    await page.click('button:has-text("Apply 1 file(s)")');
    await page.waitForSelector('text=Applied 1 file(s).');
    await page.click('#fileTree button:has-text("README.md")');
    const readme = await page.inputValue('#editor');
    check('accepted change written to README.md', readme.includes('Add a changelog line'));
    check('no page errors in demo flow', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // 2. Plan mode: plan shown, approve, review, discard leaves files untouched
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'plan');
    await page.fill('#prompt', 'Note the plan step');
    await page.click('#sendBtn');
    await page.waitForSelector('button:has-text("Approve")');
    check('plan mode shows approve button', true);
    await page.click('button:has-text("Reject")');
    await page.waitForSelector('text=Plan rejected.');
    check('reject plan keeps working', true);
    await page.fill('#prompt', 'Second try');
    await page.click('#sendBtn');
    await page.waitForSelector('button:has-text("Approve") >> nth=-1');
    await page.click('button:has-text("Approve") >> nth=-1');
    await page.waitForSelector('button:has-text("Discard")');
    await page.click('button:has-text("Discard")');
    await page.waitForSelector('text=Changes discarded.');
    await page.click('#fileTree button:has-text("README.md")');
    const readme = await page.inputValue('#editor');
    check('discard leaves README unchanged', !readme.includes('Second try'));
    await page.close();
  }

  // 3. Ask mode: answer shown, no review
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'ask');
    await page.fill('#prompt', 'What does greet do?');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Demo mode. Your question');
    const reviews = await page.locator('text=Proposed changes').count();
    check('ask mode answers without a review card', reviews === 0);
    await page.close();
  }

  // 4. Real-model path with a mocked API response, including hostile HTML in the answer
  {
    const page = await newPage();
    let requestBody = null;
    await page.route('https://api.anthropic.com/v1/messages', async (route) => {
      requestBody = route.request().postDataJSON();
      const payload = {
        plan: ['Update greet'],
        answer: '<img src=x onerror="window.__pwned=1">Done',
        changes: [{ path: 'src/app.js', content: 'export function greet(n){return `Hi ${n}`;}\n' }],
      };
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(payload) }] }) });
    });
    await page.goto(url);
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('kodra.settings', JSON.stringify({ apiKey: 'test-key', model: 'claude-sonnet-5' }));
    });
    await page.reload();
    await page.selectOption('#mode', 'auto');
    await page.fill('#prompt', 'Change greet to say Hi');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Proposed changes (1)');
    const headers = requestBody ? 'ok' : 'missing';
    check('real path sends a request with the model set', requestBody && requestBody.model === 'claude-sonnet-5', headers);
    const pwned = await page.evaluate(() => window.__pwned === 1);
    check('model output cannot inject HTML', !pwned);
    await page.click('button:has-text("Apply 1 file(s)")');
    await page.click('#fileTree button:has-text("src/app.js")');
    const code = await page.inputValue('#editor');
    check('accepted model change written to src/app.js', code.includes('Hi ${n}'));
    await page.close();
  }

  // 5. Path traversal from the model is rejected
  {
    const page = await newPage();
    await page.route('https://api.anthropic.com/v1/messages', async (route) => {
      const payload = { plan: [], answer: '', changes: [{ path: '../evil.js', content: 'x' }, { path: '/etc/passwd', content: 'x' }] };
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(payload) }] }) });
    });
    await page.goto(url);
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('kodra.settings', JSON.stringify({ apiKey: 'k', model: 'm' }));
    });
    await page.reload();
    await page.selectOption('#mode', 'auto');
    await page.fill('#prompt', 'try bad paths');
    await page.click('#sendBtn');
    await page.waitForSelector('text=No file changes were proposed.');
    check('unsafe paths from the model are dropped', true);
    await page.close();
  }

  // 6. Phone width: no horizontal scroll
  {
    const page = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('no horizontal scroll at 390px', overflow <= 0, `overflow=${overflow}px`);
    await page.screenshot({ path: path.resolve(__dirname, '..', 'clone-screens', 'phone.png'), fullPage: true });
    await page.close();
  }

  // 7. Reject one hunk: apply count drops to 0 and the button is disabled
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'auto');
    await page.fill('#prompt', 'Note for hunk test');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Proposed changes (1)');
    await page.uncheck('label.hunk input');
    const disabled = await page.isDisabled('button:has-text("Apply 0 file(s)")');
    check('unchecking the only hunk disables apply', disabled);
    await page.close();
  }

  // 8. Find in files filters the tree by name or content
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.fill('#find', 'greet');
    const count = await page.textContent('#fileCount');
    check('find in files matches content', count.includes('1 of 3 files match'), count);
    await page.close();
  }

  // 9. Model is kept per session
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.fill('#prompt', 'Ask something');
    await page.selectOption('#mode', 'ask');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Demo mode. Your question');
    await page.locator('#modelPick').evaluate((el) => { el.value = 'claude-haiku-5-5'; el.dispatchEvent(new Event('change')); });
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('kodra.sessions'))[0].model);
    check('model choice is saved on the session', stored === 'claude-haiku-5-5', stored);
    await page.close();
  }

  // 13. An OpenAI-compatible provider (DeepSeek) gets the right URL, auth and body
  {
    const page = await newPage();
    let seen = null;
    await page.route('https://api.deepseek.com/chat/completions', async (route) => {
      seen = { auth: route.request().headers()['authorization'], body: route.request().postDataJSON() };
      const payload = { plan: [], answer: '', changes: [{ path: 'README.md', content: 'from deepseek\n' }] };
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(payload) } }] }) });
    });
    await page.goto(url);
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('kodra.settings', JSON.stringify({ provider: 'deepseek', keys: { deepseek: 'ds-key' }, models: { deepseek: 'test-model' } }));
    });
    await page.reload();
    await page.selectOption('#mode', 'auto');
    await page.fill('#prompt', 'Use deepseek');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Proposed changes (1)');
    check('deepseek request uses the bearer key', seen && seen.auth === 'Bearer ds-key');
    check('deepseek request sends model and messages', seen && seen.body.model === 'test-model' && seen.body.messages.length === 2);
    await page.click('button:has-text("Apply 1 file(s)")');
    await page.click('#fileTree button:has-text("README.md")');
    check('deepseek reply is applied', (await page.inputValue('#editor')) === 'from deepseek\n');
    await page.close();
  }

  // 14. Missing model id is reported, not sent
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('kodra.settings', JSON.stringify({ provider: 'mistral', keys: { mistral: 'mk' }, models: {} }));
    });
    await page.reload();
    await page.selectOption('#mode', 'ask');
    await page.fill('#prompt', 'no model yet');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Set a model id for Mistral');
    check('missing model id shows a clear error', true);
    await page.close();
  }

  // 10. Conflict: edit the file after the review, then apply is refused
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'auto');
    await page.fill('#prompt', 'Conflict test');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Proposed changes (1)');
    await page.click('#fileTree button:has-text("README.md")');
    await page.fill('#editor', 'edited by hand\n');
    await page.click('button:has-text("Apply 1 file(s)")');
    await page.waitForSelector('text=changed after the review was made');
    const readme = await page.inputValue('#editor');
    check('conflict blocks the write and keeps the manual edit', readme === 'edited by hand\n');
    await page.close();
  }

  // 11. Plan steps show a status dot after the changes are written
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'plan');
    await page.fill('#prompt', 'Steps test');
    await page.click('#sendBtn');
    await page.waitForSelector('button:has-text("Approve")');
    await page.click('button:has-text("Approve")');
    await page.waitForSelector('.dot.done');
    const done = await page.locator('.dot.done').count();
    check('plan steps are marked done', done === 2, `done=${done}`);
    await page.close();
  }

  // 12. Folder fallback: a real folder pick keeps relative paths and skips node_modules
  {
    const fs = require('fs');
    const dir = path.resolve(__dirname, 'fixtures', 'proj');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'lib', 'calc.js'), 'export const add = (a, b) => a + b;\n');
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'skip.js'), 'nope');
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.setInputFiles('#folderInput', dir);
    await page.waitForSelector('#fileTree button:has-text("lib/calc.js")');
    const names = await page.locator('#fileTree button').allTextContents();
    check('folder import keeps relative paths', names.includes('lib/calc.js'), names.join(','));
    check('folder import skips node_modules', !names.some((n) => n.includes('node_modules')));
    await page.close();
  }

  // 13. CORS note: shown for a browser-blocked provider, empty for Anthropic
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.click('#settingsBtn');
    await page.selectOption('#settingsProvider', 'openai');
    const openaiNote = await page.textContent('#corsNote');
    await page.selectOption('#settingsProvider', 'anthropic');
    const anthropicNote = await page.textContent('#corsNote');
    check('CORS note appears for OpenAI', openaiNote.includes('CORS'), openaiNote.slice(0, 60));
    check('no CORS note for Anthropic', anthropicNote === '');
    await page.close();
  }

  // 15. Undo and redo: buttons, then the keyboard (Ctrl+Z, Ctrl+Shift+Z) outside text boxes
  {
    const page = await newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'auto');
    await page.fill('#prompt', 'Undo me please');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Proposed changes (1)');
    await page.click('button:has-text("Apply 1 file(s)")');
    await page.waitForSelector('text=Applied 1 file(s).');
    await page.click('#fileTree button:has-text("README.md")');
    check('change is in the file before undo', (await page.inputValue('#editor')).includes('Undo me please'));
    await page.click('#undoBtn');
    check('undo button restores the previous README', !(await page.inputValue('#editor')).includes('Undo me please'));
    await page.click('#redoBtn');
    check('redo button brings the change back', (await page.inputValue('#editor')).includes('Undo me please'));
    await page.click('.files .label');
    await page.keyboard.press('Control+z');
    check('Ctrl+Z undoes outside the text boxes', !(await page.inputValue('#editor')).includes('Undo me please'));
    await page.keyboard.press('Control+Shift+z');
    check('Ctrl+Shift+Z redoes', (await page.inputValue('#editor')).includes('Undo me please'));
    check('no page errors in undo flow', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // 16. History lists the start and the applied change; Restore goes back to the start
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'auto');
    await page.fill('#prompt', 'First change');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Proposed changes (1)');
    await page.click('button:has-text("Apply 1 file(s)")');
    await page.waitForSelector('text=Applied 1 file(s).');
    await page.click('#historyBtn');
    await page.waitForSelector('#historyDialog[open]');
    const items = await page.locator('#versionList li').count();
    check('history lists the start and the applied change', items === 2, `items=${items}`);
    await page.click('#versionList li:last-child button:has-text("Restore")');
    await page.click('#fileTree button:has-text("README.md")');
    check('restoring the start version reverts README', !(await page.inputValue('#editor')).includes('First change'));
    await page.close();
  }

  // 17. A typed edit becomes a version after a short pause, and undo reverts it
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.click('#fileTree button:has-text("README.md")');
    const original = await page.inputValue('#editor');
    await page.fill('#editor', 'typed by hand\n');
    await page.waitForTimeout(1200);
    await page.click('#undoBtn');
    check('undo reverts a typed edit', (await page.inputValue('#editor')) === original);
    await page.close();
  }

  // 18. Copy on an answer shows a confirmation
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'ask');
    await page.fill('#prompt', 'Copy this answer');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Demo mode. Your question');
    await page.click('.msg-row:has(.msg.agent) .msg-copy');
    await page.waitForSelector('.toast:has-text("Copied")', { timeout: 3000 });
    check('copy shows a confirmation', true);
    await page.close();
  }

  // 19. Duplicate a session: the copy is listed first, keeps the messages and becomes current
  {
    const page = await newPage();
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.selectOption('#mode', 'ask');
    await page.fill('#prompt', 'Original question');
    await page.click('#sendBtn');
    await page.waitForSelector('text=Demo mode. Your question');
    await page.click('.session-row .icon-btn');
    const titles = await page.locator('#sessionList .session-title').allTextContents();
    check('duplicate appears in the session list', titles.length === 2 && titles[0].startsWith('Copy of'), titles.join(' | '));
    check('the copy keeps its messages', (await page.locator('.msg.user').count()) === 1);
    await page.close();
  }

  // 20. Command palette: Ctrl+K, filter, Enter switches the theme; the choice survives a reload
  {
    const page = await newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.keyboard.press('Control+k');
    await page.waitForSelector('#palette[open]');
    await page.fill('#paletteInput', 'paper');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('palette').open);
    check('palette switches the theme to Paper', (await page.getAttribute('html', 'data-theme')) === 'paper');
    await page.reload();
    check('the theme survives a reload', (await page.getAttribute('html', 'data-theme')) === 'paper');
    check('no page errors in palette flow', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // 21. Phone: the Files tab shows the file list and hides the chat
  {
    const page = await newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.click('.tabs button[data-view="files"]');
    const filesShown = await page.isVisible('#fileTree');
    const chatHidden = !(await page.isVisible('#messages'));
    check('phone Files tab shows the file list and hides the chat', filesShown && chatHidden);
    await page.close();
  }

  // 22. Paste an Anthropic key: the list loads across two pages, newest first; the sheet filters and picks
  {
    const page = await newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let keySeen = null;
    await page.route((u) => u.pathname === '/v1/models' && u.hostname === 'api.anthropic.com', async (route) => {
      const url = new URL(route.request().url());
      keySeen = route.request().headers()['x-api-key'];
      const body = url.searchParams.get('after_id')
        ? { data: [{ type: 'model', id: 'claude-old-1', display_name: 'Claude Old 1', created_at: '2024-01-01T00:00:00Z' }],
            has_more: false, first_id: 'claude-old-1', last_id: 'claude-old-1' }
        : { data: [
            { type: 'model', id: 'claude-mid-2', display_name: 'Claude Mid 2', created_at: '2025-09-01T00:00:00Z' },
            { type: 'model', id: 'claude-new-9', display_name: 'Claude New 9', created_at: '2026-06-01T00:00:00Z' },
          ], has_more: true, first_id: 'claude-new-9', last_id: 'claude-mid-2' };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.click('#settingsBtn');
    await page.fill('#apiKey', 'sk-test-123');
    await page.locator('#apiKey').evaluate((el) => el.dispatchEvent(new Event('change')));
    await page.waitForFunction(() => document.getElementById('modelsNote').textContent.includes('3 models'));
    const options = await page.$$eval('#defaultModel option', (els) => els.map((o) => o.value));
    check('pasting a key loads every page of models, newest first', JSON.stringify(options) === JSON.stringify(['claude-new-9', 'claude-mid-2', 'claude-old-1']), options.join(','));
    check('the key goes in the x-api-key header', keySeen === 'sk-test-123', String(keySeen));
    await page.click('#saveSettings');
    await page.click('#modelTitle');
    await page.waitForSelector('#modelSheet[open]');
    const names = await page.$$eval('#modelList .model-id', (els) => els.map((e) => e.textContent));
    check('the model sheet lists the loaded models', names.length === 3, names.join(','));
    await page.fill('#modelSearch', 'old');
    const filtered = await page.$$eval('#modelList .model-id', (els) => els.map((e) => e.textContent));
    check('search narrows the list', JSON.stringify(filtered) === JSON.stringify(['claude-old-1']), filtered.join(','));
    await page.click('#modelList button:has-text("claude-old-1")');
    check('picking a model sets it on the session', (await page.textContent('#modelTitle')) === 'claude-old-1');
    // No chat exists yet, so the pick becomes the default that new sessions use
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('kodra.settings')).models.anthropic);
    check('with no chat yet, the pick is saved as the default model', stored === 'claude-old-1', stored);
    check('no page errors in model list flow', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // 23. Gemini's list uses "models/" ids: shown without the prefix, sent with the Bearer key
  {
    const page = await newPage();
    let auth = null;
    await page.route((u) => u.href.startsWith('https://generativelanguage.googleapis.com/v1beta/openai/models'), async (route) => {
      auth = route.request().headers()['authorization'];
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ object: 'list', data: [{ id: 'models/gemini-b', object: 'model' }, { id: 'models/gemini-a', object: 'model' }] }) });
    });
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.click('#settingsBtn');
    await page.selectOption('#settingsProvider', 'gemini');
    await page.fill('#apiKey', 'g-key');
    await page.locator('#apiKey').evaluate((el) => el.dispatchEvent(new Event('change')));
    await page.waitForFunction(() => document.getElementById('modelsNote').textContent.includes('2 models'));
    const options = await page.$$eval('#defaultModel option', (els) => els.map((o) => o.value));
    check('Gemini ids lose the models/ prefix', JSON.stringify(options) === JSON.stringify(['gemini-a', 'gemini-b']), options.join(','));
    check('the OpenAI-style list sends the Bearer key', auth === 'Bearer g-key', String(auth));
    await page.close();
  }

  // 24. A rejected key shows the provider's reason; a typed model id still works
  {
    const page = await newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route((u) => u.pathname === '/v1/models' && u.hostname === 'api.anthropic.com', async (route) => {
      await route.fulfill({ status: 401, contentType: 'application/json',
        body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) });
    });
    await page.goto(url);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.click('#settingsBtn');
    await page.fill('#apiKey', 'bad-key');
    await page.locator('#apiKey').evaluate((el) => el.dispatchEvent(new Event('change')));
    await page.waitForFunction(() => document.getElementById('modelsNote').textContent.includes('Could not load models'));
    const note = await page.textContent('#modelsNote');
    check('a rejected key shows the provider reason', note.includes('401'), note.slice(0, 90));
    await page.click('#saveSettings');
    await page.click('#modelTitle');
    await page.fill('#modelPick', 'my-own-model-id');
    await page.locator('#modelPick').evaluate((el) => el.dispatchEvent(new Event('change')));
    check('a typed model id still works when the list fails', (await page.textContent('#modelTitle')) === 'my-own-model-id');
    check('no page errors when the list fails', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  await browser.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
