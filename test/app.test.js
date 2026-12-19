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

test('project, session, upload, annotate, delete', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedacky-'));
  const server = createApp({ dataDir }).listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const json = (method, url, body, headers = {}) =>
    fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });

  const project = await (await json('POST', '/api/projects', { name: 'Demo' })).json();
  const sessions = `/api/projects/${project.id}/sessions`;
  const session = await (await json('POST', sessions, {})).json();

  const upload = (name, buf) => {
    const form = new FormData();
    form.append('files', new Blob([buf], { type: 'image/png' }), name);
    return fetch(`${base}${sessions}/${session.id}/shots`, { method: 'POST', body: form });
  };
  assert.equal((await upload('evil.png', Buffer.from('<svg onload=alert(1)>'))).status, 400);
  const [shot] = await (await upload('Login Übersicht.png', PNG)).json();
  assert.equal(shot.name, 'Login Übersicht.png');

  const shotUrl = `/api/projects/${project.id}/shots/${shot.id}`;
  const image = await fetch(`${base}${shotUrl}/image`);
  assert.equal(image.headers.get('content-type'), 'image/png');

  const annotations = [{ id: 'a', x: 1.4, y: 0, text: 'Bigger' }];
  const saved = await (await json('PUT', `${shotUrl}/annotations`, { annotations })).json();
  assert.equal(saved.annotations[0].x, 1);
  assert.equal((await json('PUT', `${shotUrl}/annotations`, { annotations: [{ id: 'b', x: 'no', y: 0 }] })).status, 400);

  assert.equal((await json('POST', '/api/projects', { name: 'x' }, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/projects/..%2F..%2Fetc`)).status, 404);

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
