// Shared by the browser page and Node: safe Markdown renderer and decision rules (F10).
(function (root) {
  'use strict';

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s).replace(/[&<>"']/g, c => ESC[c]);
  const safeUrl = u => (/^(https?:\/\/|mailto:|#)/i.test(u.trim()) ? u.trim() : null);
  const plain = t => String(t).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').trim();

  function localFile(value) {
    let file = String(value).trim();
    if (/^file:/i.test(file)) {
      try {
        const url = new URL(file);
        if (url.hostname && url.hostname !== 'localhost') return null;
        file = decodeURIComponent(url.pathname).replace(/^\/([a-z]:[\\/])/i, '$1');
      } catch { return null; }
    }
    if (!file || /[\u0000-\u001f]/.test(file) || /^[\\/]{2}/.test(file)
      || (/^[a-z][\w+.-]*:/i.test(file) && !/^[a-z]:[\\/]/i.test(file))) return null;
    const extension = (file.match(/\.(md|png|jpe?g|gif|webp)$/i) || [])[1];
    return extension ? { path: file, kind: extension.toLowerCase() === 'md' ? 'markdown' : 'image' } : null;
  }
  function fileReference(file, html) {
    return `<span class="file-reference" data-file-ref="${encodeURIComponent(file.path).replace(/'/g, '%27')}" data-file-kind="${file.kind}">${html}</span>`;
  }

  // Inline Markdown. All source text is escaped; only known tags are added back.
  function inline(src) {
      const tokens = [];
      const token = html => { tokens.push(html); return `\u0000${tokens.length - 1}\u0000`; };
      let s = String(src).replace(/(`+)([^`]*?)\1/g, (match, ticks, text) => {
        const code = `<code>${esc(text)}</code>`;
        const file = localFile(text);
        return token(file ? fileReference(file, code) : code);
      });
      s = s.replace(/<a\s+(?:id|name)=(["'])([^"'<>\s]+)\1\s*>\s*<\/a\s*>/gi,
        (match, quote, id) => token(`<span data-anchor="${esc(id)}"></span>`));
      s = s.replace(/\[!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\n]+?))\s*\)\]\(\s*(?:<([^>\n]+)>|([^)\n]+?))\s*\)/g,
        (match, alt, imageAngle, imageTarget, linkAngle, linkTarget) => {
          let value = imageAngle || imageTarget;
          if (!safeUrl(value) && !/^file:/i.test(value)) {
            try { value = decodeURIComponent(value); } catch { /* A literal percent is valid in a local filename. */ }
          }
          const file = localFile(value);
          if (!file || file.kind !== 'image') return match;
          const image = fileReference(file, esc(alt));
          const link = safeUrl(linkAngle || linkTarget);
          return token(link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${image}</a>` : image);
        });
      s = s.replace(/(!?)\[([^\]\n]+)\]\(\s*(?:<([^>\n]+)>|([^)\n]+?))\s*\)/g, (match, image, text, angle, target) => {
        let value = angle || target;
        if (!safeUrl(value) && !/^file:/i.test(value)) {
          try { value = decodeURIComponent(value); } catch { /* A literal percent is valid in a local filename. */ }
          value = value.replace(/(\.md)#.*$/i, '$1');
        }
        const file = localFile(value);
        if (file) return token(fileReference(file, esc(text)));
        const u = safeUrl(value);
        return token(u ? u.startsWith('#')
          ? `${image}<a href="${esc(u)}" data-anchor-link>${esc(text)}</a>`
          : `${image}<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text));
      });
      s = s.replace(/(["'])([^"'\n]+)\1/g, (match, quote, value) => {
        const file = localFile(value);
        return file ? token(fileReference(file, esc(match))) : match;
      });
      s = s.replace(/[^\s`<>"'()[\]{},;*~\u0000]+?\.(?:md|png|jpe?g|gif|webp)(?=$|[\s,;:!?*~.)\]}])/gi, match => {
        const file = localFile(match);
        return file ? token(fileReference(file, esc(match))) : match;
      });
      s = esc(s);
      s = s.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (m, a, b) => `<strong>${a || b}</strong>`);
      s = s.replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?![\w*])/g, '$1<em>$2</em>');
      s = s.replace(/(^|[^\w])_([^_\s][^_]*?)_(?!\w)/g, '$1<em>$2</em>');
      s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
      s = s.replace(/&lt;sup&gt;([\s\S]*?)&lt;\/sup&gt;/gi, '<sup>$1</sup>');
      for (let i = 0; i <= tokens.length && /\u0000\d+\u0000/.test(s); i++) {
        s = s.replace(/\u0000(\d+)\u0000/g, (match, n) => tokens[Number(n)] || match);
      }
      return s;
  }

  const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const FENCE = /^\s*(`{3,}|~{3,})/;
  const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
  const SETEXT = /^\s*(=+|-+)\s*$/;
  const DETAILS = /^\s*<details>\s*$/;
  const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
  const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

  function list(items, heads, state) {
    let html = '';
    const st = [];
    for (const it of items) {
      while (st.length && it.indent < st[st.length - 1].indent) html += `</li></${st.pop().tag}>`;
      if (st.length && it.indent === st[st.length - 1].indent && it.ordered !== (st[st.length - 1].tag === 'ol')) {
        html += `</li></${st.pop().tag}>`;
      }
      if (!st.length || it.indent > st[st.length - 1].indent) {
        const tag = it.ordered ? 'ol' : 'ul';
        st.push({ indent: it.indent, tag });
        html += `<${tag}${it.ordered && it.start !== 1 ? ` start="${it.start}"` : ''}>`;
      } else html += '</li>';
      const task = it.text.match(/^\[([ xX])\]\s+(.*)$/);
      html += `<li>${task ? `${task[1] === ' ' ? '☐' : '☑'} ${inline(task[2])}` : inline(it.text)}`;
      if (it.extra) html += render(it.extra, heads, state);
    }
    while (st.length) html += `</li></${st.pop().tag}>`;
    return html;
  }

  /** Render Markdown to safe HTML. Each top-level block gets data-path (its heading path as JSON). */
  function render(md, initialHeads = [], state = { slugs: new Map() }) {
    const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    const heads = initialHeads.map(h => ({ ...h }));
    const attr = () => ` class="blk" data-path="${esc(JSON.stringify(heads.map(h => h.text)))}"`;
    const headingAnchor = text => {
      const base = String(text).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/(`+)(.*?)\1/g, '$2').replace(/(\*\*|__|\*|_)(?=\S)(.*?\S)\1/g, '$2')
        .replace(/~~/g, '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '').replace(/\s/g, '-');
      let slug = base, suffix = 0;
      while (state.slugs.has(slug)) slug = `${base}-${++suffix}`;
      state.slugs.set(slug, true);
      return ` data-anchor="${esc(slug)}"`;
    };
    const startsBlock = l => FENCE.test(l) || HEADING.test(l) || DETAILS.test(l) || HR.test(l) || /^\s*>/.test(l) || LIST.test(l);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let m;
      if (!line.trim()) { i++; continue; }
      if ((m = line.match(FENCE))) {
        const buf = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(m[1])) buf.push(lines[i++]);
        i++;
        out.push(`<pre${attr()}><code>${esc(buf.join('\n'))}</code></pre>`);
        continue;
      }
      if ((m = line.match(HEADING))) {
        const level = m[1].length;
        while (heads.length && heads[heads.length - 1].level >= level) heads.pop();
        heads.push({ level, text: plain(m[2]) });
        out.push(`<h${level}${attr()}${headingAnchor(m[2])}>${inline(m[2])}</h${level}>`);
        i++;
        continue;
      }
      if (i + 1 < lines.length && SETEXT.test(lines[i + 1])) {
        const level = lines[i + 1].trim()[0] === '=' ? 1 : 2;
        const text = line.trim();
        while (heads.length && heads[heads.length - 1].level >= level) heads.pop();
        heads.push({ level, text: plain(text) });
        out.push(`<h${level}${attr()}${headingAnchor(text)}>${inline(text)}</h${level}>`);
        i += 2;
        continue;
      }
      if (DETAILS.test(line)) {
        let depth = 1, end = i + 1;
        for (; end < lines.length && depth; end++) {
          if (DETAILS.test(lines[end])) depth++;
          else if (/^\s*<\/details>\s*$/.test(lines[end])) depth--;
        }
        if (!depth) {
          const body = lines.slice(i + 1, end - 1);
          const summaryIndex = body.findIndex(l => /^\s*<summary>[\s\S]*<\/summary>\s*$/.test(l));
          if (summaryIndex >= 0) {
            const summary = body[summaryIndex].trim().replace(/^<summary>([\s\S]*)<\/summary>$/, '$1');
            const content = [...body.slice(0, summaryIndex), ...body.slice(summaryIndex + 1)].join('\n');
            out.push(`<details${attr()}><summary>${inline(summary)}</summary>${render(content, [], state)}</details>`);
            i = end;
            continue;
          }
        }
      }
      if (HR.test(line)) { out.push('<hr>'); i++; continue; }
      if (/^\s*>/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push(`<blockquote${attr()}>${buf.map(inline).join('<br>')}</blockquote>`);
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
        out.push(`<div class="table-scroll" role="region" aria-label="Table, scroll horizontally if needed" tabindex="0"><table${attr()}><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${
          rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      if (LIST.test(line)) {
        const items = [];
        const initial = line.match(LIST);
        const initialIndent = initial[1].replace(/\t/g, '    ').length;
        const initialOrdered = /\d/.test(initial[2]);
        while (i < lines.length) {
          const l = lines[i];
          const lm = l.match(LIST);
          if (lm) {
            const indent = lm[1].replace(/\t/g, '    ').length;
            if (indent < initialIndent || (indent === initialIndent && /\d/.test(lm[2]) !== initialOrdered)) break;
            const contentIndent = lm[0].slice(0, lm[0].length - lm[3].length).replace(/\t/g, '    ').length;
            items.push({ indent, contentIndent, ordered: /\d/.test(lm[2]), start: parseInt(lm[2], 10), text: lm[3] }); i++;
          }
          else if (!l.trim()) {
            let next = i + 1;
            while (next < lines.length && !lines[next].trim()) next++;
            const following = lines[next] && lines[next].match(LIST);
            if (!following) {
              const item = items[items.length - 1];
              const continuation = lines[next];
              const leading = continuation && (continuation.match(/^[ \t]*/) || [''])[0].replace(/\t/g, '    ').length;
              if (!continuation || leading < item.contentIndent) break;
              const blocks = [];
              let end = next;
              while (end < lines.length) {
                const expanded = lines[end].replace(/^\s*/, prefix => prefix.replace(/\t/g, '    '));
                if (expanded.trim() && (expanded.match(/^ */) || [''])[0].length < item.contentIndent) break;
                blocks.push(expanded.trim() ? expanded.slice(item.contentIndent) : '');
                end++;
              }
              while (blocks.length && !blocks[blocks.length - 1].trim()) blocks.pop();
              item.extra = [item.extra, blocks.join('\n')].filter(Boolean).join('\n\n');
              i = end;
              continue;
            }
            const indent = following[1].replace(/\t/g, '    ').length;
            if (indent < initialIndent || (indent === initialIndent && /\d/.test(following[2]) !== initialOrdered)) break;
            i = next;
          }
          else if (l.trim() && /^\s+/.test(l) && items.length) { items[items.length - 1].text += ` ${l.trim()}`; i++; }
          else break;
        }
        out.push(`<div${attr()}>${list(items, heads, state)}</div>`);
        continue;
      }
      const buf = [];
      while (i < lines.length && lines[i].trim() && !(buf.length && startsBlock(lines[i]))
        && !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) buf.push(lines[i++].trim());
      out.push(`<p${attr()}>${buf.map(inline).join(' ')}</p>`);
    }
    return out.join('\n');
  }

  function fileReferences(md) {
    return [...new Set([...render(md).matchAll(/data-file-ref="([^"]+)"/g)].map(match => decodeURIComponent(match[1])))];
  }

  // ---------- Decision rules (F10) ----------
  const DEFAULT_PHRASES = ['lgtm', 'looks good', 'looks good to me', 'all good', 'approved', 'approve',
    'ship it', 'go ahead', 'proceed', 'ok', 'okay', 'perfect', '👍', '✅'];
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const norm = t => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();

  /** True when the text holds only approval phrases, spaces and punctuation. */
  function isApproval(text, phrases) {
    let t = norm(text);
    if (!t) return false;
    let hit = false;
    const sorted = (phrases || DEFAULT_PHRASES).map(norm).filter(Boolean).sort((a, b) => b.length - a.length);
    for (const p of sorted) {
      t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escRe(p)}(?![\\p{L}\\p{N}])`, 'gu'), () => { hit = true; return ' '; });
    }
    return hit && /^[\s\p{P}\p{S}]*$/u.test(t);
  }

  /** 'approved' or 'feedback'. s = {action, comments:[{text}], images:[], overall, edited}. */
  function decide(s, original, phrases) {
    s = s || {};
    const texts = (s.comments || []).map(c => c && c.text).filter(t => String(t || '').trim());
    if (String(s.overall || '').trim()) texts.push(s.overall);
    const edited = typeof s.edited === 'string' && s.edited !== original;
    const images = (s.images || []).length > 0;
    return s.action === 'done' && !edited && !images && texts.every(t => isApproval(t, phrases)) ? 'approved' : 'feedback';
  }

  function sourceProjection(source, annotations) {
    const events = new Map();
    const add = (at, text) => events.set(at, (events.get(at) || '') + text);
    annotations.forEach(({ start, end, number }) => {
      add(start, '*');
      add(end, `*[${number}]`);
    });
    let text = '', offset = 0;
    const markers = [];
    for (const [at, marker] of [...events].sort((a, b) => a[0] - b[0])) {
      text += source.slice(offset, at);
      markers.push({ start: text.length, end: text.length + marker.length });
      text += marker;
      offset = at;
    }
    return { text: text + source.slice(offset), markers };
  }

  function sourceWithoutMarkers({ text, markers }) {
    let source = '', offset = 0;
    for (const marker of markers) {
      source += text.slice(offset, marker.start);
      offset = marker.end;
    }
    return source + text.slice(offset);
  }

  function editProjection(previous, text, selection) {
    let start = 0, oldEnd = previous.text.length, newEnd = text.length;
    while (start < oldEnd && start < newEnd && previous.text[start] === text[start]) start++;
    while (oldEnd > start && newEnd > start && previous.text[oldEnd - 1] === text[newEnd - 1]) { oldEnd--; newEnd--; }
    // A replacement may contain the same characters as a marker. Retain the actual input boundary.
    if (selection && selection.start <= start && text.length >= previous.text.length - (selection.end - selection.start)
      && previous.text.slice(0, selection.start) === text.slice(0, selection.start)
      && previous.text.slice(selection.end) === text.slice(text.length - (previous.text.length - selection.end))) {
      start = selection.start;
      oldEnd = selection.end;
      newEnd = text.length - (previous.text.length - oldEnd);
    }
    const shift = newEnd - oldEnd;
    const markers = previous.markers.flatMap(marker => {
      const parts = [];
      if (marker.start < start) parts.push({ start: marker.start, end: Math.min(marker.end, start) });
      if (marker.end > oldEnd) parts.push({ start: Math.max(marker.start, oldEnd) + shift, end: marker.end + shift });
      return parts;
    });
    return { text, markers };
  }

  const api = { esc, inline, render, fileReferences, localFile, isApproval, decide, DEFAULT_PHRASES, sourceProjection, sourceWithoutMarkers, editProjection };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ThinkLinkShared = api;
})(typeof self !== 'undefined' ? self : this);
