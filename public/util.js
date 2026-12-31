// Tiny DOM + API helpers. h() never parses HTML, so user text is always inert.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export async function api(url, { method = 'GET', body } = {}) {
  const isForm = body instanceof FormData;
  const res = await fetch(url, {
    method,
    headers: body && !isForm ? { 'Content-Type': 'application/json' } : undefined,
    body: body && !isForm ? JSON.stringify(body) : body,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `Request failed (${res.status})`), { status: res.status });
  return data;
}

let toastTimer;
export function toast(message, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = isError ? 'show error' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ''), isError ? 6000 : 2500);
}

export const imageUrl = (pid, shot) => `/api/projects/${pid}/shots/${shot.id}/image`;
export const commentCount = (shots) => shots.reduce((sum, s) => sum + s.annotations.length, 0);
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export async function uploadShots(pid, sid, files) {
  const form = new FormData();
  for (const file of files) form.append('files', file, file.name);
  return api(`/api/projects/${pid}/sessions/${sid}/shots`, { method: 'POST', body: form });
}

export const imageFiles = (list) => [...(list ?? [])].filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type));

export function pickImages() {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', multiple: true, accept: 'image/png,image/jpeg,image/gif,image/webp' });
    input.addEventListener('change', () => resolve(imageFiles(input.files)));
    input.click();
  });
}
