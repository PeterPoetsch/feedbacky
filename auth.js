// Access keys. data/admin-key.txt holds the fixed admin key, data/auth.json the
// created keys (as hashes only) and the secret that signs the session cookies.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const COOKIE = 'feedacky_session';
const SESSION_DAYS = 30;
const MIN_ADMIN_KEY = 16;
const DEFAULT_ADMIN_EMAIL = 'info@b-content.com';

const fail = (status, message) => Object.assign(new Error(message), { status });
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
// Hashing first gives equal lengths, which timingSafeEqual needs.
const same = (a, b) => crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

export function createAuth(root, { adminKey, adminEmail } = {}) {
  const email = (adminEmail || DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
  const stateFile = path.join(root, 'auth.json');
  const adminFile = path.join(root, 'admin-key.txt');

  function save(state) {
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  }

  if (!adminKey) {
    if (!fs.existsSync(adminFile)) {
      fs.writeFileSync(adminFile, `${crypto.randomBytes(24).toString('base64url')}\n`, { mode: 0o600 });
      console.log(`Admin key created in ${adminFile}`);
    }
    adminKey = fs.readFileSync(adminFile, 'utf8');
  }
  adminKey = adminKey.trim();
  if (adminKey.length < MIN_ADMIN_KEY) throw new Error(`The admin key needs at least ${MIN_ADMIN_KEY} characters`);

  if (!fs.existsSync(stateFile)) save({ secret: crypto.randomBytes(32).toString('hex'), keys: [] });
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));

  // The admin key is part of the signature, so changing it signs everyone out.
  const sign = (payload) => crypto.createHmac('sha256', state.secret + adminKey).update(payload).digest('hex');

  function currentUser(req) {
    const cookie = (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
    const [id, expires, signature] = cookie?.slice(COOKIE.length + 1).split('.') ?? [];
    if (!signature || !same(signature, sign(`${id}.${expires}`)) || Number(expires) < Date.now()) return null;
    if (id === 'admin') return { role: 'admin' };
    return state.keys.some((k) => k.id === id) ? { role: 'user' } : null; // revoked keys stop working at once
  }

  const cookieOptions = (req) => ({ httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });

  return {
    login(req, res) {
      const key = String(req.body?.key ?? '').trim();
      const givenEmail = String(req.body?.email ?? '').trim().toLowerCase();
      let id;
      if (givenEmail) {
        if (givenEmail === email && same(key, adminKey)) id = 'admin';
      } else {
        id = state.keys.find((k) => k.hash === sha256(key))?.id;
      }
      if (!id) throw fail(401, 'Wrong key or email');
      const maxAge = SESSION_DAYS * 24 * 60 * 60 * 1000;
      const payload = `${id}.${Date.now() + maxAge}`;
      res.cookie(COOKIE, `${payload}.${sign(payload)}`, { ...cookieOptions(req), maxAge });
      res.json({ role: id === 'admin' ? 'admin' : 'user' });
    },

    logout(req, res) {
      res.clearCookie(COOKIE, cookieOptions(req));
      res.status(204).end();
    },

    requireUser(req, res, next) {
      req.user = currentUser(req);
      next(req.user ? undefined : fail(401, 'Sign in with a key first'));
    },

    requireAdmin(req, res, next) {
      next(req.user?.role === 'admin' ? undefined : fail(403, 'Only the admin can manage keys'));
    },

    listKeys: () => state.keys.map(({ id, name, createdAt }) => ({ id, name, createdAt })),

    /** The only time the key itself is available. */
    createKey(name) {
      const key = crypto.randomBytes(18).toString('base64url');
      const entry = { id: crypto.randomBytes(6).toString('hex'), name, createdAt: new Date().toISOString() };
      state.keys.unshift({ ...entry, hash: sha256(key) });
      save(state);
      return { ...entry, key };
    },

    revokeKey(id) {
      if (!state.keys.some((k) => k.id === id)) throw fail(404, 'Key not found');
      state.keys = state.keys.filter((k) => k.id !== id);
      save(state);
    },
  };
}
