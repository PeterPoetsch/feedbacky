import { h, api, toast, imageUrl, commentCount, plural, uploadShots, pickImages } from './util.js';
import { exportZip, copyPrompt } from './export.js';
import { attempt, onImages } from './app.js';

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
const DRAG_THRESHOLD = 6; // screen px: less is a pin, more is a box
const clamp = (v, min, max) => Math.min(Math.max(v, min), max);

// Saves run one after another, so an older request can never overwrite a newer one.
// Shared across editor instances so a reopened session waits for pending writes.
let saveQueue = Promise.resolve();
let unsaved = 0;
window.addEventListener('beforeunload', (e) => {
  if (unsaved) e.preventDefault();
});

export async function openEditor(root, pid, sid, isCurrent) {
  await saveQueue;
  const project = await api(`/api/projects/${pid}`);
  if (!isCurrent()) return null;
  const session = project.sessions.find((s) => s.id === sid);
  if (!session) throw new Error('Session not found');

  const sessionUrl = `/api/projects/${pid}/sessions/${sid}`;
  const wanted = new URLSearchParams(location.hash.split('?')[1]).get('shot');
  let index = Math.max(0, session.shots.findIndex((s) => s.id === wanted));
  let selected = null; // annotation id
  let view = { scale: 1, x: 0, y: 0 };
  let natural = { w: 0, h: 0 };
  let drag = null;
  let spaceDown = false;
  let closed = false;

  const shot = () => session.shots[index];
  const annotation = () => shot()?.annotations.find((a) => a.id === selected);

  // ---------- DOM ----------
  const saveState = h('span', { class: 'save-state' });
  const counter = h('span', { class: 'counter' });
  const zoomLabel = h('button', { class: 'zoom-label', title: 'Actual size (1)', onclick: () => zoomTo(1) });
  const strip = h('aside', { class: 'strip' });
  const image = h('img', { class: 'shot', draggable: false, alt: '' });
  const markers = h('div', { class: 'markers' });
  const world = h('div', { class: 'world' }, image, markers);
  const popoverText = h('textarea', { rows: 3, placeholder: 'What should change here?' });
  const popoverTitle = h('span', { class: 'badge' });
  const popover = h(
    'div',
    { class: 'popover', hidden: true },
    h('div', { class: 'popover-head' }, popoverTitle, h('div', { class: 'spacer' }),
      h('button', { class: 'ghost danger', onclick: () => remove(selected) }, 'Delete'),
      h('button', { class: 'primary small', onclick: () => select(null), title: 'Enter' }, 'Done')),
    popoverText,
  );
  const dropHint = h('div', { class: 'drop-hint' }, 'This session is empty. Drop or paste screenshots here.');
  const stage = h('div', { class: 'stage', tabIndex: 0 }, world, popover, dropHint);
  const overview = h('div', { class: 'overview', hidden: true });
  const list = h('ol', { class: 'comments' });
  const notes = h('textarea', {
    rows: 3,
    value: session.notes,
    placeholder: 'Context for the whole session, e.g. tech stack or goal. Added to the prompt.',
    onchange: () => {
      session.notes = notes.value;
      persist(sessionUrl, { method: 'PATCH', body: { notes: notes.value } });
    },
  });

  const button = (label, title, onclick, cls = '') => h('button', { class: cls, title, onclick }, label);

  root.replaceChildren(
    h(
      'div',
      { class: 'editor' },
      h(
        'header',
        { class: 'topbar' },
        h('a', { class: 'brand', href: '#/' }, h('span', { class: 'logo' }, '1'), 'Feedacky'),
        h('nav', { class: 'crumbs' }, h('a', { href: `#/p/${pid}` }, project.name), h('span', {}, session.name)),
        saveState,
        h('div', { class: 'spacer' }),
        h('div', { class: 'group' },
          button('‹', 'Previous screen (←)', () => go(index - 1)),
          counter,
          button('›', 'Next screen (→)', () => go(index + 1)),
          button('Overview', 'All screens (G)', () => toggleOverview())),
        h('div', { class: 'group' },
          button('−', 'Zoom out (-)', () => zoomTo(view.scale / 1.25)),
          zoomLabel,
          button('+', 'Zoom in (+)', () => zoomTo(view.scale * 1.25)),
          button('Fit', 'Fit screen (0)', () => fit()),
          button('Width', 'Fit width (W)', () => fit(true))),
        h('div', { class: 'group' },
          button('Copy prompt', 'Copy all comments as markdown', () => attempt(async () => {
            commitSelection();
            await copyPrompt(project, session);
            toast('Prompt copied');
          })),
          button('This screen', 'Download this screen + markdown', () => download(shot() && [shot()])),
          button('Download all', 'Download all screens + markdown', () => download(session.shots), 'primary')),
      ),
      strip,
      stage,
      h(
        'aside',
        { class: 'side' },
        h('h2', {}, 'Comments'),
        list,
        h('h2', {}, 'Session context'),
        notes,
        h('p', { class: 'hint' }, 'Click to pin · drag to draw a box · ⌘/Ctrl + scroll or pinch to zoom · scroll or Space + drag to pan · ← → screens · G overview · Tab next comment · Del remove'),
      ),
      overview,
    ),
  );

  // ---------- saving ----------
  function persist(url, options) {
    unsaved++;
    saveState.textContent = 'Saving…';
    saveState.classList.remove('error');
    saveQueue = saveQueue.then(async () => {
      try {
        await api(url, options);
        if (!--unsaved) saveState.textContent = 'Saved';
      } catch (err) {
        unsaved--;
        saveState.textContent = 'Not saved';
        saveState.classList.add('error');
        toast(`Could not save: ${err.message}`, true);
      }
    });
  }

  let saveTimer = null;
  let dirtyShot = null;
  function flush() {
    clearTimeout(saveTimer);
    if (!dirtyShot) return;
    persist(`/api/projects/${pid}/shots/${dirtyShot.id}/annotations`, {
      method: 'PUT',
      body: { annotations: dirtyShot.annotations },
    });
    dirtyShot = null;
  }
  function save(delay = 0) {
    if (dirtyShot && dirtyShot !== shot()) flush();
    dirtyShot = shot();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, delay);
  }

  // ---------- rendering ----------
  function renderStrip() {
    strip.replaceChildren(
      ...session.shots.map((s, i) =>
        h('button', { class: `thumb${i === index ? ' active' : ''}`, title: s.name, onclick: () => go(i) },
          h('img', { src: imageUrl(pid, s), loading: 'lazy', alt: s.name }),
          h('span', { class: 'num' }, String(i + 1)),
          s.annotations.length > 0 && h('span', { class: 'badge' }, String(s.annotations.length)))),
      h('button', { class: 'thumb add', title: 'Add screenshots', onclick: () => attempt(async () => addFiles(await pickImages())) }, '+'),
    );
    strip.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    counter.textContent = session.shots.length ? `${index + 1} / ${session.shots.length}` : '0 / 0';
  }

  function renderMarkers(draft) {
    const items = shot()?.annotations ?? [];
    const nodes = [];
    items.forEach((a, i) => {
      const active = a.id === selected ? ' active' : '';
      if (a.w !== undefined) {
        nodes.push(h('div', { class: `box${active}`, style: `left:${a.x}px;top:${a.y}px;width:${a.w}px;height:${a.h}px` }));
      }
      nodes.push(h('button', { class: `pin${active}`, style: `left:${a.x}px;top:${a.y}px`, 'data-id': a.id, title: a.text }, String(i + 1)));
    });
    if (draft) nodes.push(h('div', { class: 'box draft', style: `left:${draft.x}px;top:${draft.y}px;width:${draft.w}px;height:${draft.h}px` }));
    markers.replaceChildren(...nodes);
  }

  function renderList() {
    const items = shot()?.annotations ?? [];
    list.replaceChildren(
      ...items.map((a, i) =>
        h('li', { class: a.id === selected ? 'active' : '', onclick: () => select(a.id, true) },
          h('span', { class: 'badge' }, String(i + 1)),
          h('p', {}, a.text || h('em', {}, 'No text yet')),
          h('button', { class: 'ghost danger', title: 'Delete comment', onclick: (e) => { e.stopPropagation(); remove(a.id); } }, '×'))),
    );
    if (!items.length) list.append(h('li', { class: 'none' }, 'Click on the screenshot to add a comment.'));
  }

  function renderAll() {
    renderStrip();
    renderMarkers();
    renderList();
    placePopover();
  }

  // ---------- zoom and pan ----------
  function applyView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    // Pins and box borders keep a constant size on screen.
    world.style.setProperty('--inv', 1 / view.scale);
    image.classList.toggle('pixelated', view.scale >= 3);
    zoomLabel.textContent = `${Math.round(view.scale * 100)}%`;
    placePopover();
  }

  function fit(widthOnly = false) {
    if (!natural.w) return;
    const pad = 32;
    const { clientWidth: cw, clientHeight: ch } = stage;
    const byWidth = (cw - pad * 2) / natural.w;
    const scale = clamp(Math.min(widthOnly ? byWidth : Math.min(byWidth, (ch - pad * 2) / natural.h), 1), MIN_ZOOM, MAX_ZOOM);
    view = { scale, x: (cw - natural.w * scale) / 2, y: widthOnly ? pad : (ch - natural.h * scale) / 2 };
    applyView();
  }

  function zoomTo(next, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) {
    const scale = clamp(next, MIN_ZOOM, MAX_ZOOM);
    const k = scale / view.scale;
    view = { scale, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k };
    applyView();
  }

  function reveal(a) {
    const x = view.x + a.x * view.scale;
    const y = view.y + a.y * view.scale;
    const { clientWidth: cw, clientHeight: ch } = stage;
    if (x < 20 || x > cw - 20 || y < 20 || y > ch - 20) {
      view.x += cw / 2 - x;
      view.y += ch / 3 - y;
      applyView();
    }
  }

  // ---------- comments ----------
  function placePopover() {
    const a = annotation();
    popover.hidden = !a;
    if (!a) return;
    const { clientWidth: cw, clientHeight: ch } = stage;
    const left = view.x + a.x * view.scale;
    const top = view.y + a.y * view.scale;
    const right = left + (a.w ?? 0) * view.scale;
    const bottom = top + (a.h ?? 0) * view.scale;
    const w = popover.offsetWidth;
    const hgt = popover.offsetHeight;
    // Stay next to the marked area, not on top of it: right, left, below, above.
    let x = right + 22;
    let y = top - 16;
    if (x + w > cw) x = left - 22 - w;
    if (x < 0 && a.w !== undefined) {
      x = left;
      y = bottom + hgt + 8 <= ch ? bottom + 8 : top - hgt - 22;
    }
    popover.style.left = `${clamp(x, 8, Math.max(8, cw - w - 8))}px`;
    popover.style.top = `${clamp(y, 8, Math.max(8, ch - hgt - 8))}px`;
  }

  /** Closes the open comment. A comment left without text is dropped. */
  function commitSelection() {
    const a = annotation();
    if (a && !a.text.trim()) {
      shot().annotations = shot().annotations.filter((x) => x !== a);
      save();
    }
    selected = null;
    flush();
  }

  function select(id, show = false) {
    if (id !== selected) commitSelection();
    selected = id;
    const a = annotation();
    renderStrip();
    renderMarkers();
    renderList();
    if (a) {
      popoverTitle.textContent = String(shot().annotations.indexOf(a) + 1);
      popoverText.value = a.text;
      if (show) reveal(a);
      placePopover();
      popoverText.focus();
    } else {
      placePopover();
      stage.focus({ preventScroll: true });
    }
  }

  function add(geometry) {
    commitSelection();
    const a = { id: Math.random().toString(36).slice(2, 10), text: '', ...geometry };
    shot().annotations.push(a);
    save();
    select(a.id);
  }

  function remove(id) {
    if (!id) return;
    shot().annotations = shot().annotations.filter((a) => a.id !== id);
    if (selected === id) selected = null;
    save();
    renderAll();
    stage.focus({ preventScroll: true });
  }

  popoverText.addEventListener('input', () => {
    const a = annotation();
    if (!a) return;
    a.text = popoverText.value;
    save(500);
    renderList();
    renderStrip();
  });
  popoverText.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
      e.preventDefault();
      select(null);
    }
  });

  // ---------- screens ----------
  function show() {
    const current = shot();
    dropHint.hidden = !!current;
    world.hidden = true;
    natural = { w: 0, h: 0 };
    renderAll();
    if (!current) {
      image.removeAttribute('src');
      zoomLabel.textContent = '–';
      return;
    }
    history.replaceState(null, '', `#/p/${pid}/s/${sid}?shot=${current.id}`);
    image.src = imageUrl(pid, current);
    image.alt = current.name;
  }

  image.addEventListener('load', () => {
    natural = { w: image.naturalWidth, h: image.naturalHeight };
    world.style.width = `${natural.w}px`;
    world.style.height = `${natural.h}px`;
    image.width = natural.w;
    image.height = natural.h;
    world.hidden = false;
    // Tall full-page captures are unreadable when fitted whole, so fit them by width.
    fit(natural.h / natural.w > 2);
    // Preload the neighbours so flipping through screens is instant.
    for (const s of [session.shots[index + 1], session.shots[index - 1]]) if (s) new Image().src = imageUrl(pid, s);
  });

  function go(next) {
    if (next < 0 || next >= session.shots.length) return;
    toggleOverview(false);
    if (next === index) return;
    commitSelection();
    index = next;
    // Without this, the old image's size would stick to the new one.
    image.removeAttribute('width');
    image.removeAttribute('height');
    show();
  }

  function toggleOverview(open = overview.hidden) {
    overview.hidden = !open;
    if (!open) return;
    commitSelection();
    renderAll();
    overview.replaceChildren(
      ...session.shots.map((s, i) =>
        h('article', { class: `card${i === index ? ' active' : ''}` },
          h('button', { class: 'card-open', onclick: () => go(i) },
            h('div', { class: 'cover' }, h('img', { src: imageUrl(pid, s), loading: 'lazy', alt: '' })),
            h('h3', {}, `${i + 1}. ${s.name}`),
            h('p', {}, plural(s.annotations.length, 'comment'))),
          h('div', { class: 'card-actions' },
            h('button', { class: 'ghost danger', onclick: () => attempt(() => deleteShot(i)) }, 'Delete')))),
    );
    overview.querySelector('.active button')?.focus();
  }

  async function deleteShot(i) {
    const target = session.shots[i];
    if (!confirm(`Delete "${target.name}" and its ${plural(target.annotations.length, 'comment')}?`)) return;
    flush();
    await saveQueue;
    await api(`/api/projects/${pid}/shots/${target.id}`, { method: 'DELETE' });
    session.shots.splice(i, 1);
    if (index > i || index >= session.shots.length) index = Math.max(0, index - 1);
    show();
    overview.hidden = true;
    if (session.shots.length) toggleOverview(true);
  }

  async function addFiles(files) {
    if (!files.length) return;
    commitSelection();
    toast(`Uploading ${plural(files.length, 'image')}…`);
    const added = await uploadShots(pid, sid, files);
    if (closed) return;
    const first = session.shots.length;
    session.shots.push(...added);
    index = first;
    toggleOverview(false);
    image.removeAttribute('width');
    image.removeAttribute('height');
    show();
    toast(`Added ${plural(added.length, 'screen')}`);
  }

  function download(shots) {
    if (!shots?.length) return toast('There is nothing to download yet', true);
    commitSelection();
    renderAll();
    attempt(async () => {
      toast('Preparing download…');
      await exportZip(project, session, shots);
      toast(`Downloaded ${plural(shots.length, 'screen')} with ${plural(commentCount(shots), 'comment')}`);
    });
  }

  // ---------- pointer ----------
  const stagePoint = (e) => {
    const r = stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const imagePoint = (p) => ({
    x: clamp((p.x - view.x) / view.scale, 0, natural.w),
    y: clamp((p.y - view.y) / view.scale, 0, natural.h),
  });
  const insideImage = (p) => {
    const x = (p.x - view.x) / view.scale;
    const y = (p.y - view.y) / view.scale;
    return x >= 0 && y >= 0 && x <= natural.w && y <= natural.h;
  };
  const rectBetween = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.popover') || !natural.w) return;
    e.preventDefault();
    const start = stagePoint(e);
    const pin = e.target.closest('.pin');
    if (e.button === 1 || (e.button === 0 && spaceDown)) drag = { type: 'pan', start, origin: { ...view } };
    else if (e.button !== 0) return;
    else if (pin) {
      if (selected !== pin.dataset.id) commitSelection();
      const a = shot().annotations.find((x) => x.id === pin.dataset.id);
      if (!a) return;
      drag = { type: 'move', start, a, origin: { x: a.x, y: a.y }, moved: false };
    } else if (insideImage(start)) drag = { type: 'draw', start, moved: false, wasOpen: !!selected };
    else drag = { type: 'pan', start, origin: { ...view }, deselect: true };
    stage.setPointerCapture(e.pointerId);
  });

  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = stagePoint(e);
    const dx = p.x - drag.start.x;
    const dy = p.y - drag.start.y;
    drag.moved ||= Math.hypot(dx, dy) > DRAG_THRESHOLD;
    if (drag.type === 'pan') {
      view = { ...view, x: drag.origin.x + dx, y: drag.origin.y + dy };
      applyView();
    } else if (drag.moved && drag.type === 'draw') {
      renderMarkers(rectBetween(imagePoint(drag.start), imagePoint(p)));
    } else if (drag.moved && drag.type === 'move') {
      const { a, origin } = drag;
      a.x = Math.round(clamp(origin.x + dx / view.scale, 0, natural.w - (a.w ?? 0)));
      a.y = Math.round(clamp(origin.y + dy / view.scale, 0, natural.h - (a.h ?? 0)));
      renderMarkers();
      placePopover();
    }
  });

  stage.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const { type, start, moved, a, wasOpen, deselect } = drag;
    drag = null;
    if (type === 'draw') {
      if (moved) {
        const r = rectBetween(imagePoint(start), imagePoint(stagePoint(e)));
        add({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) });
      } else if (wasOpen) select(null); // first click outside only closes the open comment
      else {
        const p = imagePoint(start);
        add({ x: Math.round(p.x), y: Math.round(p.y) });
      }
    } else if (type === 'move') {
      if (moved) save();
      select(a.id);
    } else if (deselect && !moved) select(null);
  });

  stage.addEventListener('pointercancel', () => {
    drag = null;
    renderMarkers();
  });

  stage.addEventListener('wheel', (e) => {
    if (e.target.closest('.popover')) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey || e.metaKey) {
      const p = stagePoint(e);
      // Cap the step so one mouse wheel notch doesn't jump several zoom levels.
      zoomTo(view.scale * Math.exp(-clamp(e.deltaY * unit, -30, 30) * 0.01), p.x, p.y);
    } else {
      view.x -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit;
      view.y -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit;
      applyView();
    }
  }, { passive: false });

  // ---------- keyboard ----------
  function keydown(e) {
    if (e.target.matches('textarea, input') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'g' || e.key === 'G') return toggleOverview();
    if (!overview.hidden) {
      if (e.key === 'Escape') toggleOverview(false);
      return;
    }
    if (e.code === 'Space') {
      if (e.target.matches('button, a')) return;
      e.preventDefault();
      spaceDown = true;
      stage.classList.add('panning');
    } else if (e.key === 'ArrowRight' || e.key === 'PageDown') go(index + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(index - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(session.shots.length - 1);
    else if (e.key === '+' || e.key === '=') zoomTo(view.scale * 1.25);
    else if (e.key === '-') zoomTo(view.scale / 1.25);
    else if (e.key === '0') fit();
    else if (e.key === '1') zoomTo(1);
    else if (e.key === 'w' || e.key === 'W') fit(true);
    else if (e.key === 'Escape') select(null);
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(selected);
    else if (e.key === 'Tab' && e.target === stage && shot()?.annotations.length) {
      e.preventDefault();
      select(shot().annotations[e.shiftKey ? shot().annotations.length - 1 : 0].id, true);
    }
  }
  function keyup(e) {
    if (e.code !== 'Space') return;
    spaceDown = false;
    stage.classList.remove('panning');
  }
  popoverText.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = shot().annotations;
    const next = items[items.indexOf(annotation()) + (e.shiftKey ? -1 : 1)];
    if (!next) return;
    e.preventDefault();
    select(next.id, true);
  });

  window.addEventListener('keydown', keydown);
  window.addEventListener('keyup', keyup);
  let size = '';
  const resize = new ResizeObserver(() => {
    const next = `${stage.clientWidth}x${stage.clientHeight}`;
    if (size && next !== size) fit();
    size = next;
  });
  resize.observe(stage);
  const offImages = onImages(addFiles);

  show();
  stage.focus({ preventScroll: true });

  return () => {
    closed = true;
    commitSelection();
    resize.disconnect();
    offImages();
    window.removeEventListener('keydown', keydown);
    window.removeEventListener('keyup', keyup);
  };
}
