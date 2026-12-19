// Review page logic. Vanilla JS, no external assets.
(function () {
  'use strict';
  const { render, highlightSource, syncHighlight, decide, sourceProjection, sourceWithoutMarkers, editProjection } = window.ThinkLinkShared;
  const $ = id => document.getElementById(id);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const token = fragment.get('t') || '';
  const clientId = crypto.randomUUID();
  const emojiChoices = [
    ['👍', 'Thumbs up'], ['👎', 'Thumbs down'], ['✅', 'Check mark'], ['❌', 'Cross mark'],
    ['⚠️', 'Warning'], ['❓', 'Question mark'], ['💡', 'Light bulb'], ['👀', 'Eyes'],
    ['🤔', 'Thinking'], ['😊', 'Smiling face'], ['😕', 'Confused face'], ['🎉', 'Celebration'],
    ['❤️', 'Heart'], ['🚀', 'Rocket'], ['🙏', 'Thank you'], ['😂', 'Laughing face'],
  ];
  const S = { meta: null, comments: [], images: [], overall: '', edited: null, editing: false, anchor: { path: [], quote: '' }, sel: null, draftCommentId: null, pendingImages: 0, done: false };
  let draftKey = '';
  let selectedId = '';
  let switching = false;
  let sending = false;
  let sessions = [];
  let sessionSignature = '';
  const fileOpeners = new Map();
  const fileUrls = new Set();
  const previousImageUrls = new Set();
  let previousRevision = 0;
  let previousImagesLoaded = false;
  let presenceGeneration = 0;
  let presenceController = null;

  function api(route, opts = {}) {
    return fetch(route, { ...opts, headers: { 'x-thinklink-token': token,
      ...(selectedId ? { 'x-thinklink-review': selectedId } : {}), ...(opts.headers || {}) } });
  }
  async function apiJson(route, opts) {
    const r = await api(route, opts);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  function status(text, err) { const s = $('status'); s.hidden = !text; s.textContent = text || ''; s.classList.toggle('err', !!err); }
  const currentText = () => (S.edited != null ? S.edited : S.meta.doc);

  // ---------- draft (survives reload) ----------
  let saveT = 0;
  function persistDraft() {
    if (!draftKey || S.done) return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({
        comments: S.comments, images: S.images.map(({ url, ...im }) => im),
        overall: S.overall, edited: S.edited,
        composer: !$('newc').hidden ? { id: S.draftCommentId, anchor: S.sel, text: $('newc-text').value } : null,
      }));
    } catch (e) { status(`Could not save your draft: ${e.message}`, true); }
  }
  function save() {
    clearTimeout(saveT);
    saveT = setTimeout(persistDraft, 300);
    refresh();
  }
  function restore() {
    let d = null;
    try {
      let raw = localStorage.getItem(draftKey);
      const oldKey = `annotate:${S.meta.id}`;
      if (!raw) {
        raw = localStorage.getItem(oldKey);
        if (raw) { localStorage.setItem(draftKey, raw); localStorage.removeItem(oldKey); }
      }
      d = JSON.parse(raw || 'null');
    } catch (e) { status(`Could not restore your draft: ${e.message}`, true); }
    if (!d) return;
    S.comments = (d.comments || []).map(c => ({ ...c, id: c.id || `c-${Math.random().toString(36).slice(2)}` }));
    S.overall = d.overall || '';
    S.edited = typeof d.edited === 'string' ? d.edited : null;
    S.images = (d.images || []).map(im => ({ ...im, commentId: im.commentId || 'overall', url: '' }));
    if (d.composer && d.composer.anchor) {
      S.sel = d.composer.anchor; S.draftCommentId = d.composer.id;
      $('newc').hidden = false;
      $('newc-text').value = d.composer.text || '';
      $('newc-quote').textContent = S.sel.quote;
      $('newc-path').textContent = pathText(S.sel.path);
    }
    const restoredId = selectedId;
    S.images.forEach(im => api(`/api/image/${encodeURIComponent(im.name)}`).then(r => (r.ok ? r.blob() : null))
      .then(b => { if (b && selectedId === restoredId) { im.url = URL.createObjectURL(b); drawComments(); drawComposerImages(); drawOverallImages(); } }).catch(e => status(`Could not restore a screenshot: ${e.message}`, true)));
  }

  function drawSessions() {
    const query = $('session-search').value.trim().toLowerCase();
    $('session-list').replaceChildren(...sessions.filter(s => `${s.title} ${s.session} ${s.harness}`.toLowerCase().includes(query)).map(s => {
      const button = el('button', { type: 'button', className: 'session-item', title: `${s.title} - ${s.session}` }, [
        el('span', {}, [el('span', { textContent: s.title }), el('span', { className: 'session-id', textContent: ` - ${s.session}` })]),
        el('small', { textContent: `${s.harness || 'Agent'} · ${s.status === 'pending' ? 'Waiting for review' : s.status}` }),
      ]);
      button.setAttribute('aria-current', String(s.id === selectedId));
      button.addEventListener('click', () => switchReview(s.id));
      return el('li', {}, [button]);
    }));
    $('session-status').textContent = sessions.length ? '' : 'No sessions with an ID yet.';
  }
  async function updateSessions() {
    try {
      const next = await apiJson('/api/sessions');
      const signature = JSON.stringify(next);
      if (signature !== sessionSignature) { sessions = next; sessionSignature = signature; drawSessions(); }
    } catch (e) { $('session-status').textContent = `Could not load sessions: ${e.message}`; }
  }
  async function switchReview(id) {
    if (switching || sending || id === selectedId) return;
    if (S.pendingImages) { status('Wait for the screenshot to finish uploading before switching sessions.', true); return; }
    switching = true;
    clearTimeout(saveT);
    persistDraft();
    const previousId = selectedId;
    selectedId = id;
    try {
      const meta = await apiJson('/api/doc');
      if (meta.kind === 'explain') {
        selectedId = previousId;
        location.href = `/explain/#${new URLSearchParams({ t: token, review: id })}`;
        return;
      }
      await apiJson('/api/bye', { method: 'POST', headers: { 'x-thinklink-review': previousId, 'content-type': 'application/json' },
        body: JSON.stringify({ client: clientId, defer: false }) });
      S.images.forEach(im => { if (im.url) URL.revokeObjectURL(im.url); });
      Object.assign(S, { meta, comments: [], images: [], overall: '', edited: null, editing: false, sel: null, draftCommentId: null, done: false });
      draftKey = `thinklink:${meta.id}`;
      $('newc').hidden = true; $('newc-text').value = '';
      $('editor').value = ''; $('editwrap').hidden = true; $('doc').hidden = false;
      $('edit-changes').open = false;
      $('main').hidden = false; $('final').hidden = true;
      $('btn-edit').textContent = 'Edit text';
      document.querySelectorAll('header button').forEach(b => { b.disabled = false; });
      applyReview();
      watchPresence();
      history.replaceState(null, '', `${location.pathname}#${new URLSearchParams({ t: token, review: selectedId })}`);
      drawSessions();
      status('');
      beat();
    } catch (e) { selectedId = previousId; status(`Could not switch sessions: ${e.message}`, true); }
    finally { switching = false; }
  }

  // ---------- rendering ----------
  function drawDoc() {
    fileUrls.forEach(url => URL.revokeObjectURL(url));
    fileUrls.clear(); fileOpeners.clear();
    $('doc').innerHTML = render(currentText()); // render() escapes all text
    prepareAnchors($('doc'));
    hydrateFiles($('doc'), S.meta.files || []);
    markCommented();
  }
  function hydrateFiles(root, files, trail = []) {
    const reviewId = selectedId;
    const lastPanel = new Map();
    root.querySelectorAll('.file-reference').forEach(reference => {
      const entry = files.find(file => file.ref === decodeURIComponent(reference.dataset.fileRef));
      if (!entry) return;
      if (!entry.available) {
        reference.title = `File unavailable: ${entry.error}`;
        return;
      }
      const panel = el('div', { className: 'file-embed', hidden: entry.kind === 'markdown' });
      panel.id = `file-${crypto.randomUUID()}`;
      const block = reference.closest('.blk') || reference;
      (lastPanel.get(block) || block).after(panel);
      lastPanel.set(block, panel);
      let loaded = false, loading = false;
      const current = () => reference.isConnected && selectedId === reviewId;
      const failure = message => {
        const retry = el('button', { type: 'button', textContent: 'Retry' });
        retry.addEventListener('click', load);
        panel.replaceChildren(el('p', { className: 'file-error', role: 'alert', textContent: message }), retry);
      };
      const load = async () => {
        if (loaded || loading || !current()) return;
        loading = true;
        panel.replaceChildren(el('p', { className: 'help', textContent: 'Loading file...' }));
        try {
          const response = await api(`/api/file/${entry.id}`);
          if (!response.ok) {
            const body = await response.json();
            throw new Error(body.error || `HTTP ${response.status}`);
          }
          if (entry.kind === 'markdown') {
            const body = await response.json();
            if (!current()) return;
            const doc = el('div', { className: 'embedded-doc' });
            doc.dataset.fileId = entry.id;
            doc.dataset.filePath = body.path;
            doc.dataset.fileTrail = JSON.stringify([...trail, entry.id]);
            doc.innerHTML = render(body.doc);
            prepareAnchors(doc);
            panel.replaceChildren(doc);
            hydrateFiles(doc, body.files, [...trail, entry.id]);
            markCommented();
          } else {
            const blob = await response.blob();
            if (!current()) return;
            const url = URL.createObjectURL(blob);
            fileUrls.add(url);
            const image = el('img', { alt: reference.textContent, className: 'embedded-image' });
            image.addEventListener('error', () => {
              loaded = false; URL.revokeObjectURL(url); fileUrls.delete(url);
              if (current()) failure(`Could not display ${entry.ref} as an image.`);
            });
            image.src = url;
            panel.replaceChildren(image);
          }
          loaded = true;
        } catch (e) { if (current()) failure(e.message); }
        finally { loading = false; }
      };
      if (entry.kind === 'markdown') {
        const button = el('button', { type: 'button', className: 'file-toggle', title: entry.path || entry.ref });
        button.append(...reference.childNodes);
        reference.replaceChildren(button);
        const open = async () => {
          panel.hidden = false; button.setAttribute('aria-expanded', 'true');
          await load();
        };
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-controls', panel.id);
        button.addEventListener('click', () => {
          if (panel.hidden) open();
          else { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); }
        });
        fileOpeners.set(entry.id, open);
      } else load();
    });
  }
  function prepareAnchors(root) {
    const trail = root.dataset.fileTrail ? JSON.parse(root.dataset.fileTrail) : [];
    root.querySelectorAll('a[data-anchor-link]').forEach(link => {
      const raw = link.getAttribute('href').slice(1);
      let anchor;
      try { anchor = decodeURIComponent(raw); } catch { anchor = raw; }
      const params = new URLSearchParams({ t: token, review: selectedId, anchor });
      if (trail.length) params.set('files', JSON.stringify(trail));
      link.href = `#${params}`;
    });
  }
  async function navigateAnchor(params) {
    if (!params.has('anchor')) return;
    const reviewId = selectedId;
    let trail = [];
    try { trail = JSON.parse(params.get('files') || '[]'); } catch { status('Could not open this section: invalid file path.', true); return; }
    if (!Array.isArray(trail) || trail.length > 8 || trail.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) {
      status('Could not open this section: invalid file path.', true); return;
    }
    let root = $('doc');
    for (const id of trail) {
      const open = fileOpeners.get(id);
      if (!open) { status('Could not open this section: the referenced file is unavailable.', true); return; }
      await open();
      if (selectedId !== reviewId) return;
      root = [...root.querySelectorAll('.embedded-doc')].find(el => el.dataset.fileId === id);
      if (!root) { status('Could not open this section: the referenced file could not be loaded.', true); return; }
    }
    const target = [...root.querySelectorAll('[data-anchor]')].find(el =>
      el.dataset.anchor === params.get('anchor') && (el.closest('.embedded-doc') || $('doc')) === root);
    if (!target) { status(`Section not found: ${params.get('anchor')}`, true); return; }
    for (let parent = target.parentElement; parent && parent !== $('doc'); parent = parent.parentElement) {
      if (parent.tagName === 'DETAILS') parent.open = true;
    }
    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start' });
    status('');
  }
  function blockFor(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return el && el.closest('#doc .blk');
  }
  const pathOf = blk => { try { return JSON.parse(blk.dataset.path || '[]'); } catch { return []; } };
  function markCommented() {
    document.querySelectorAll('#doc .comment-ref').forEach(e => e.remove());
    $('doc').normalize();
    S.comments.forEach((c, i) => {
      rootsFor(c).forEach(root => {
        const range = commentRange(c, root);
        if (!range) return;
        const ref = el('sup', { className: 'comment-ref' }, [
          el('button', { type: 'button', textContent: String(i + 1), title: `Open comment ${i + 1}` }),
        ]);
        ref.firstChild.setAttribute('aria-label', `Open comment ${i + 1}`);
        ref.firstChild.addEventListener('click', () => {
          const card = document.querySelector(`#comments [data-comment-id="${c.id}"]`);
          if (card) { card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); card.querySelector('textarea').focus(); }
        });
        range.collapse(false);
        range.insertNode(ref);
      });
    });
    const ranges = S.comments.flatMap(c => rootsFor(c).map(root => commentRange(c, root))).filter(Boolean);
    CSS.highlights.set('comments', new Highlight(...ranges));
    markSelection();
  }
  function rootsFor(anchor) {
    return anchor.file ? [...$('doc').querySelectorAll('.embedded-doc')].filter(root => root.dataset.fileId === anchor.file) : [$('doc')];
  }
  function annotationRoot(node) {
    return (node.nodeType === 1 ? node : node.parentElement).closest('.embedded-doc') || $('doc');
  }
  function docText(root = $('doc')) {
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: node => node.parentElement.closest('.comment-ref')
        || node.parentElement.closest('.file-embed') !== root.closest('.file-embed') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    let node, text = '';
    while ((node = walker.nextNode())) {
      nodes.push({ node, start: text.length, end: text.length + node.length });
      text += node.data;
    }
    return { text, nodes };
  }
  function commentRange(anchor, root = rootsFor(anchor)[0]) {
    if (!root) return null;
    const { text, nodes } = docText(root);
    let start = anchor.start, end = anchor.end;
    if (!Number.isInteger(start) || !Number.isInteger(end) || text.slice(start, end) !== anchor.exactQuote) {
      const quote = String(anchor.quote || '').trim();
      if (!quote) return null;
      const pattern = quote.split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
      const match = new RegExp(pattern).exec(text);
      if (!match) return null;
      start = match.index; end = start + match[0].length;
    }
    const first = nodes.find(n => n.start <= start && n.end > start);
    const last = nodes.find(n => n.start < end && n.end >= end);
    if (!first || !last) return null;
    const range = document.createRange();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    return range;
  }
  function markSelection() {
    const range = S.sel && !$('newc').hidden ? commentRange(S.sel) : null;
    CSS.highlights.set('active-selection', new Highlight(...(range ? [range] : [])));
  }
  async function flash(comment) {
    const reviewId = selectedId;
    if (comment.file) {
      for (const id of comment.fileTrail || [comment.file]) {
        const open = fileOpeners.get(id);
        if (!open) { status('The referenced file is no longer in this preview.', true); return; }
        await open();
        if (selectedId !== reviewId) return;
      }
    }
    const root = rootsFor(comment)[0];
    const b = root && [...root.querySelectorAll('.blk')].find(block => block.textContent.replace(/\s+/g, ' ').includes(comment.quote));
    if (!b) return;
    b.scrollIntoView({ behavior: 'smooth', block: 'center' });
    b.classList.add('flash');
    setTimeout(() => b.classList.remove('flash'), 1200);
  }
  const pathText = p => (p && p.length ? `§ ${p.join(' › ')}` : '§ (top)');

  function el(tag, props = {}, kids = []) {
    const e = document.createElement(tag);
    Object.assign(e, props);
    kids.forEach(k => e.append(k));
    return e;
  }

  function emojiField(textarea) {
    const picker = el('details', { className: 'emoji-picker', hidden: S.done });
    const summary = el('summary', { textContent: '☺', title: 'Insert emoji' });
    summary.setAttribute('aria-label', 'Insert emoji');
    const choices = el('div', { className: 'emoji-choices' });
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Common emoji');
    picker.addEventListener('toggle', () => {
      if (!picker.open) return;
      choices.style.maxHeight = '';
      const bounds = summary.getBoundingClientRect();
      const sidebar = picker.closest('aside');
      const top = Math.max(0, document.querySelector('header').getBoundingClientRect().bottom,
        sidebar ? sidebar.getBoundingClientRect().top : 0);
      const bottom = Math.min(window.innerHeight, sidebar ? sidebar.getBoundingClientRect().bottom : window.innerHeight);
      const above = bounds.top - top, below = bottom - bounds.bottom;
      const showBelow = above < choices.scrollHeight && below > above;
      picker.classList.toggle('emoji-below', showBelow);
      choices.style.maxHeight = `${Math.max(32, (showBelow ? below : above) - 6)}px`;
    });
    emojiChoices.forEach(([emoji, name]) => {
      const button = el('button', { type: 'button', textContent: emoji, title: name });
      button.setAttribute('aria-label', name);
      button.addEventListener('click', () => {
        textarea.setRangeText(emoji, textarea.selectionStart, textarea.selectionEnd, 'end');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        picker.open = false;
        textarea.focus();
      });
      choices.append(button);
    });
    picker.append(summary, choices);
    return el('div', { className: 'emoji-field' }, [markdownEditor(textarea), picker]);
  }

  // ---------- Markdown highlighting inside comment boxes ----------
  // A highlighted copy of the text sits behind the transparent textarea, like a code editor.
  function markdownEditor(textarea) {
    const backdrop = el('div', { className: 'md-backdrop' });
    backdrop.setAttribute('aria-hidden', 'true');
    textarea.classList.add('md-input');
    const sync = () => {
      if (backdrop.source !== textarea.value) { backdrop.innerHTML = highlightSource(textarea.value); backdrop.source = textarea.value; }
      syncHighlight(textarea, backdrop);
    };
    textarea.mdSync = sync;
    textarea.addEventListener('input', sync);
    textarea.addEventListener('scroll', sync);
    new ResizeObserver(sync).observe(textarea);
    requestAnimationFrame(sync);
    return el('div', { className: 'md-edit' }, [backdrop, textarea]);
  }
  function refreshHighlights() { document.querySelectorAll('.md-input').forEach(t => t.mdSync()); }

  // ---------- resizable side panels ----------
  function resizable(handle, { name, initial, min, max, grow }) {
    const key = `thinklink:${name}-width`;
    let width = initial;
    const apply = next => {
      width = Math.round(Math.min(Math.max(min, max()), Math.max(min, next)));
      document.documentElement.style.setProperty(`--${name}-width`, `${width}px`);
      handle.setAttribute('aria-valuemin', String(min));
      handle.setAttribute('aria-valuemax', String(Math.round(Math.max(min, max()))));
      handle.setAttribute('aria-valuenow', String(width));
      handle.setAttribute('aria-valuetext', `${width} pixels`);
    };
    const persist = () => { try { localStorage.setItem(key, String(width)); } catch { /* ignore */ } };
    let stored = 0;
    try { stored = Number(localStorage.getItem(key)) || 0; } catch { /* ignore */ }
    apply(stored || initial);
    let drag = null;
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      drag = { id: e.pointerId, x: e.clientX, width };
      handle.focus();
      handle.setPointerCapture(e.pointerId);
      document.body.classList.add('resizing');
    });
    handle.addEventListener('pointermove', e => {
      if (drag && drag.id === e.pointerId) apply(drag.width + (e.clientX - drag.x) * grow);
    });
    const end = () => { if (!drag) return; drag = null; document.body.classList.remove('resizing'); persist(); };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('lostpointercapture', end);
    handle.addEventListener('dblclick', () => { apply(initial); persist(); });
    handle.addEventListener('keydown', e => {
      const step = e.shiftKey ? 50 : 10;
      const next = e.key === 'ArrowRight' ? width + step * grow : e.key === 'ArrowLeft' ? width - step * grow
        : e.key === 'Home' ? min : e.key === 'End' ? max() : null;
      if (next === null) return;
      e.preventDefault();
      apply(next);
      persist();
    });
    window.addEventListener('resize', () => apply(width));
  }

  function drawComments() {
    const ol = $('comments');
    ol.replaceChildren(...S.comments.map((c, i) => {
      const ta = el('textarea', { rows: 2, value: c.text, disabled: S.done });
      ta.setAttribute('aria-label', `Comment ${i + 1}`);
      ta.addEventListener('input', () => { c.text = ta.value; save(); });
      const del = el('button', { type: 'button', className: 'danger', textContent: 'Delete', disabled: S.done });
      del.addEventListener('click', () => {
        S.comments.splice(i, 1); S.images = S.images.filter(im => im.commentId !== c.id);
        drawComments(); markCommented(); save();
        if ($('comments-pane').hidden) (S.editing ? $('editor') : $('doc')).focus();
      });
      const q = el('blockquote', { textContent: c.quote, title: 'Show in the document' });
      q.addEventListener('click', () => flash(c));
      const imgs = S.images.filter(im => im.commentId === c.id).map(im => imagePreview(im, () => {
        S.images = S.images.filter(x => x !== im); drawComments(); save();
      }));
      const card = el('li', {}, [el('strong', { textContent: `Comment ${i + 1}` }), q, el('div', { className: 'path', textContent: `${c.fileLabel ? `${c.fileLabel} · ` : ''}${pathText(c.path)}` }), emojiField(ta),
        ...(imgs.length ? [el('div', { className: 'attachments' }, imgs)] : []), el('div', { className: 'row' }, [del])]);
      card.dataset.commentId = c.id;
      return card;
    }).reverse());
    $('ccount').textContent = S.comments.length ? `(${S.comments.length})` : '';
    updateLayout();
    if (S.editing) { projectEditor(); updateEditReview(); }
  }

  function imagePreview(im, remove) {
    const del = el('button', { type: 'button', className: 'danger', textContent: 'Remove' });
    del.addEventListener('click', remove);
    return el('div', { className: 'attachment' }, [
      im.url ? el('img', { src: im.url, alt: 'Screenshot attached to comment' }) : el('div', { className: 'path', textContent: im.name }),
      el('div', { className: 'row' }, [del]),
    ]);
  }

  function drawComposerImages() {
    $('newc-images').replaceChildren(...S.images.filter(im => im.commentId === S.draftCommentId).map(im => imagePreview(im, () => {
      S.images = S.images.filter(x => x !== im); drawComposerImages(); save();
    })));
  }

  function drawOverallImages() {
    $('overall-images').replaceChildren(...S.images.filter(im => im.commentId === 'overall').map(im => imagePreview(im, () => {
      S.images = S.images.filter(x => x !== im); drawOverallImages(); save();
    })));
  }

  function submission(action) {
    return {
      action,
      comments: S.comments.map(c => ({ path: c.path, quote: c.quote, text: c.text, file: c.file })),
      images: S.images.map(im => ({ name: im.name, path: im.path, quote: im.quote, caption: im.caption, sourceFile: im.sourceFile })),
      overall: S.overall,
      edited: S.edited,
    };
  }
  function updateLayout() {
    const showComments = S.comments.length > 0 || !$('newc').hidden;
    $('comments-pane').hidden = !showComments;
    $('comments-resize').hidden = !showComments;
    $('main').classList.toggle('with-comments', showComments);
  }
  function refresh() {
    updateLayout();
    refreshHighlights();
    if (!S.meta || S.done) return;
    const sub = submission('done');
    const draftText = !$('newc').hidden ? $('newc-text').value.trim() : '';
    if (draftText) sub.comments.push({ text: draftText });
    const hasChange = S.comments.some(c => c.text.trim()) || !!draftText || S.images.length > 0 || !!S.overall.trim() || (S.edited != null && S.edited !== S.meta.doc);
    $('btn-changes').hidden = !hasChange;
    $('btn-changes').disabled = !hasChange || S.pendingImages > 0;
    $('btn-done').disabled = S.pendingImages > 0;
    $('newc-add').disabled = S.pendingImages > 0;
    $('newc-cancel').disabled = S.pendingImages > 0;
    $('hint').hidden = !S.pendingImages;
    $('hint').textContent = S.pendingImages ? 'Saving screenshot…' : '';
    if (!S.pendingImages) {
      const willApprove = decide(sub, S.meta.doc, S.meta.phrases) === 'approved';
      $('btn-done').title = willApprove ? 'Approve. The agent continues.' : 'Send your comments, edits and screenshots to the agent.';
    }
  }

  // ---------- comments on selected text ----------
  function onSelect() {
    if (S.editing || S.done) return;
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
    const range = sel.getRangeAt(0);
    const root = annotationRoot(range.startContainer);
    const blk = blockFor(range.startContainer);
    if (!blk || !root.contains(range.commonAncestorContainer) || annotationRoot(range.endContainer) !== root) return;
    if (S.pendingImages) { status('Wait for the screenshot to finish uploading before selecting other text.', true); return; }
    const prefix = document.createRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(range.startContainer, range.startOffset);
    const cleanText = fragment => {
      fragment.querySelectorAll('.comment-ref, .file-embed').forEach(e => e.remove());
      return fragment.textContent;
    };
    const start = cleanText(prefix.cloneContents()).length;
    const exactQuote = cleanText(range.cloneContents());
    const next = { quote: exactQuote.replace(/\s+/g, ' ').trim().slice(0, 1000),
      exactQuote, start, end: start + exactQuote.length, path: pathOf(blk),
      ...(root.dataset.fileId ? { file: root.dataset.fileId, fileLabel: root.dataset.filePath, fileTrail: JSON.parse(root.dataset.fileTrail) } : {}) };
    if (!$('newc').hidden) {
      if (S.sel && S.sel.file === next.file && S.sel.quote === next.quote && JSON.stringify(S.sel.path) === JSON.stringify(next.path)) return;
      addComment();
    }
    S.sel = next;
    S.anchor = { ...S.sel };
    openNewComment();
  }
  function openNewComment() {
    if (!S.sel) return;
    S.draftCommentId = `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    $('newc').hidden = false;
    $('newc-quote').textContent = S.sel.quote;
    $('newc-path').textContent = pathText(S.sel.path);
    $('newc-text').value = '';
    updateLayout();
    markSelection();
    drawComposerImages();
    $('newc').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('newc-text').focus();
    save();
  }
  function addComment() {
    if (S.pendingImages) return;
    const text = $('newc-text').value.trim();
    const hasImage = S.images.some(im => im.commentId === S.draftCommentId);
    if ((!text && !hasImage) || !S.sel) return;
    S.comments.push({ ...S.sel, id: S.draftCommentId, text });
    S.sel = null;
    S.draftCommentId = null;
    $('newc').hidden = true;
    getSelection().removeAllRanges();
    drawComments(); markCommented(); save();
  }

  // ---------- screenshots ----------
  async function addImage(file, targetId) {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) { status(`Not a supported image type: ${file.type || 'unknown'}`, true); return; }
    if (file.size > 5 * 1024 * 1024) { status('Image is larger than 5 MB.', true); return; }
    if (!targetId) { status('To attach a screenshot, select text and paste it in the comment box, or paste it in Overall comment.', true); return; }
    S.pendingImages++;
    refresh();
    try {
      const j = await apiJson('/api/image', { method: 'POST', headers: { 'content-type': file.type }, body: file });
      const commentId = targetId === 'comment' ? S.draftCommentId : 'overall';
      S.images.push({
        name: j.name, path: targetId === 'comment' && S.sel ? S.sel.path : [],
        quote: targetId === 'comment' && S.sel ? S.sel.quote : '',
        sourceFile: targetId === 'comment' && S.sel ? S.sel.file : undefined,
        caption: '', commentId, url: URL.createObjectURL(file),
      });
      drawComposerImages(); drawComments(); drawOverallImages(); save(); status('');
    } catch (e) { status(`Could not save the screenshot: ${e.message}`, true); }
    finally { S.pendingImages--; refresh(); }
  }
  function imageFiles(dt) { return [...(dt && dt.files ? dt.files : [])].filter(f => f.type.startsWith('image/')); }
  function imageTarget(node) {
    if (node && node.closest && node.closest('#newc')) return 'comment';
    if (node && node.closest && node.closest('#overall')) return 'overall';
    return null;
  }

  // ---------- edit mode ----------
  function toggleEdit() {
    if (!S.editing && S.pendingImages) {
      status('Wait for the screenshot to finish uploading before editing the text.', true);
      return;
    }
    S.editing = !S.editing;
    if (S.editing) {
      if (!$('newc').hidden) addComment();
      projectEditor();
      $('doc').hidden = true; $('editwrap').hidden = false; $('btn-edit').textContent = 'Preview';
      updateEditReview();
      $('editor').focus();
    } else {
      $('doc').hidden = false; $('editwrap').hidden = true; $('btn-edit').textContent = S.edited != null ? 'Edit text (edited)' : 'Edit text';
      drawDoc();
      const missing = S.comments.filter(c => !c.file && !commentRange(c));
      status(missing.length ? `${missing.length} comment selection(s) changed or removed. The comments are kept in the sidebar.` : '', !!missing.length);
    }
  }

  let editTimer = 0;
  let editRevision = 0;
  let editorProjection = { text: '', markers: [] };
  let editorSelection = null;
  let editorHistory = [];
  let editorHistoryIndex = 0;
  function rememberEditor() {
    editorHistory.splice(editorHistoryIndex + 1);
    editorHistory.push({ projection: editorProjection, start: $('editor').selectionStart, end: $('editor').selectionEnd });
    editorHistoryIndex = editorHistory.length - 1;
  }
  function applyEditorInput() {
    const v = sourceWithoutMarkers(editorProjection);
    S.edited = v === S.meta.doc ? null : v;
    updateEditReview(); save();
  }
  function readEditorInput() {
    if ($('editor').value === editorProjection.text) { editorSelection = null; return; }
    editorProjection = editProjection(editorProjection, $('editor').value, editorSelection);
    editorSelection = null;
    rememberEditor();
    applyEditorInput();
  }
  function undoEditor(direction) {
    const next = editorHistoryIndex + direction;
    if (next < 0 || next >= editorHistory.length) return;
    editorHistoryIndex = next;
    const entry = editorHistory[next];
    editorProjection = entry.projection;
    $('editor').value = editorProjection.text;
    $('editor').setSelectionRange(entry.start, entry.end);
    editorSelection = null;
    applyEditorInput();
  }
  function projectEditor() {
    const source = currentText();
    const annotations = [];
    const normalized = text => text.replace(/\s+/g, ' ').trim();
    const textOf = markdown => {
      const preview = document.createElement('div');
      preview.innerHTML = render(markdown);
      return preview.textContent;
    };
    const sentinel = `THINKLINK${crypto.randomUUID().replace(/-/g, '')}`;
    S.comments.forEach((c, i) => {
      if (c.file) return;
      const range = commentRange(c);
      if (!range) return;
      const prefix = document.createRange();
      prefix.selectNodeContents($('doc'));
      prefix.setEnd(range.startContainer, range.startOffset);
      const content = prefix.cloneContents();
      content.querySelectorAll('.comment-ref').forEach(node => node.remove());
      const before = normalized(content.textContent);
      const pattern = c.quote.split(/\s+/).map(word => [...word].map(ch =>
        ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[*_`~]*')).join('[\\s*_`~]+');
      for (const match of source.matchAll(new RegExp(pattern, 'g'))) {
        const marked = source.slice(0, match.index) + sentinel + source.slice(match.index);
        if (normalized(textOf(marked).split(sentinel)[0]) !== before) continue;
        annotations.push({ start: match.index, end: match.index + match[0].length, number: i + 1 });
        break;
      }
    });
    editorProjection = sourceProjection(source, annotations);
    editorSelection = null;
    $('editor').value = editorProjection.text;
    editorHistory = [];
    editorHistoryIndex = -1;
    rememberEditor();
  }

  function updateEditReview() {
    clearTimeout(editTimer);
    const revision = ++editRevision;
    const id = selectedId;
    const edited = currentText();
    $('btn-edit').textContent = S.edited == null ? 'Preview' : 'Preview (edited)';
    const preview = document.createElement('div');
    preview.innerHTML = render(edited);
    const normalized = preview.textContent.replace(/\s+/g, ' ');
    $('edit-annotations').replaceChildren(...S.comments.map((c, i) => {
      if (c.file) return null;
      const found = normalized.includes(c.quote.replace(/\s+/g, ' '));
      if (found) return null;
      return el('li', { className: 'anchor-missing' }, [
        el('strong', { textContent: `Comment ${i + 1}: ` }),
        el('mark', { textContent: c.quote }),
        el('span', { textContent: ' — selection changed or removed; comment kept' }),
      ]);
    }).filter(Boolean));
    const hasEdits = S.edited != null && S.edited !== S.meta.doc;
    $('btn-undo-edits').hidden = !hasEdits;
    $('edit-changes').hidden = !hasEdits;
    $('edit-diff-status').textContent = S.edited == null ? 'No changes.' : 'Updating changes...';
    $('edit-diff').hidden = true;
    if (!hasEdits) {
      if ($('status').textContent.startsWith('Could not show changes:')) status('');
      return;
    }
    editTimer = setTimeout(async () => {
      if (revision !== editRevision || id !== selectedId || !S.editing || S.done) return;
      try {
        const { diff } = await apiJson('/api/edit-preview', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edited }),
        });
        if (revision !== editRevision || id !== selectedId || !S.editing) return;
        if ($('status').textContent.startsWith('Could not show changes:')) status('');
        $('edit-diff-status').textContent = diff ? 'Changes from the original. + added, - removed.' : 'No changes.';
        $('edit-diff').replaceChildren(...diff.split('\n').map(line => el('span', {
          className: line.startsWith('+') && !line.startsWith('+++') ? 'diff-added'
            : line.startsWith('-') && !line.startsWith('---') ? 'diff-removed' : '',
          textContent: line + '\n',
        })));
        $('edit-diff').hidden = !diff;
      } catch (e) {
        if (revision === editRevision && id === selectedId && S.editing) {
          $('edit-diff-status').textContent = `Could not show changes: ${e.message}`;
          status($('edit-diff-status').textContent, true);
        }
      }
    }, 250);
  }

  // ---------- decision ----------
  function showPreviousFeedback() {
    previousRevision++;
    previousImagesLoaded = false;
    previousImageUrls.forEach(url => URL.revokeObjectURL(url));
    previousImageUrls.clear();
    const feedback = S.meta.previousFeedback;
    $('previous-feedback').open = false;
    $('previous-feedback').hidden = !feedback;
    $('previous-feedback-date').textContent = feedback && feedback.decidedAt
      ? `Submitted ${new Date(feedback.decidedAt).toLocaleString()}` : '';
    $('previous-feedback-text').textContent = feedback
      ? (feedback.unavailable ? 'Previous feedback is no longer available.' : feedback.text) : '';
    $('previous-feedback-images').replaceChildren();
  }
  function loadPreviousImages() {
    const feedback = S.meta.previousFeedback;
    if (!feedback || !feedback.images || previousImagesLoaded) return;
    previousImagesLoaded = true;
    const revision = previousRevision, reviewId = selectedId;
    const current = () => revision === previousRevision && reviewId === selectedId;
    feedback.images.forEach((name, i) => {
      const box = el('div', { className: 'attachment' }, [
        el('span', { className: 'help', textContent: `Loading previous screenshot ${i + 1}...` }),
      ]);
      $('previous-feedback-images').append(box);
      const load = async () => {
        try {
          const response = await api(`/api/previous-image/${encodeURIComponent(name)}`);
          if (!response.ok) {
            const body = await response.json();
            throw new Error(body.error || `HTTP ${response.status}`);
          }
          const blob = await response.blob();
          if (!current()) return;
          const url = URL.createObjectURL(blob);
          previousImageUrls.add(url);
          const image = el('img', { src: url, alt: `Screenshot ${i + 1} from the previous review` });
          image.addEventListener('error', () => {
            URL.revokeObjectURL(url); previousImageUrls.delete(url);
            if (current()) failure('Could not display the previous screenshot.');
          });
          box.replaceChildren(image);
        } catch (e) { if (current()) failure(`Could not load previous screenshot: ${e.message}`); }
      };
      const failure = message => {
        const retry = el('button', { type: 'button', textContent: 'Retry' });
        retry.addEventListener('click', load);
        box.replaceChildren(el('p', { className: 'file-error', textContent: message }), retry);
      };
      load();
    });
  }

  function showFinal(result, sentByMe) {
    S.done = true;
    try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
    const titles = { approved: 'Approved. The agent continues.', feedback: 'Feedback sent to the agent.', closed: 'This review is closed.' };
    $('final-title').textContent = titles[result.status] || 'Done.';
    $('final-text').textContent = sentByMe && result.status === 'approved' ? '' : (result.text || '');
    $('final-text').hidden = !$('final-text').textContent;
    $('banner').hidden = true; $('newc').hidden = true; markSelection(); status('');
    $('editwrap').hidden = true; $('doc').hidden = false;
    updateLayout();
    document.querySelectorAll('aside textarea, aside button, #overall, #overall-images button').forEach(e => { e.disabled = true; });
    document.querySelectorAll('.emoji-picker').forEach(e => { e.open = false; e.hidden = true; });
    document.querySelectorAll('header button').forEach(b => { b.disabled = true; });
    $('hint').textContent = ''; $('hint').hidden = true;
    $('final').hidden = false;
  }
  async function send(action) {
    if (S.done || switching || sending || S.pendingImages) return;
    sending = true;
    if (S.editing) toggleEdit();
    if (!$('newc').hidden && ($('newc-text').value.trim() || S.images.some(im => im.commentId === S.draftCommentId))) addComment();
    document.querySelectorAll('header button').forEach(b => { b.disabled = true; });
    try {
      const r = await apiJson('/api/decision', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(submission(action)) });
      showFinal(r, true);
      updateSessions();
    } catch (e) {
      status(`Could not send: ${e.message}. Your draft is kept in this browser.`, true);
      document.querySelectorAll('header button').forEach(b => { b.disabled = false; });
      refresh();
    } finally { sending = false; }
  }

  // ---------- heartbeat ----------
  function watchPresence() {
    const generation = ++presenceGeneration, reviewId = selectedId;
    if (presenceController) presenceController.abort();
    const watch = async () => {
      while (generation === presenceGeneration && reviewId === selectedId) {
        const controller = new AbortController();
        presenceController = controller;
        try {
          const response = await api(`/api/presence?client=${encodeURIComponent(clientId)}`, {
            signal: controller.signal, headers: { 'x-thinklink-review': reviewId },
          });
          if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
          if ($('status').textContent.startsWith('Review connection interrupted:')) status('');
          const reader = response.body.getReader();
          while (!(await reader.read()).done) { /* keep the connection open */ }
          throw new Error('Review connection closed');
        } catch (e) {
          if (generation !== presenceGeneration || reviewId !== selectedId) return;
          status(`Review connection interrupted: ${e.message}. Reconnecting.`, true);
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
    };
    watch();
  }
  async function beat() {
    if (switching || sending) return;
    const beatingId = selectedId;
    try {
      const j = await apiJson('/api/heartbeat', { method: 'POST' });
      if (selectedId !== beatingId) return;
      if (j.result && !S.done) showFinal(j.result, false); else if ($('status').classList.contains('err') && /server/.test($('status').textContent)) status('');
    } catch { if (selectedId === beatingId) status('The review server is not responding. Your draft is kept in this browser. Run /thinklink again to reopen it.', true); }
  }

  function applyReview() {
    document.title = `${S.meta.title} — review`;
    $('title').textContent = S.meta.title;
    $('kind').textContent = S.meta.kind === 'plan' ? 'Plan' : 'Review';
    draftKey = `thinklink:${S.meta.id}`;
    $('banner').hidden = !S.meta.prevDiff;
    showPreviousFeedback();
    document.querySelectorAll('.emoji-picker').forEach(e => { e.hidden = false; e.open = false; });
    document.querySelectorAll('aside textarea, aside button, #overall, #overall-images button').forEach(e => { e.disabled = false; });
    if (S.meta.prevDiff) { $('banner').hidden = false; $('prevdiff').textContent = S.meta.prevDiff; }
    restore();
    $('overall').value = S.overall;
    if (S.edited != null) $('btn-edit').textContent = 'Edit text (edited)';
    drawDoc(); drawComments(); drawComposerImages(); drawOverallImages(); refresh();
    if (S.meta.result) showFinal(S.meta.result, false);
  }
  async function init() {
    if (!token) { status('This link has no access token. Open the full URL that the agent printed.', true); return; }
    selectedId = fragment.get('review') || '';
    try { S.meta = await apiJson('/api/doc'); } catch (e) { status(`Could not load the review: ${e.message}`, true); return; }
    selectedId = S.meta.id;
    ['newc-text', 'overall'].forEach(id => {
      const textarea = $(id);
      const parent = textarea.parentNode;
      const next = textarea.nextSibling;
      parent.insertBefore(emojiField(textarea), next);
    });
    resizable($('sessions-resize'), { name: 'sessions', initial: 260, min: 180, grow: 1,
      max: () => Math.min(600, innerWidth - 480) });
    resizable($('comments-resize'), { name: 'comments', initial: 360, min: 260, grow: -1,
      max: () => Math.min(800, innerWidth - document.querySelector('.sessions').getBoundingClientRect().width - 400) });
    applyReview();
    watchPresence();
    navigateAnchor(fragment);
    $('session-search').addEventListener('input', drawSessions);
    document.addEventListener('click', event => {
      document.querySelectorAll('.emoji-picker[open]').forEach(picker => {
        if (!picker.contains(event.target)) picker.open = false;
      });
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      const picker = event.target.closest && event.target.closest('.emoji-picker[open]');
      if (!picker) return;
      picker.open = false;
      picker.parentElement.querySelector('textarea').focus();
      event.preventDefault();
    });
    $('previous-feedback').addEventListener('toggle', () => {
      if ($('previous-feedback').open) loadPreviousImages();
    });
    updateSessions();
    setInterval(updateSessions, 5000);

    $('doc').addEventListener('mouseup', e => { if (!e.target.closest('.comment-ref')) setTimeout(onSelect, 0); });
    $('doc').addEventListener('keyup', e => { if (e.key === 'Shift') onSelect(); });
    $('doc').addEventListener('click', e => {
      const link = e.target.closest('a[data-anchor-link]');
      if (link && !e.defaultPrevented && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        const hash = new URL(link.href).hash;
        history.pushState(null, '', hash);
        navigateAnchor(new URLSearchParams(hash.slice(1)));
        return;
      }
      const b = blockFor(e.target);
      if (b && getSelection().isCollapsed) S.anchor = { path: pathOf(b), quote: '' };
    });
    window.addEventListener('hashchange', async () => {
      const hash = location.hash, params = new URLSearchParams(hash.slice(1));
      const id = params.get('review');
      if (id && id !== selectedId) {
        await switchReview(id);
        if (selectedId !== id) return;
        history.replaceState(null, '', hash);
      }
      await navigateAnchor(params);
    });
    $('newc-add').addEventListener('click', addComment);
    $('newc-cancel').addEventListener('click', () => {
      S.images = S.images.filter(im => im.commentId !== S.draftCommentId);
      S.draftCommentId = null; $('newc').hidden = true; S.sel = null; drawComposerImages(); markSelection(); save();
      $('doc').focus();
    });
    $('newc-text').addEventListener('input', save);
    $('newc-text').addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); addComment(); }
      if (e.key === 'Escape' && !S.pendingImages) $('newc-cancel').click();
    });
    $('overall').addEventListener('input', () => { S.overall = $('overall').value; save(); });
    $('editor').addEventListener('keydown', e => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y') {
        e.preventDefault();
        undoEditor(e.key.toLowerCase() === 'y' || e.shiftKey ? 1 : -1);
      }
    });
    $('editor').addEventListener('beforeinput', e => {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        e.preventDefault();
        undoEditor(e.inputType === 'historyUndo' ? -1 : 1);
        return;
      }
      const current = editorHistory[editorHistoryIndex];
      current.start = $('editor').selectionStart; current.end = $('editor').selectionEnd;
      editorSelection = { start: $('editor').selectionStart, end: $('editor').selectionEnd };
    });
    $('editor').addEventListener('input', readEditorInput);
    ['copy', 'cut'].forEach(type => $('editor').addEventListener(type, e => {
      const start = $('editor').selectionStart, end = $('editor').selectionEnd;
      if (start === end) return;
      const markers = editorProjection.markers.filter(m => m.start < end && m.end > start)
        .map(m => ({ start: Math.max(m.start, start) - start, end: Math.min(m.end, end) - start }));
      e.clipboardData.setData('text/plain', sourceWithoutMarkers({ text: editorProjection.text.slice(start, end), markers }));
      e.preventDefault();
      if (type === 'cut') {
        editorSelection = { start, end };
        $('editor').setRangeText('', start, end, 'start');
        readEditorInput();
      }
    }));
    $('btn-undo-edits').addEventListener('click', () => { S.edited = null; drawDoc(); projectEditor(); updateEditReview(); save(); });
    $('btn-edit').addEventListener('click', toggleEdit);
    $('btn-done').addEventListener('click', () => send('done'));
    $('btn-changes').addEventListener('click', () => send('changes'));
    document.addEventListener('paste', e => {
      const files = imageFiles(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      files.forEach(file => addImage(file, imageTarget(e.target)));
    });
    document.addEventListener('dragover', e => { if (imageFiles(e.dataTransfer).length || [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
    document.addEventListener('drop', e => {
      const files = imageFiles(e.dataTransfer);
      if (files.length) { e.preventDefault(); files.forEach(file => addImage(file, imageTarget(e.target))); }
    });
    window.addEventListener('pagehide', () => {
      persistDraft();
      api('/api/bye', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client: clientId, defer: true }) }).catch(() => {});
    });
    window.addEventListener('pageshow', event => { if (event.persisted) beat(); });
    beat();
    setInterval(beat, 15000);
  }
  init();
})();
