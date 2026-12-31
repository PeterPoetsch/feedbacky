import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.js';
import { createAuth } from './auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_FILE_MB = 25;

class BadRequest extends Error {
  status = 400;
}

// Trust the file content, not the client's filename or mime type.
function imageExtension(buf) {
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

const cleanName = (value, fallback) => String(value ?? '').trim().slice(0, 120) || fallback;

function cleanAnnotations(list) {
  if (!Array.isArray(list) || list.length > 500) throw new BadRequest('Invalid annotations');
  const num = (v) => {
    if (!Number.isFinite(v)) throw new BadRequest('Invalid annotation coordinates');
    return Math.round(v);
  };
  return list.map((a) => {
    const out = { id: String(a.id).slice(0, 40), x: num(a.x), y: num(a.y), text: String(a.text ?? '').slice(0, 5000) };
    if (a.w !== undefined || a.h !== undefined) Object.assign(out, { w: num(a.w), h: num(a.h) });
    return out;
  });
}

export function createApp({ dataDir = path.join(here, 'data'), adminKey, adminEmail } = {}) {
  const store = createStore(dataDir);
  const auth = createAuth(dataDir, { adminKey, adminEmail });
  const app = express();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 100 },
    defParamCharset: 'utf8',
  });

  // Refuse requests that come from other websites
  // (cross-site form posts and DNS rebinding).
  app.use((req, res, next) => {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
    if (!process.env.HOST && !local.test(req.headers.host ?? '')) return res.status(403).json({ error: 'Forbidden host' });
    const { origin } = req.headers;
    if (origin && req.method !== 'GET' && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) {
      return res.status(403).json({ error: 'Forbidden origin' });
    }
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(path.join(here, 'public')));
  app.get('/vendor/jszip.js', (req, res) => res.sendFile(path.join(here, 'node_modules/jszip/dist/jszip.min.js')));

  // Everything under /api below this block needs a key.
  app.post('/api/login', auth.login);
  app.post('/api/logout', auth.logout);
  app.use('/api', auth.requireUser);
  app.get('/api/me', (req, res) => res.json(req.user));

  app.use('/api/keys', auth.requireAdmin);
  app.get('/api/keys', (req, res) => res.json(auth.listKeys()));
  app.post('/api/keys', (req, res) => res.status(201).json(auth.createKey(cleanName(req.body?.name, 'Unnamed key'))));
  app.delete('/api/keys/:id', (req, res) => {
    auth.revokeKey(req.params.id);
    res.status(204).end();
  });

  app.get('/api/projects', (req, res) => res.json(store.list()));
  app.post('/api/projects', (req, res) => res.status(201).json(store.createProject(cleanName(req.body?.name, 'Untitled project'))));
  app.get('/api/projects/:pid', (req, res) => res.json(store.get(req.params.pid)));
  app.patch('/api/projects/:pid', (req, res) => {
    res.json(store.renameProject(req.params.pid, cleanName(req.body?.name, 'Untitled project')));
  });
  app.delete('/api/projects/:pid', (req, res) => {
    store.deleteProject(req.params.pid);
    res.status(204).end();
  });

  app.post('/api/projects/:pid/sessions', (req, res) => {
    const name = cleanName(req.body?.name, `Session ${new Date().toLocaleString('sv').slice(0, 16)}`);
    res.status(201).json(store.createSession(req.params.pid, name));
  });
  app.patch('/api/projects/:pid/sessions/:sid', (req, res) => {
    const patch = {};
    if (req.body?.name !== undefined) patch.name = cleanName(req.body.name, 'Untitled session');
    if (req.body?.notes !== undefined) patch.notes = String(req.body.notes).slice(0, 10000);
    res.json(store.updateSession(req.params.pid, req.params.sid, patch));
  });
  app.delete('/api/projects/:pid/sessions/:sid', (req, res) => {
    store.deleteSession(req.params.pid, req.params.sid);
    res.status(204).end();
  });

  app.post('/api/projects/:pid/sessions/:sid/shots', upload.array('files'), (req, res) => {
    const { pid, sid } = req.params;
    store.getSession(pid, sid); // 404 before anything touches the disk
    const files = (req.files ?? []).map((f) => ({ ...f, ext: imageExtension(f.buffer) }));
    if (!files.length) throw new BadRequest('No files uploaded');
    const bad = files.find((f) => !f.ext);
    if (bad) throw new BadRequest(`Not a PNG, JPEG, GIF or WebP image: ${bad.originalname}`);
    files.sort((a, b) => a.originalname.localeCompare(b.originalname, undefined, { numeric: true }));
    const saved = files.map((f) => {
      const file = `${store.newId()}.${f.ext}`;
      fs.writeFileSync(path.join(store.imageDir(pid), file), f.buffer);
      return { file, name: cleanName(f.originalname, file) };
    });
    res.status(201).json(store.addShots(pid, sid, saved));
  });

  app.get('/api/projects/:pid/shots/:shotId/image', (req, res) => {
    const shot = store.getShot(req.params.pid, req.params.shotId);
    res.sendFile(shot.file, {
      root: store.imageDir(req.params.pid),
      cacheControl: false,
      headers: { 'Cache-Control': 'private, max-age=31536000, immutable' }, // private: no shared caches
    });
  });
  app.put('/api/projects/:pid/shots/:shotId/annotations', (req, res) => {
    res.json(store.setAnnotations(req.params.pid, req.params.shotId, cleanAnnotations(req.body?.annotations)));
  });
  app.delete('/api/projects/:pid/shots/:shotId', (req, res) => {
    store.deleteShot(req.params.pid, req.params.shotId);
    res.status(204).end();
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((err, req, res, next) => {
    const status = err instanceof multer.MulterError ? 400 : err.status ?? 500;
    if (status >= 500) console.error(err);
    const message = err.code === 'LIMIT_FILE_SIZE' ? `Each image must be ${MAX_FILE_MB} MB or smaller` : err.message;
    res.status(status).json({ error: status >= 500 ? 'Server error' : message });
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4400;
  const host = process.env.HOST || '127.0.0.1';
  createApp({
    dataDir: process.env.DATA_DIR,
    adminKey: process.env.ADMIN_KEY,
    adminEmail: process.env.ADMIN_EMAIL,
  }).listen(port, host, (err) => {
    if (err) throw err;
    console.log(`Feedacky running on http://localhost:${port}`);
  });
}
