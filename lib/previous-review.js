'use strict';
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');

function feedbackFor(meta, dir) {
  if (!meta.session) return null;
  let previousId = meta.previousReview;
  if (!previousId && meta.kind === 'plan') {
    const previousFile = path.join(dir, 'prev.md');
    if (!fs.existsSync(previousFile)) return null;
    const previousText = fs.readFileSync(previousFile, 'utf8');
    let match = null;
    for (const entry of fs.readdirSync(core.reviewsDir())) {
      if (!/^[a-z]-[a-f0-9]{8,32}$/.test(entry) || entry === meta.id) continue;
      const previousDir = core.reviewDir(entry);
      const candidate = core.readJson(path.join(previousDir, 'review.json'));
      if (!candidate || candidate.session !== meta.session || (candidate.harness || '') !== (meta.harness || '')
        || candidate.kind !== 'plan' || candidate.createdAt > meta.createdAt) continue;
      const result = core.readJson(path.join(previousDir, 'result.json'));
      if (!result || result.status !== 'feedback' || (result.decidedAt && result.decidedAt > meta.createdAt)) continue;
      if (!fs.existsSync(path.join(previousDir, 'doc.md'))
        || fs.readFileSync(path.join(previousDir, 'doc.md'), 'utf8') !== previousText) continue;
      if (match) return null;
      match = entry;
    }
    previousId = match;
  }
  if (!previousId) return null;
  let previousDir;
  try { previousDir = core.reviewDir(previousId); } catch { return { unavailable: true }; }
  const previous = core.readJson(path.join(previousDir, 'review.json'));
  const result = core.readJson(path.join(previousDir, 'result.json'));
  if (!previous || previous.id === meta.id || previous.session !== meta.session
    || (previous.harness || '') !== (meta.harness || '') || previous.kind !== meta.kind
    || !result || result.status !== 'feedback') return { unavailable: true };
  const text = String(result.text || '');
  const heading = '\n## Screenshots (open these files to view them)\n';
  const start = text.indexOf(heading);
  const rest = start < 0 ? '' : text.slice(start + heading.length);
  const section = rest.split(/\n## /, 1)[0];
  const prefix = `- ${path.join(previousDir, 'img')}${path.sep}`;
  const images = section.split('\n').flatMap(line => {
    if (!line.startsWith(prefix)) return [];
    const match = line.slice(prefix.length).match(/^(img-\d+\.(?:png|jpg|gif|webp)) — at /);
    return match ? [match[1]] : [];
  });
  return { id: previous.id, text, decidedAt: result.decidedAt || null, images };
}

module.exports = { feedbackFor };
