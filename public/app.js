import { h, api, toast, imageUrl, commentCount, plural, uploadShots, imageFiles, pickImages } from './util.js';
import { openEditor } from './editor.js';

const root = document.getElementById('app');
let cleanup = () => {};
let renderId = 0;
let me = null; // { role: 'admin' | 'user' } once signed in

const date = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** Runs an action and shows its error instead of failing silently. */
export async function attempt(fn) {
  try {
    await fn();
  } catch (err) {
    toast(err.message, true);
  }
}

function topbar(crumbs, ...actions) {
  return h(
    'header',
    { class: 'topbar' },
    h('a', { class: 'brand', href: '#/' }, h('span', { class: 'logo' }, '1'), 'Feedacky'),
    h('nav', { class: 'crumbs' }, crumbs.map(([label, href]) => h('a', { href }, label))),
    h('div', { class: 'spacer' }),
    actions,
    me?.role === 'admin' && h('a', { class: 'nav-link', href: '#/keys' }, 'Keys'),
    me && h('button', { class: 'ghost', onclick: () => attempt(signOut) }, 'Sign out'),
  );
}

async function signOut() {
  await api('/api/logout', { method: 'POST' });
  me = null;
  route();
}

function loginView() {
  const key = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
  const email = h('input', { type: 'email', autocomplete: 'username' });
  const submit = (e) => {
    e.preventDefault();
    attempt(async () => {
      me = await api('/api/login', { method: 'POST', body: { key: key.value, email: email.value } });
      route();
    });
  };
  root.replaceChildren(
    topbar([]),
    h(
      'main',
      { class: 'page' },
      h(
        'form',
        { class: 'login', onsubmit: submit },
        h('h1', {}, 'Enter your key'),
        h('label', {}, 'Key', key),
        h('label', {}, 'Email (admin only)', email),
        h('button', { class: 'primary' }, 'Sign in'),
      ),
    ),
  );
  key.focus();
}

async function keysView(isCurrent, created) {
  const keys = await api('/api/keys');
  if (!isCurrent()) return;

  const create = async () => {
    const name = prompt('Who is this key for?');
    if (!name?.trim()) return;
    const entry = await api('/api/keys', { method: 'POST', body: { name } });
    await keysView(isCurrent, entry);
  };
  const revoke = async (k) => {
    if (!confirm(`Revoke the key for "${k.name}"? It stops working immediately.`)) return;
    await api(`/api/keys/${k.id}`, { method: 'DELETE' });
    await keysView(isCurrent);
  };
  const copy = async () => {
    await navigator.clipboard.writeText(created.key);
    toast('Key copied');
  };

  root.replaceChildren(
    topbar([['Keys', '#/keys']], h('button', { class: 'primary', onclick: () => attempt(create) }, 'New key')),
    h(
      'main',
      { class: 'page' },
      h('h1', {}, 'Keys'),
      created &&
        h(
          'div',
          { class: 'new-key' },
          h('p', {}, `Key for "${created.name}". Copy it now, it is not shown again.`),
          h('code', {}, created.key),
          h('button', { onclick: () => attempt(copy) }, 'Copy'),
        ),
      keys.length
        ? h('ul', { class: 'keys' }, keys.map((k) =>
            h('li', {}, h('strong', {}, k.name), h('span', {}, date(k.createdAt)), h('button', { class: 'ghost danger', onclick: () => attempt(() => revoke(k)) }, 'Revoke')),
          ))
        : h('p', {}, 'No keys yet. Create one for each person who should have access.'),
    ),
  );
}

/** Drop and paste images anywhere on the page. Returns an unsubscribe function. */
export function onImages(handler) {
  const hasFiles = (e) => e.dataTransfer?.types.includes('Files');
  const over = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.add('dragging');
  };
  const leave = (e) => {
    if (!e.relatedTarget) document.body.classList.remove('dragging');
  };
  const drop = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.remove('dragging');
    const files = imageFiles(e.dataTransfer.files);
    if (files.length) attempt(() => handler(files));
    else toast('Only PNG, JPEG, GIF and WebP images can be uploaded', true);
  };
  const paste = (e) => {
    const files = imageFiles(e.clipboardData?.files);
    if (!files.length) return;
    e.preventDefault();
    const stamp = new Date().toLocaleTimeString('sv').replaceAll(':', '-');
    attempt(() => handler(files.map((f, i) => new File([f], `pasted-${stamp}-${i + 1}.${f.type.split('/')[1]}`, { type: f.type }))));
  };
  const events = { dragover: over, dragleave: leave, drop, paste };
  for (const [name, fn] of Object.entries(events)) window.addEventListener(name, fn);
  return () => {
    for (const [name, fn] of Object.entries(events)) window.removeEventListener(name, fn);
    document.body.classList.remove('dragging');
  };
}

const cover = (pid, shot) =>
  shot
    ? h('div', { class: 'cover' }, h('img', { src: imageUrl(pid, shot), loading: 'lazy', alt: '' }))
    : h('div', { class: 'cover empty' }, 'No screenshots');

