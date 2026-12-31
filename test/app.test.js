import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { buildPrompt } from '../public/prompt.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpV3QAAAABJRU5ErkJggg==',
  'base64',
);

const ADMIN = { email: 'info@b-content.com', key: 'test-admin-key-123456' };

test('access keys', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedacky-'));
  const server = createApp({ dataDir, adminKey: ADMIN.key }).listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const call = (method, url, { body, cookie = '' } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: body && JSON.stringify(body),
    });
  const login = async (body) => {
    const res = await call('POST', '/api/login', { body });
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };

  for (const [method, url] of [['GET', '/api/projects'], ['POST', '/api/projects'], ['GET', '/api/keys'], ['GET', '/API/projects'], ['GET', '/api/projects/a/shots/b/image']]) {
    assert.equal((await call(method, url)).status, 401, `${method} ${url}`);
  }
  assert.equal((await login({ key: ADMIN.key })).status, 401); // the admin key needs the email
  assert.equal((await login({ key: ADMIN.key, email: 'other@example.com' })).status, 401);
  assert.equal((await login({ key: 'wrong', email: ADMIN.email })).status, 401);
  assert.equal((await login({})).status, 401);

  const admin = await login(ADMIN);
  assert.equal(admin.status, 200);
  const created = await (await call('POST', '/api/keys', { cookie: admin.cookie, body: { name: 'Anna' } })).json();
  const listed = await (await call('GET', '/api/keys', { cookie: admin.cookie })).text();
  assert.match(listed, /Anna/);
  assert.doesNotMatch(listed, /hash/);
  assert.ok(!fs.readFileSync(path.join(dataDir, 'auth.json'), 'utf8').includes(created.key));

  const user = await login({ key: created.key });
  assert.equal((await call('POST', '/api/projects', { cookie: user.cookie, body: { name: 'By key' } })).status, 201);
  assert.equal((await call('POST', '/api/keys', { cookie: user.cookie, body: { name: 'x' } })).status, 403);
  const forged = user.cookie.replace(/=[^.]+/, '=admin');
  assert.equal((await call('GET', '/api/keys', { cookie: forged })).status, 401);

  assert.equal((await call('DELETE', `/api/keys/${created.id}`, { cookie: admin.cookie })).status, 204);
  assert.equal((await call('GET', '/api/projects', { cookie: user.cookie })).status, 401);
  assert.equal((await login({ key: created.key })).status, 401);
});

test('project, session, upload, annotate, delete', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedacky-'));
  const server = createApp({ dataDir, adminKey: ADMIN.key }).listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const signedIn = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ADMIN),
  });
  const auth = { Cookie: signedIn.headers.get('set-cookie').split(';')[0] };
  const json = (method, url, body, headers = {}) =>
    fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...auth, ...headers }, body: body && JSON.stringify(body) });

  const project = await (await json('POST', '/api/projects', { name: 'Demo' })).json();
  const sessions = `/api/projects/${project.id}/sessions`;
  const session = await (await json('POST', sessions, {})).json();

  const upload = (name, buf) => {
    const form = new FormData();
    form.append('files', new Blob([buf], { type: 'image/png' }), name);
    return fetch(`${base}${sessions}/${session.id}/shots`, { method: 'POST', headers: auth, body: form });
  };
  assert.equal((await upload('evil.png', Buffer.from('<svg onload=alert(1)>'))).status, 400);
  const [shot] = await (await upload('Login Übersicht.png', PNG)).json();
  assert.equal(shot.name, 'Login Übersicht.png');

  const shotUrl = `/api/projects/${project.id}/shots/${shot.id}`;
  const image = await fetch(`${base}${shotUrl}/image`, { headers: auth });
  assert.equal(image.headers.get('content-type'), 'image/png');

  const annotations = [{ id: 'a', x: 1.4, y: 0, text: 'Bigger' }];
  const saved = await (await json('PUT', `${shotUrl}/annotations`, { annotations })).json();
  assert.equal(saved.annotations[0].x, 1);
  assert.equal((await json('PUT', `${shotUrl}/annotations`, { annotations: [{ id: 'b', x: 'no', y: 0 }] })).status, 400);

  assert.equal((await json('POST', '/api/projects', { name: 'x' }, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/projects/..%2F..%2Fetc`, { headers: auth })).status, 404);

  assert.equal((await json('DELETE', `${sessions}/${session.id}`)).status, 204);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, project.id, 'images')), []);
});

test('prompt contains numbered comments, locations and image links', () => {
  const shot = {
    name: 'Login page.png',
    annotations: [
      { x: 10, y: 10, text: 'Logo is too small' },
      { x: 500, y: 300, w: 200, h: 100, text: 'Align this\nwith the header' },
    ],
  };
  const md = buildPrompt({
    project: { name: 'Demo' },
    session: { name: 'Round 1', notes: 'Vue 3 app' },
    entries: [{ shot, index: 0, width: 1200, height: 700 }],
  });
  assert.match(md, /## Context\n\nVue 3 app/);
  assert.match(md, /!\[Screen 1\]\(images\/01-login-page\.png\)/);
  assert.match(md, /1\. Logo is too small\n {3}_Location: point at x=10, y=10; top left_/);
  assert.match(md, /2\. Align this\n {3}with the header\n {3}_Location: box from x=500, y=300, size 200×100; center_/);
});
