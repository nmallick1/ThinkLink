'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fileReferences, localFile } = require('../ui/shared');

const TYPES = { '.md': 'text/markdown', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const error = (message, status = 400) => Object.assign(new Error(message), { status });

function references(markdown, base, registry, depth = 0) {
  return fileReferences(markdown).map(ref => {
    const kind = localFile(ref).kind;
    const folders = (Array.isArray(base) ? base : [base]).filter(Boolean);
    const candidates = path.isAbsolute(ref) ? [path.normalize(ref)] : [...new Set(folders.map(folder => path.resolve(folder, ref)))];
    const id = crypto.createHash('sha256').update(candidates.join('\0') || `unresolved:${ref}`).digest('hex');
    const entry = { id, ref, path: candidates[0] || null, candidates, kind, depth };
    if (!registry.has(id) || registry.get(id).depth > depth) registry.set(id, entry);
    return { id, ref, path: registry.get(id).path, kind };
  });
}

async function openReference(entry) {
  if (!entry.path) throw error('This relative path has no source folder or working folder.');
  if (entry.depth > 8) throw error('The file preview nesting limit is 8.');
  if (/^[\\/]{2}/.test(entry.path)) throw error('Network file paths are not supported.');
  let real;
  for (const candidate of entry.candidates) {
    try { real = await fs.promises.realpath(candidate); break; }
    catch (e) {
      if (e.code !== 'ENOENT') throw e;
      if (candidate === entry.candidates.at(-1)) {
        throw error(`File not found. Looked in: ${entry.candidates.join('; ')}. Files outside these folders need an absolute path.`, 404);
      }
    }
  }
  if (/^[\\/]{2}/.test(real)) throw error('Network file paths are not supported.');
  const type = TYPES[path.extname(real).toLowerCase()];
  if (!type || (entry.kind === 'markdown') !== (type === 'text/markdown')) throw error('The referenced file type is not supported.', 415);
  const limit = entry.kind === 'markdown' ? 1024 * 1024 : 5 * 1024 * 1024;
  const handle = await fs.promises.open(real, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw error('The reference is not a regular file.');
    if (stat.size > limit) throw error(`File previews are limited to ${entry.kind === 'markdown' ? '1 MB for Markdown' : '5 MB for images'}.`, 413);
    return { handle, real, type, limit };
  } catch (e) {
    await handle.close();
    throw e;
  }
}

async function availability(entry) {
  try {
    const { handle } = await openReference(entry);
    await handle.close();
    return { available: true };
  } catch (e) {
    return { available: false, error: e.message };
  }
}

async function readReference(entry) {
  const { handle, real, type, limit } = await openReference(entry);
  try {
    const buffer = Buffer.alloc(limit + 1);
    let size = 0, bytesRead;
    do {
      ({ bytesRead } = await handle.read(buffer, size, buffer.length - size, null));
      size += bytesRead;
    } while (bytesRead && size < buffer.length);
    if (size > limit) throw error('The file grew beyond the preview size limit.', 413);
    entry.path = real;
    return { data: buffer.subarray(0, size), type };
  } finally { await handle.close(); }
}

function baseFolder(meta) {
  if (meta.baseDir) return [meta.baseDir];
  return [...new Set([
    meta.source && path.dirname(meta.source), meta.cwd, meta.sessionCwd,
    meta.sessionDir, meta.sessionDir && path.join(meta.sessionDir, 'files'),
  ].filter(Boolean))];
}

module.exports = { references, readReference, availability, baseFolder };