function card({ href, preview, title, meta, onRename, onDelete }) {
  return h(
    'article',
    { class: 'card' },
    h('a', { href }, preview, h('h3', {}, title), h('p', {}, meta)),
    h(
      'div',
      { class: 'card-actions' },
      h('button', { class: 'ghost', onclick: () => attempt(onRename) }, 'Rename'),
      h('button', { class: 'ghost danger', onclick: () => attempt(onDelete) }, 'Delete'),
    ),
  );
}

async function projectsView(isCurrent) {
  const projects = await api('/api/projects');
  if (!isCurrent()) return;

  const create = async () => {
    const name = prompt('Project name');
    if (!name?.trim()) return;
    const project = await api('/api/projects', { method: 'POST', body: { name } });
    location.hash = `#/p/${project.id}`;
  };

  const cards = projects.map((p) => {
    const shots = p.sessions.flatMap((s) => s.shots);
    return card({
      href: `#/p/${p.id}`,
      preview: cover(p.id, p.sessions.find((s) => s.shots.length)?.shots[0]),
      title: p.name,
      meta: `${plural(p.sessions.length, 'session')} · ${plural(shots.length, 'screen')} · ${plural(commentCount(shots), 'comment')} · ${date(p.updatedAt)}`,
      onRename: async () => {
        const name = prompt('Project name', p.name);
        if (!name?.trim()) return;
        await api(`/api/projects/${p.id}`, { method: 'PATCH', body: { name } });
        route();
      },
      onDelete: async () => {
        if (!confirm(`Delete project "${p.name}" with all its sessions and screenshots?`)) return;
        await api(`/api/projects/${p.id}`, { method: 'DELETE' });
        route();
      },
    });
  });

  root.replaceChildren(
    topbar([], h('button', { class: 'primary', onclick: () => attempt(create) }, 'New project')),
    h(
      'main',
      { class: 'page' },
      h('h1', {}, 'Projects'),
      cards.length
        ? h('div', { class: 'grid' }, cards)
        : h('div', { class: 'empty-state' }, h('p', {}, 'No projects yet.'), h('button', { class: 'primary', onclick: () => attempt(create) }, 'Create your first project')),
    ),
  );
}

async function projectView(isCurrent, pid) {
  const project = await api(`/api/projects/${pid}`);
  if (!isCurrent()) return;

  const newSession = async (files) => {
    const session = await api(`/api/projects/${pid}/sessions`, { method: 'POST', body: {} });
    try {
      toast(`Uploading ${plural(files.length, 'image')}…`);
      await uploadShots(pid, session.id, files);
    } catch (err) {
      await api(`/api/projects/${pid}/sessions/${session.id}`, { method: 'DELETE' });
      throw err;
    }
    location.hash = `#/p/${pid}/s/${session.id}`;
  };
  const choose = () => attempt(async () => {
    const files = await pickImages();
    if (files.length) await newSession(files);
  });

  const cards = project.sessions.map((s) =>
    card({
      href: `#/p/${pid}/s/${s.id}`,
      preview: cover(pid, s.shots[0]),
      title: s.name,
      meta: `${plural(s.shots.length, 'screen')} · ${plural(commentCount(s.shots), 'comment')} · ${date(s.createdAt)}`,
      onRename: async () => {
        const name = prompt('Session name', s.name);
        if (!name?.trim()) return;
        await api(`/api/projects/${pid}/sessions/${s.id}`, { method: 'PATCH', body: { name } });
        route();
      },
      onDelete: async () => {
        if (!confirm(`Delete session "${s.name}" with its screenshots and comments?`)) return;
        await api(`/api/projects/${pid}/sessions/${s.id}`, { method: 'DELETE' });
        route();
      },
    }),
  );

  root.replaceChildren(
    topbar([[project.name, `#/p/${pid}`]]),
    h(
      'main',
      { class: 'page' },
      h('h1', {}, project.name),
      h(
        'button',
        { class: 'dropzone', onclick: choose },
        h('strong', {}, 'New session'),
        h('span', {}, 'Drop screenshots here, paste them with ⌘V / Ctrl+V, or click to choose files'),
      ),
      h('div', { class: 'grid' }, cards),
    ),
  );
  cleanup = onImages(newSession);
}

export async function route() {
  const id = ++renderId;
  const isCurrent = () => id === renderId;
  cleanup();
  cleanup = () => {};
  const [, pid, sid] = location.hash.match(/^#\/p\/([a-f0-9]+)(?:\/s\/([a-f0-9]+))?/) ?? [];
  try {
    me ??= await api('/api/me');
    if (!isCurrent()) return;
    if (location.hash === '#/keys') await keysView(isCurrent);
    else if (sid) {
      const close = await openEditor(root, pid, sid, isCurrent);
      if (close && isCurrent()) cleanup = close;
      else close?.();
    } else if (pid) await projectView(isCurrent, pid);
    else await projectsView(isCurrent);
  } catch (err) {
    if (!isCurrent()) return;
    if (err.status === 401) {
      me = null;
      loginView();
      return;
    }
    root.replaceChildren(topbar([]), h('main', { class: 'page' }, h('p', {}, err.message), h('a', { href: '#/' }, 'Back to projects')));
  }
}

window.addEventListener('hashchange', route);
route();
