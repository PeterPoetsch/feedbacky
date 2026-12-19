// Builds the markdown prompt. No DOM here, so it can be unit tested in Node.

const slug = (text) =>
  text
    .replace(/\.[a-z0-9]+$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'screen';

export const exportImageName = (shot, index) => `${String(index + 1).padStart(2, '0')}-${slug(shot.name)}.png`;

function area(x, y, width, height) {
  const col = x < width / 3 ? 'left' : x < (width * 2) / 3 ? 'center' : 'right';
  const row = y < height / 3 ? 'top' : y < (height * 2) / 3 ? 'middle' : 'bottom';
  return row === 'middle' && col === 'center' ? 'center' : `${row} ${col}`;
}

function location(a, width, height) {
  if (a.w === undefined) return `point at x=${a.x}, y=${a.y}; ${area(a.x, a.y, width, height)}`;
  const where = area(a.x + a.w / 2, a.y + a.h / 2, width, height);
  return `box from x=${a.x}, y=${a.y}, size ${a.w}×${a.h}; ${where}`;
}

/**
 * entries: [{ shot, index, width, height }] — index is the position in the session,
 * so screen numbers and file names stay the same for full and single-screen exports.
 * imagePath: false leaves out the image links (e.g. when copying to the clipboard).
 */
export function buildPrompt({ project, session, entries, imagePath = true }) {
  const out = [
    `# UI feedback: ${session.name}`,
    '',
    `Project: ${project.name}`,
    '',
    'You are given annotated screenshots of a user interface. Each numbered marker on a screenshot matches the comment with the same number under that screen. Apply every comment to the code of this UI.',
    '',
    '- Numbers restart at 1 on each screen.',
    '- The markers and red boxes are review annotations. Do not build them into the UI.',
    '- Positions are in pixels of the screenshot, measured from its top left corner.',
    '- If a comment is unclear, ask before you guess.',
  ];

  if (session.notes?.trim()) out.push('', '## Context', '', session.notes.trim());

  for (const { shot, index, width, height } of entries) {
    out.push('', `## Screen ${index + 1}: ${shot.name}`, '');
    if (imagePath) out.push(`![Screen ${index + 1}](images/${exportImageName(shot, index)})`, '');
    out.push(`Screenshot size: ${width}×${height} px`, '');
    if (!shot.annotations.length) out.push('No comments on this screen.');
    shot.annotations.forEach((a, i) => {
      const lines = (a.text.trim() || '(no comment text)').split('\n');
      const indent = ' '.repeat(`${i + 1}. `.length);
      out.push(`${i + 1}. ${lines[0]}`);
      for (const line of lines.slice(1)) out.push(line ? indent + line : '');
      out.push(`${indent}_Location: ${location(a, width, height)}_`);
    });
  }

  return `${out.join('\n')}\n`;
}
