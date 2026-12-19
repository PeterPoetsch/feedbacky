import { buildPrompt, exportImageName } from './prompt.js';
import { imageUrl } from './util.js';

const RED = '#ff3b47';

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load image'));
    img.src = src;
  });
}

/** Draws the screenshot with its numbered markers burned in, at full resolution. */
function renderAnnotated(img, annotations) {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);

  // Marker size follows the image width so it stays readable on retina captures.
  const r = Math.max(12, Math.min(30, Math.round(canvas.width / 90)));
  const line = Math.max(2, Math.round(r / 5));

  ctx.lineWidth = line;
  ctx.strokeStyle = RED;
  for (const a of annotations) if (a.w !== undefined) ctx.strokeRect(a.x, a.y, a.w, a.h);

  // Badges go on top of all boxes.
  ctx.font = `700 ${Math.round(r * 1.15)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  annotations.forEach((a, i) => {
    const x = Math.min(Math.max(a.x, r + line), canvas.width - r - line);
    const y = Math.min(Math.max(a.y, r + line), canvas.height - r - line);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = RED;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.fillText(String(i + 1), x, y + 1);
  });
  return canvas;
}

const toBlob = (canvas) =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Image is too large to export'))), 'image/png');
  });

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const fileSafe = (text) => text.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'review';

/** Downloads a zip with review.md and images/. `shots` limits the export to some screens. */
export async function exportZip(project, session, shots = session.shots) {
  const zip = new window.JSZip();
  const entries = [];
  for (const shot of shots) {
    const index = session.shots.indexOf(shot);
    const img = await loadImage(imageUrl(project.id, shot));
    zip.file(`images/${exportImageName(shot, index)}`, await toBlob(renderAnnotated(img, shot.annotations)));
    entries.push({ shot, index, width: img.naturalWidth, height: img.naturalHeight });
  }
  zip.file('review.md', buildPrompt({ project, session, entries }));
  const suffix = shots.length === 1 ? `-screen-${session.shots.indexOf(shots[0]) + 1}` : '';
  download(await zip.generateAsync({ type: 'blob' }), `${fileSafe(session.name)}${suffix}.zip`);
}

export async function copyPrompt(project, session) {
  const entries = [];
  for (const [index, shot] of session.shots.entries()) {
    if (!shot.annotations.length) continue;
    const img = await loadImage(imageUrl(project.id, shot));
    entries.push({ shot, index, width: img.naturalWidth, height: img.naturalHeight });
  }
  if (!entries.length) throw new Error('There are no comments to copy yet');
  await navigator.clipboard.writeText(buildPrompt({ project, session, entries, imagePath: false }));
}
