'use strict';
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');

function listSessions({ kind, includeHidden = false } = {}) {
  const latest = new Map();
  for (const entry of fs.readdirSync(core.mkdirp(core.reviewsDir()), { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-z]-[a-f0-9]{8,32}$/.test(entry.name)) continue;
    const meta = core.readJson(path.join(core.reviewDir(entry.name), 'review.json'));
    if (!meta || !meta.session || (kind && meta.kind !== kind)) continue;
    const key = JSON.stringify([meta.harness || '', meta.session]);
    const previous = latest.get(key);
    if (previous && previous.createdAt >= meta.createdAt) continue;
    const result = core.readJson(path.join(core.reviewDir(entry.name), 'result.json'));
    latest.set(key, {
      id: entry.name, session: meta.session, harness: meta.harness || '',
      title: meta.sessionTitle || meta.title, reviewTitle: meta.title,
      createdAt: meta.createdAt, status: result ? result.status : core.readJson(path.join(core.reviewDir(entry.name), 'deferred.json')) ? 'deferred' : 'pending',
      hidden: fs.existsSync(path.join(core.reviewDir(entry.name), 'hidden.json')),
    });
  }
  // A session is hidden while its latest review is hidden; a newer review shows it again.
  return [...latest.values()].filter(s => includeHidden || !s.hidden).map(({ hidden, ...s }) => s)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

module.exports = { listSessions };
