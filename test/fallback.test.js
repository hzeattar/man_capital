'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = 'temp-pass-123';
const { createApp } = require('../server');

test('المساعد بيجرب الموديل التالي لو الأول زحمة', async (t) => {
  const tried = [];
  const ai = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
      const { model } = JSON.parse(body); tried.push(model);
      res.writeHead(model === 'busy' ? 429 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(model === 'busy' ? { error: { message: 'busy' } } : { choices: [{ message: { content: 'تمام' } }] }));
    });
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesabat-'));
  const app = createApp(path.join(dir, 'a.db'));
  for (const s of [ai, app]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => { for (const s of [ai, app]) { s.close(); s.closeAllConnections(); } fs.rmSync(dir, { recursive: true, force: true }); });
  Object.assign(process.env, { AI_API_KEY: 'k', AI_MODEL: 'busy, good', AI_BASE_URL: `http://127.0.0.1:${ai.address().port}` });

  let cookie = '';
  const call = async (url, body) => {
    const res = await fetch(`http://127.0.0.1:${app.address().port}/api${url}`, { method: 'POST', headers: { 'X-App': '1', cookie }, body: JSON.stringify(body) });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return [res.status, await res.json()];
  };
  await call('/login', { username: 'admin', password: 'temp-pass-123' });
  await call('/password', { current: 'temp-pass-123', next: 'new-pass-456' });
  const ask = () => call('/chat', { messages: [{ role: 'user', content: 'x' }] });
  assert.deepEqual(await ask(), [200, { reply: 'تمام' }]);
  assert.deepEqual(tried, ['busy', 'good']);
  process.env.AI_MODEL = 'busy';
  assert.equal((await ask())[0], 429);
});
