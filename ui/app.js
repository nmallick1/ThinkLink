// Review page logic. Vanilla JS, no external assets.
(function () {
  'use strict';
  const { render, highlightSource, syncHighlight, decide, sourceProjection, sourceWithoutMarkers, editProjection, diffLines } = window.ThinkLinkShared;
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
  // Only a tab with unsaved changes writes, so an idle tab never replaces newer edits from another tab.
  let saveT = 0;
  let draftDirty = false;
  function persistDraft() {
    if (!draftKey || S.done || !draftDirty) return;
    try {
      const editor = $('editor');
      localStorage.setItem(draftKey, JSON.stringify({
        comments: S.comments, images: S.images.map(({ url, ...im }) => im),
        overall: S.overall, edited: S.edited,
        composer: !$('newc').hidden ? { id: S.draftCommentId, anchor: S.sel, text: $('newc-text').value } : null,
        editing: S.editing ? { start: editor.selectionStart, end: editor.selectionEnd } : null,
      }));
      draftDirty = false;
    } catch (e) { status(`Could not save your draft: ${e.message}`, true); }
  }
  function save() {
    draftDirty = true;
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
    if (!d) return null;
    S.images.forEach(im => { if (im.url) URL.revokeObjectURL(im.url); });
    S.comments = (d.comments || []).map(c => ({ ...c, id: c.id || `c-${Math.random().toString(36).slice(2)}` }));
    S.overall = d.overall || '';
    S.edited = typeof d.edited === 'string' ? d.edited : null;
    S.images = (d.images || []).map(im => ({ ...im, commentId: im.commentId || 'overall', url: '' }));
    if (d.composer && d.composer.anchor) {
      S.sel = d.composer.anchor; S.draftCommentId = d.composer.id;
      $('newc').hidden = false;
      $('newc-text').value = d.composer.text || '';
      $('newc-quote').textContent = quoteText(S.sel);
      $('newc-path').textContent = anchorLabel(S.sel);
    } else {
      S.sel = null; S.draftCommentId = null;
      $('newc').hidden = true; $('newc-text').value = '';
    }
    const restoredId = selectedId;
    S.images.forEach(im => api(`/api/image/${encodeURIComponent(im.name)}`).then(r => (r.ok ? r.blob() : null))
      .then(b => { if (b && selectedId === restoredId) { im.url = URL.createObjectURL(b); drawComments(); drawComposerImages(); drawOverallImages(); } }).catch(e => status(`Could not restore a screenshot: ${e.message}`, true)));
    return d;
  }
  /** Shows a draft that another tab saved for this review. Runs only when this tab has no unsaved changes. */
  function syncDraft() {
    if (S.done || draftDirty || S.pendingImages) return;
    const d = restore();
    if (!d) return;
    $('overall').value = S.overall;
    $('btn-edit').textContent = S.editing ? 'Preview' : S.edited != null ? 'Edit text (edited)' : 'Edit text';
    if (S.editing) { projectEditor(); updateEditReview(); } else drawDoc();
    drawComments(); drawComposerImages(); drawOverallImages(); markSelection(); refresh();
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
      const remove = el('button', { type: 'button', className: 'session-remove', textContent: '×', title: 'Remove from this list' });
      remove.setAttribute('aria-label', `Remove ${s.title} from the sessions list`);
      remove.addEventListener('click', () => hideSession(s));
      return el('li', { className: 'session-entry' }, [button, remove]);
    }));
    $('session-status').textContent = sessions.length ? '' : 'No sessions with an ID yet.';
  }
  /** Removes a session from the list. Its files are kept until normal cleanup, and a new review in that session shows it again. */
  async function hideSession(s) {
    if (s.status === 'pending' && !confirm(`"${s.title}" is waiting for your review. Removing it defers the review without a decision, and the agent stops waiting. Remove it?`)) return;
    try {
      await apiJson('/api/sessions/hide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: s.id }) });
    } catch (e) { status(`Could not remove the session: ${e.message}`, true); return; }
    sessions = sessions.filter(x => x.id !== s.id);
    sessionSignature = JSON.stringify(sessions);
    drawSessions();
    if (s.id === selectedId && sessions.length) switchReview(sessions[0].id);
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
      draftDirty = false;
      $('newc').hidden = true; $('newc-text').value = '';
      $('editor').value = ''; $('editwrap').hidden = true; $('doc').hidden = false;
      $('edit-changes').open = false;
      $('main').hidden = false; $('final').hidden = true;
      $('btn-edit').textContent = 'Edit text';
      document.querySelectorAll('header button').forEach(b => { b.disabled = false; });
      resetChanges();
      applyReview();
      showTab(C.tab);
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
    if (anchor.diff) return [];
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
    if (comment.diff) { flashDiff(comment); return; }
    if (C.tab !== 'doc') showTab('doc');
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
  const quoteText = a => a.quote || (a.diff && a.diff.whole ? a.diff.file : '');
  function anchorLabel(a) {
    if (a.diff) return `Diff · ${a.diff.file}, ${diffLines(a.diff)}`;
    return `${a.fileLabel ? `${a.fileLabel} · ` : ''}${pathText(a.path)}`;
  }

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
      const q = el('blockquote', { textContent: quoteText(c), title: 'Show in the document' });
      q.addEventListener('click', () => flash(c));
      const imgs = S.images.filter(im => im.commentId === c.id).map(im => imagePreview(im, () => {
        S.images = S.images.filter(x => x !== im); drawComments(); save();
      }));
      const card = el('li', {}, [el('strong', { textContent: `Comment ${i + 1}` }), q, el('div', { className: 'path', textContent: anchorLabel(c) }), emojiField(ta),
        ...(imgs.length ? [el('div', { className: 'attachments' }, imgs)] : []), el('div', { className: 'row' }, [del])]);
      card.dataset.commentId = c.id;
      return card;
    }).reverse());
    $('ccount').textContent = S.comments.length ? `(${S.comments.length})` : '';
    updateLayout();
    if (S.editing) { projectEditor(); updateEditReview(); }
    if (C.data && C.tab === 'changes') drawChanges();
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
      comments: S.comments.map(c => ({ path: c.path, quote: c.quote, text: c.text, file: c.file, diff: c.diff })),
      images: S.images.map(im => ({ name: im.name, path: im.path, quote: im.quote, caption: im.caption, sourceFile: im.sourceFile, diff: im.diff })),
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
    $('newc-quote').textContent = quoteText(S.sel);
    $('newc-path').textContent = anchorLabel(S.sel);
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
        diff: targetId === 'comment' && S.sel ? S.sel.diff : undefined,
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
      const missing = S.comments.filter(c => !c.file && !c.diff && !commentRange(c));
      status(missing.length ? `${missing.length} comment selection(s) changed or removed. The comments are kept in the sidebar.` : '', !!missing.length);
    }
    save();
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
      if (c.file || c.diff) return;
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
      if (c.file || c.diff) return null;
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
    S.editing = false;
    $('editwrap').hidden = true; $('doc').hidden = C.tab !== 'doc';
    if (C.data) drawChanges();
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

  // ---------- changes tab ----------
  const GROUP_INFO = {
    feature: ['This feature', 'Files the agent edited, and files that changed during this agent session.'],
    other: ['Other changes', 'Changes from before this session or from other work.'],
    generated: ['Generated or build output', 'Build folders, lock files and hashed, minified or compiled files.'],
    temp: ['Temporary or script files', 'Logs, backups, and new scratch or probe files.'],
  };
  const STATUS_TEXT = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'Conflict', '?': 'New, not tracked by Git' };
  const changesPref = (name, fallback) => { try { const v = localStorage.getItem(`thinklink:changes:${name}`); return v == null ? fallback : v; } catch { return fallback; } };
  const setChangesPref = (name, value) => { try { localStorage.setItem(`thinklink:changes:${name}`, String(value)); } catch { /* ignore */ } };
  const C = { tab: 'doc', data: null, gen: 0, loading: null, uncommitted: changesPref('uncommitted', '1') === '1',
    layout: changesPref('layout', 'inline') === 'split' ? 'split' : 'inline', open: new Set(), openGroups: new Set(['feature']), patches: new Map(),
    allow: new Set() };
  // Large diffs load and render only when the user asks, so the page stays responsive.
  const LARGE = Object.freeze({ lines: 1000, bytes: 256 * 1024, renderLines: 5000, step: 10 });
  const fmtBytes = n => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
  // Must match IMAGE_TYPES in lib/changes.js.
  const isImagePath = p => /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/i.test(p || '');
  const isImage = f => isImagePath(f.path) || isImagePath(f.oldPath);
  const imageUrls = new Set();
  function releaseImages() { imageUrls.forEach(url => URL.revokeObjectURL(url)); imageUrls.clear(); }
  function largeReason(f) {
    if (isImage(f)) return '';
    const lines = (f.added || 0) + (f.deleted || 0);
    if (lines > LARGE.lines) return `${lines.toLocaleString()} changed lines`;
    if (f.size > LARGE.bytes) return `a new ${fmtBytes(f.size)} file`;
    return '';
  }

  function showTab(name) {
    C.tab = name;
    $('tab-doc').setAttribute('aria-selected', String(name === 'doc'));
    $('tab-changes').setAttribute('aria-selected', String(name === 'changes'));
    $('doc').hidden = name !== 'doc' || S.editing;
    $('editwrap').hidden = name !== 'doc' || !S.editing;
    $('changes').hidden = name !== 'changes';
    if (name === 'changes' && !C.data && !C.loading) loadChanges();
  }
  function resetChanges() {
    C.gen++; C.data = null; C.loading = null; C.patches.clear(); C.open.clear(); C.allow.clear(); releaseImages();
    $('changes-groups').replaceChildren(); $('changes-status').textContent = ''; $('changes-base').textContent = '';
  }
  function loadChanges() {
    const gen = ++C.gen, reviewId = selectedId;
    $('changes-status').textContent = 'Reading changes…';
    $('changes-fetch').disabled = true; $('changes-refresh').disabled = true;
    C.loading = (async () => {
      try {
        const data = await apiJson(`/api/changes?uncommitted=${C.uncommitted ? 1 : 0}`);
        if (gen !== C.gen || reviewId !== selectedId) return;
        C.data = data; C.patches.clear();
        drawChanges();
      } catch (e) {
        if (gen === C.gen) $('changes-status').textContent = `Could not read the changes: ${e.message}`;
      } finally {
        if (gen === C.gen) {
          C.loading = null;
          $('changes-refresh').disabled = false;
          $('changes-fetch').disabled = !(C.data && C.data.canFetch);
        }
      }
    })();
    return C.loading;
  }
  function drawChanges() {
    const d = C.data;
    releaseImages();
    $('changes-uncommitted').checked = C.uncommitted;
    $('layout-inline').setAttribute('aria-pressed', String(C.layout === 'inline'));
    $('layout-split').setAttribute('aria-pressed', String(C.layout === 'split'));
    if (!d || !d.available) {
      $('changes-base').textContent = '';
      $('changes-status').textContent = d ? d.reason : '';
      $('changes-groups').replaceChildren();
      return;
    }
    $('changes-base').textContent = `${d.branch || 'HEAD'} vs ${d.base} · merge base ${d.mergeBase.slice(0, 7)}`;
    $('changes-base').title = d.root;
    const notes = [
      C.uncommitted ? 'Showing commits and uncommitted changes.' : 'Showing commits only, as a pull request would.',
      d.behind ? `${d.base} has ${d.behind} commit(s) that this branch does not have.` : '',
      `Last fetch: ${d.lastFetched ? new Date(d.lastFetched).toLocaleString() : 'never'}.`,
      !d.session.tracked ? 'This session was not tracked, so no files are linked to it.'
        : !d.session.snapshot ? 'Only files the agent edited are linked to this session.' : '',
      d.truncated ? `Showing the first ${d.files.length} of ${d.total} files.` : '',
    ].filter(Boolean).join(' ');
    $('changes-status').textContent = d.files.length ? notes : `No changes. ${notes}`;
    $('changes-groups').replaceChildren(...Object.keys(GROUP_INFO).map(g => {
      const files = d.files.filter(f => f.group === g);
      if (!files.length) return null;
      const [title, help] = GROUP_INFO[g];
      const box = el('details', { className: `change-group group-${g}`, open: C.openGroups.has(g) }, [
        el('summary', {}, [el('span', { textContent: `${title} ` }), el('span', { className: 'count', textContent: `(${files.length})` })]),
        el('p', { className: 'help', textContent: help }),
        ...files.map(fileEntry),
      ]);
      box.dataset.group = g;
      box.addEventListener('toggle', () => { if (box.open) C.openGroups.add(g); else C.openGroups.delete(g); });
      return box;
    }).filter(Boolean));
  }
  function fileEntry(f) {
    const status = f.status === '?' ? 'U' : f.status;
    const tags = [f.reason, f.agent && f.reason !== 'edited by the agent' ? 'edited by the agent' : ''].filter(Boolean);
    const badge = el('span', { className: `change-status s-${status.toLowerCase()}`, textContent: status, title: STATUS_TEXT[f.status] || f.status });
    const summary = el('summary', { className: 'change-file-summary' }, [
      badge,
      el('span', { className: 'change-path', textContent: f.oldPath ? `${f.oldPath} → ${f.path}` : f.path }),
      el('span', { className: 'change-counts' }, f.added == null ? [] : [
        el('span', { className: 'diff-added', textContent: `+${f.added}` }), ' ', el('span', { className: 'diff-removed', textContent: `−${f.deleted}` }),
      ]),
      ...tags.map(t => el('span', { className: 'change-tag', textContent: t })),
      ...(/^[MRCT]$/.test(f.status) && !isImage(f) ? [popoutButton(f)] : []),
    ]);
    const body = el('div', { className: 'change-body' });
    const box = el('details', { className: 'change-file' }, [summary, body]);
    box.dataset.path = f.path;
    box.open = C.open.has(f.path);
    box.addEventListener('toggle', () => {
      if (box.open) { C.open.add(f.path); showFile(f, body); } else C.open.delete(f.path);
    });
    if (box.open) showFile(f, body);
    return box;
  }
  function showFile(f, body) {
    if (!body.loading) body.loading = renderFile(f, body);
    return body.loading;
  }
  function reloadFile(f, body) { body.loading = null; return showFile(f, body); }
  function allowButton(f, body, label) {
    const button = el('button', { type: 'button', textContent: label });
    button.addEventListener('click', () => { C.allow.add(f.path); reloadFile(f, body); });
    return button;
  }
  function popoutButton(f) {
    const button = el('button', { type: 'button', className: 'icon-button popout', textContent: '⤢', title: 'View the whole file in a pop-up' });
    button.setAttribute('aria-label', `View the whole file ${f.path}`);
    button.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); openWholeFile(f); });
    return button;
  }
  async function renderFile(f, body) {
    const large = largeReason(f);
    if (large && !C.allow.has(f.path)) {
      body.loading = null;
      body.replaceChildren(el('p', { className: 'help', textContent: `This diff is large (${large}). It is not loaded automatically, to keep the page responsive.` }),
        allowButton(f, body, 'Load diff'));
      return;
    }
    const key = `${C.uncommitted ? 1 : 0}:${f.path}`;
    let result = C.patches.get(key);
    if (!result) {
      const reviewId = selectedId, gen = C.gen;
      body.replaceChildren(el('p', { className: 'help', textContent: 'Loading the diff…' }));
      try {
        result = await apiJson(`/api/changes/file?uncommitted=${C.uncommitted ? 1 : 0}&path=${encodeURIComponent(f.path)}`);
      } catch (e) {
        if (reviewId !== selectedId || gen !== C.gen) return;
        body.loading = null;
        const retry = el('button', { type: 'button', textContent: 'Retry' });
        retry.addEventListener('click', () => showFile(f, body));
        body.replaceChildren(el('p', { className: 'file-error', textContent: `Could not load the diff: ${e.message}` }), retry);
        return;
      }
      if (reviewId !== selectedId || gen !== C.gen) return;
      if (result.patch) result.model = diffModel(parsePatch(result.patch), result.wholeFile ? null : result.newLines);
      C.patches.set(key, result);
    }
    drawFileBody(f, body, result);
  }
  function drawFileBody(f, body, result) {
    const kids = [];
    if (result.image) {
      body.replaceChildren(imageCompare(f, result));
      return;
    }
    if (result.note) kids.push(el('p', { className: 'help', textContent: result.note }));
    if (result.model) {
      const lines = result.model.hunks.reduce((n, h) => n + h.lines.length, 0);
      if (lines > LARGE.renderLines && !C.allow.has(f.path)) {
        kids.push(el('p', { className: 'help', textContent: `This view has ${lines.toLocaleString()} lines. It is not shown automatically, to keep the page responsive.` }),
          allowButton(f, body, `Show ${lines.toLocaleString()} lines`));
        body.loading = null;
      } else kids.push(diffTable(f.path, result.model, { file: f, body, result }));
    }
    if (!kids.length) kids.push(el('p', { className: 'help', textContent: 'No line changes. For example, only the file mode changed.' }));
    body.replaceChildren(...kids);
  }
  /** Base and new versions of an image, side by side or stacked to match the diff layout. Blobs are cached with the diff result. */
  function imageCompare(f, result) {
    const sides = [];
    if (result.image.old) sides.push(['old', result.image.new ? `Base (${C.data.base})` : 'Deleted', f.oldPath || f.path]);
    if (result.image.new) sides.push(['new', result.image.old ? (C.uncommitted ? 'Working tree' : 'HEAD') : 'Added', f.path]);
    const reviewId = selectedId, gen = C.gen;
    result.blobs = result.blobs || {};
    const figures = sides.map(([side, label, file]) => {
      const caption = el('figcaption', {}, [el('strong', { textContent: label }), el('span', { className: 'image-meta', textContent: ' Loading…' })]);
      const frame = el('div', { className: `image-frame side-${side}` });
      const figure = el('figure', { className: 'image-side' }, [caption, frame]);
      const meta = caption.lastChild;
      const fail = message => { meta.textContent = ''; frame.replaceChildren(el('p', { className: 'file-error', textContent: message })); };
      (async () => {
        try {
          if (!result.blobs[side]) {
            const r = await api(`/api/changes/image?uncommitted=${C.uncommitted ? 1 : 0}&side=${side}&path=${encodeURIComponent(f.path)}`);
            if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
            result.blobs[side] = await r.blob();
          }
          if (reviewId !== selectedId || gen !== C.gen) return;
          const data = result.blobs[side];
          let src;
          if (data.type === 'image/svg+xml') {
            // A data: URL cannot be opened as a page, so the SVG never runs as a document of this origin.
            src = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(data);
            });
            if (reviewId !== selectedId || gen !== C.gen) return;
          } else { src = URL.createObjectURL(data); imageUrls.add(src); }
          const image = el('img', { alt: `${label}: ${file}` });
          image.addEventListener('load', () => { meta.textContent = ` ${image.naturalWidth} × ${image.naturalHeight} · ${fmtBytes(data.size)}`; });
          image.addEventListener('error', () => fail(`Could not display ${file} as an image.`));
          image.src = src;
          frame.replaceChildren(image);
        } catch (e) { if (reviewId === selectedId && gen === C.gen) fail(`Could not load the image: ${e.message}`); }
      })();
      return figure;
    });
    const comment = el('button', { type: 'button', textContent: 'Comment on this file', disabled: S.done });
    comment.addEventListener('click', () => startFileComment(f));
    return el('div', {}, [
      el('div', { className: `image-diff ${C.layout === 'split' ? 'split' : 'stacked'}` }, figures),
      el('div', { className: 'row image-actions' }, [comment]),
    ]);
  }
  function parsePatch(patch) {
    const hunks = [];
    let hunk = null, oldNo = 0, newNo = 0;
    for (const line of patch.split('\n')) {
      const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (m) {
        hunk = { header: line, lines: [], oldStart: Number(m[1]), oldCount: m[2] == null ? 1 : Number(m[2]),
          newStart: Number(m[3]), newCount: m[4] == null ? 1 : Number(m[4]) };
        hunks.push(hunk); oldNo = hunk.oldStart; newNo = hunk.newStart; continue;
      }
      if (!hunk) continue;
      const text = line.slice(1).replace(/\r$/, '');
      if (line[0] === '+') hunk.lines.push({ type: 'add', newNo: newNo++, text });
      else if (line[0] === '-') hunk.lines.push({ type: 'del', oldNo: oldNo++, text });
      else if (line[0] === ' ') hunk.lines.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, text });
    }
    return hunks;
  }
  /**
   * Hunks plus the hidden unchanged lines around them. gaps[i] is the hidden range before hunk i;
   * gaps[hunks.length] is the range after the last hunk. Ranges use new-side line numbers; offset maps to old ones.
   */
  function diffModel(hunks, newLines) {
    const first = (start, count) => (count ? start : start + 1);
    const gaps = hunks.map(() => null);
    gaps.push(null);
    if (newLines == null || !hunks.length) return { hunks, gaps };
    let nextNew = 1, nextOld = 1;
    hunks.forEach((h, i) => {
      const newFirst = first(h.newStart, h.newCount), oldFirst = first(h.oldStart, h.oldCount);
      if (newFirst > nextNew) gaps[i] = { from: nextNew, to: newFirst - 1, offset: oldFirst - newFirst };
      nextNew = h.newStart + h.newCount + (h.newCount ? 0 : 1);
      nextOld = h.oldStart + h.oldCount + (h.oldCount ? 0 : 1);
    });
    if (nextNew <= newLines) gaps[hunks.length] = { from: nextNew, to: newLines, offset: nextOld - nextNew };
    return { hunks, gaps };
  }
  function pairLines(lines) {
    const rows = [];
    for (let i = 0; i < lines.length;) {
      if (lines[i].type === 'ctx') { rows.push([lines[i], lines[i]]); i++; continue; }
      const dels = [], adds = [];
      while (i < lines.length && lines[i].type === 'del') dels.push(lines[i++]);
      while (i < lines.length && lines[i].type === 'add') adds.push(lines[i++]);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push([dels[k] || null, adds[k] || null]);
    }
    return rows;
  }
  async function expandGap(ctx, index, direction) {
    const { file: f, body, result } = ctx;
    const model = result.model, gap = model.gaps[index];
    if (!gap || gap.busy) return;
    const size = gap.to - gap.from + 1;
    const all = direction === 'all' || size <= LARGE.step;
    const start = all || direction === 'down' ? gap.from : gap.to - LARGE.step + 1;
    const end = all ? gap.to : direction === 'down' ? gap.from + LARGE.step - 1 : gap.to;
    gap.busy = true;
    let got;
    try {
      got = await apiJson(`/api/changes/lines?uncommitted=${C.uncommitted ? 1 : 0}&path=${encodeURIComponent(f.path)}&start=${start}&end=${end}`);
    } catch (e) {
      gap.busy = false;
      status(`Could not show more lines: ${e.message}`, true);
      return;
    }
    gap.busy = false;
    const lines = got.lines.map((text, k) => ({ type: 'ctx', newNo: start + k, oldNo: start + k + gap.offset, text }));
    if (all || direction === 'down') {
      const target = model.hunks[index - 1];
      if (target) target.lines.push(...lines); else model.hunks[index].lines.unshift(...lines);
      gap.from = start + lines.length;
      if (lines.length < end - start + 1) gap.to = gap.from - 1;
    } else {
      model.hunks[index].lines.unshift(...lines);
      gap.to = start - 1;
    }
    if (gap.from > gap.to) model.gaps[index] = null;
    drawFileBody(f, body, result);
  }
  function gapRow(ctx, index, gap, header, columns) {
    const cell = el('td', { colSpan: columns });
    if (gap && ctx) {
      const size = gap.to - gap.from + 1;
      const button = (direction, icon, label) => {
        const b = el('button', { type: 'button', className: 'icon-button expand', textContent: icon, title: label });
        b.setAttribute('aria-label', `${label} in ${ctx.file.path}`);
        b.addEventListener('click', () => expandGap(ctx, index, direction));
        return b;
      };
      const isFirst = index === 0, isLast = index === ctx.result.model.hunks.length;
      const buttons = size <= LARGE.step ? [button('all', '↕', `Show ${size} hidden line${size === 1 ? '' : 's'}`)]
        : [...(isFirst ? [] : [button('down', '↓', `Show ${LARGE.step} more lines below`)]),
          ...(isLast ? [] : [button('up', '↑', `Show ${LARGE.step} more lines above`)])];
      cell.append(el('span', { className: 'expanders' }, buttons));
    }
    if (header) cell.append(el('span', { className: 'hunk-header', textContent: header }));
    return el('tr', { className: 'hunk' }, [cell]);
  }
  function diffTable(file, model, ctx) {
    const refs = new Map(), covered = new Set();
    if (ctx) S.comments.forEach((c, i) => {
      if (!c.diff || c.diff.file !== file) return;
      const key = `${c.diff.side}:${c.diff.line}`;
      refs.set(key, [...(refs.get(key) || []), i + 1]);
      for (let n = c.diff.line; n <= (c.diff.endLine || c.diff.line); n++) covered.add(`${c.diff.side}:${n}`);
    });
    const num = n => el('td', { className: 'num', textContent: n == null ? '' : String(n) });
    const code = (side, line, l, commentable) => {
      if (!l) return el('td', { className: 'code empty' });
      const td = el('td', { className: `code ${l.type}` });
      if (commentable && ctx) {
        td.dataset.anchor = `${side}:${line}`;
        const button = el('button', { type: 'button', className: 'line-comment', textContent: '+', title: 'Comment on this line', disabled: S.done });
        button.setAttribute('aria-label', `Comment on ${file}, line ${line}`);
        button.addEventListener('click', () => startDiffComment(file, side, line, l.text));
        td.append(button);
        const numbers = refs.get(td.dataset.anchor);
        if (numbers) td.append(el('span', { className: 'line-ref', textContent: numbers.join(', ') }));
        if (covered.has(td.dataset.anchor)) td.classList.add('commented');
      }
      td.append(el('span', { className: 'code-text', textContent: l.text }));
      return td;
    };
    const split = C.layout === 'split', columns = split ? 4 : 3;
    const tbody = el('tbody');
    model.hunks.forEach((h, i) => {
      const gap = model.gaps[i];
      if (gap || i === 0) tbody.append(gapRow(ctx, i, gap, h.header, columns));
      if (!split) {
        for (const l of h.lines) {
          const side = l.type === 'del' ? 'old' : 'new';
          tbody.append(el('tr', { className: l.type }, [num(l.oldNo), num(l.newNo), code(side, side === 'old' ? l.oldNo : l.newNo, l, true)]));
        }
        return;
      }
      for (const [left, right] of pairLines(h.lines)) {
        tbody.append(el('tr', {}, [
          num(left && left.oldNo), code('old', left && left.oldNo, left, !!left && left.type === 'del'),
          num(right && right.newNo), code('new', right && right.newNo, right, !!right),
        ]));
      }
    });
    const tail = model.gaps[model.hunks.length];
    if (tail) tbody.append(gapRow(ctx, model.hunks.length, tail, '', columns));
    const table = el('table', { className: `diff ${split ? 'diff-split' : 'diff-inline'}` }, [
      ...(split ? [el('colgroup', {}, [el('col', { className: 'num-col' }), el('col'), el('col', { className: 'num-col' }), el('col')])] : []), tbody]);
    table.setAttribute('aria-label', `Diff of ${file}`);
    if (ctx) table.dataset.file = file;
    return el('div', { className: 'diff-scroll' }, [table]);
  }
  // The whole-file view lives in a pop-up and is discarded when it closes, so the main page stays small.
  async function openWholeFile(f, confirmed = false) {
    const dialog = $('wholefile'), body = $('wholefile-body');
    $('wholefile-title').textContent = f.oldPath ? `${f.oldPath} → ${f.path}` : f.path;
    body.replaceChildren(el('p', { className: 'help', textContent: 'Loading the whole file…' }));
    if (!dialog.open) dialog.showModal();
    const token = (dialog.token = {}), reviewId = selectedId;
    let result;
    try {
      result = await apiJson(`/api/changes/file?uncommitted=${C.uncommitted ? 1 : 0}&context=full&path=${encodeURIComponent(f.path)}`);
    } catch (e) {
      if (dialog.token === token) body.replaceChildren(el('p', { className: 'file-error', textContent: `Could not load the file: ${e.message}` }));
      return;
    }
    if (dialog.token !== token || !dialog.open || reviewId !== selectedId) return;
    const kids = [el('p', { className: 'help', textContent: 'Read-only. Close this view to comment on lines in the diff.' })];
    if (result.note) kids.push(el('p', { className: 'help', textContent: result.note }));
    if (result.patch) {
      const model = diffModel(parsePatch(result.patch), null);
      const lines = model.hunks.reduce((n, h) => n + h.lines.length, 0);
      if (lines > LARGE.renderLines && !confirmed) {
        const show = el('button', { type: 'button', textContent: `Show ${lines.toLocaleString()} lines` });
        show.addEventListener('click', () => openWholeFile(f, true));
        kids.push(el('p', { className: 'help', textContent: `This file has ${lines.toLocaleString()} lines. It is not shown automatically, to keep the page responsive.` }), show);
      } else kids.push(diffTable(f.path, model, null));
    }
    body.replaceChildren(...kids);
  }
  function startDiffComment(file, side, line, text, endLine) {
    if (S.done || !C.data) return;
    if (S.pendingImages) { status('Wait for the screenshot to finish uploading before starting another comment.', true); return; }
    const diff = { file, side, line, ...(endLine > line ? { endLine } : {}), base: C.data.base, uncommitted: C.uncommitted };
    const quote = text.trim().slice(0, 1000) || '(empty line)';
    if (!$('newc').hidden) {
      if (S.sel && S.sel.diff && JSON.stringify(S.sel.diff) === JSON.stringify(diff) && S.sel.quote === quote) { $('newc-text').focus(); return; }
      addComment();
    }
    S.sel = { path: [], quote, diff };
    openNewComment();
  }
  /** A comment about a whole file, such as an image, rather than about its lines. */
  function startFileComment(f) {
    if (S.done || !C.data) return;
    if (S.pendingImages) { status('Wait for the screenshot to finish uploading before starting another comment.', true); return; }
    const diff = { file: f.path, whole: true, base: C.data.base, uncommitted: C.uncommitted };
    if (!$('newc').hidden) {
      if (S.sel && S.sel.diff && JSON.stringify(S.sel.diff) === JSON.stringify(diff)) { $('newc-text').focus(); return; }
      addComment();
    }
    S.sel = { path: [], quote: '', diff };
    openNewComment();
  }
  // Selecting text in a diff starts a comment on that text, like selecting text in the document.
  function onDiffSelect() {
    if (S.done || !C.data) return;
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
    const range = sel.getRangeAt(0);
    const cellOf = n => { const e = n && (n.nodeType === 1 ? n : n.parentElement); return e && e.closest('td.code'); };
    const startCell = cellOf(range.startContainer);
    const table = startCell && startCell.closest('table.diff');
    if (!table || !table.dataset.file || !table.closest('#changes-groups')) return;
    // In side by side, keep to the column where the selection starts.
    const column = startCell.cellIndex;
    const cells = [...table.querySelectorAll('td.code')].filter(td => (!table.classList.contains('diff-split') || td.cellIndex === column)
      && td.querySelector('.code-text') && range.intersectsNode(td.querySelector('.code-text')));
    const parts = cells.map(td => {
      const span = td.querySelector('.code-text'), r = document.createRange();
      r.selectNodeContents(span);
      if (span.contains(range.startContainer)) r.setStart(range.startContainer, range.startOffset);
      if (span.contains(range.endContainer)) r.setEnd(range.endContainer, range.endOffset);
      return { td, text: r.toString() };
    });
    while (parts.length && !parts[0].text) parts.shift();
    while (parts.length && !parts[parts.length - 1].text) parts.pop();
    const anchored = parts.filter(p => p.td.dataset.anchor).map(p => p.td.dataset.anchor.split(':'));
    if (!anchored.length) return;
    const [side, first] = anchored[0];
    const sameSide = anchored.filter(a => a[0] === side).map(a => Number(a[1]));
    startDiffComment(table.dataset.file, side, Number(first), parts.map(p => p.text).join('\n'), Math.max(...sameSide));
  }
  async function flashDiff(comment) {
    const d = comment.diff;
    if (C.tab !== 'changes') showTab('changes');
    if (C.uncommitted !== !!d.uncommitted) {
      C.uncommitted = !!d.uncommitted;
      setChangesPref('uncommitted', C.uncommitted ? 1 : 0);
      loadChanges();
    }
    if (C.loading) await C.loading;
    const f = C.data && C.data.available && C.data.files.find(x => x.path === d.file);
    if (!f) { status(`${d.file} is no longer in the list of changes.`, true); return; }
    C.openGroups.add(f.group); C.open.add(f.path); C.allow.add(f.path);
    const group = [...document.querySelectorAll('.change-group')].find(g => g.dataset.group === f.group);
    const box = group && [...group.querySelectorAll('.change-file')].find(b => b.dataset.path === f.path);
    if (!box) return;
    group.open = true; box.open = true;
    await showFile(f, box.querySelector('.change-body'));
    if (d.whole) {
      box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      box.classList.add('flash');
      setTimeout(() => box.classList.remove('flash'), 1200);
      return;
    }
    const cell = box.querySelector(`[data-anchor="${d.side}:${d.line}"]`);
    if (!cell) { status(`Line ${d.line} of ${d.file} is not in the current diff.`, true); return; }
    cell.scrollIntoView({ behavior: 'smooth', block: 'center' });
    cell.parentElement.classList.add('flash');
    setTimeout(() => cell.parentElement.classList.remove('flash'), 1200);
  }
  async function fetchBase() {
    const reviewId = selectedId;
    $('changes-fetch').disabled = true;
    $('changes-status').textContent = `Fetching ${C.data ? C.data.base : 'the base branch'}…`;
    try {
      const r = await apiJson('/api/changes/fetch', { method: 'POST' });
      if (reviewId !== selectedId) return;
      await loadChanges();
      $('changes-status').textContent = `${r.before === r.after ? `${r.base} is already up to date.` : `${r.base} moved from ${r.before.slice(0, 7)} to ${String(r.after).slice(0, 7)}.`} ${$('changes-status').textContent}`;
    } catch (e) {
      if (reviewId === selectedId) { $('changes-status').textContent = `Could not fetch: ${e.message}`; $('changes-fetch').disabled = !(C.data && C.data.canFetch); }
    }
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
    const draft = restore();
    $('overall').value = S.overall;
    if (S.edited != null) $('btn-edit').textContent = 'Edit text (edited)';
    drawDoc(); drawComments(); drawComposerImages(); drawOverallImages(); refresh();
    if (S.meta.result) showFinal(S.meta.result, false);
    else if (draft && draft.editing) {
      toggleEdit();
      const end = $('editor').value.length;
      $('editor').setSelectionRange(Math.min(draft.editing.start || 0, end), Math.min(draft.editing.end || 0, end));
    }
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
    $('changes-groups').addEventListener('mouseup', e => { if (!e.target.closest('button')) setTimeout(onDiffSelect, 0); });
    $('changes-groups').addEventListener('keyup', e => { if (e.key === 'Shift') onDiffSelect(); });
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
    $('btn-edit').addEventListener('click', () => { if (C.tab !== 'doc') showTab('doc'); toggleEdit(); });
    $('btn-done').addEventListener('click', () => send('done'));
    $('btn-changes').addEventListener('click', () => send('changes'));
    $('tab-doc').addEventListener('click', () => showTab('doc'));
    $('tab-changes').addEventListener('click', () => showTab('changes'));
    $('changes-refresh').addEventListener('click', () => loadChanges());
    $('wholefile-close').addEventListener('click', () => $('wholefile').close());
    $('wholefile').addEventListener('close', () => { $('wholefile').token = null; $('wholefile-body').replaceChildren(); });
    $('changes-fetch').addEventListener('click', fetchBase);
    $('changes-uncommitted').addEventListener('change', () => {
      C.uncommitted = $('changes-uncommitted').checked;
      setChangesPref('uncommitted', C.uncommitted ? 1 : 0);
      loadChanges();
    });
    [['layout-inline', 'inline'], ['layout-split', 'split']].forEach(([id, layout]) => $(id).addEventListener('click', () => {
      if (C.layout === layout) return;
      C.layout = layout;
      setChangesPref('layout', layout);
      drawChanges();
    }));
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
      if (S.editing) draftDirty = true; // keep the caret of the tab being edited
      persistDraft();
      api('/api/bye', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client: clientId, defer: true }) }).catch(() => {});
    });
    window.addEventListener('pageshow', event => { if (event.persisted) beat(); });
    window.addEventListener('storage', event => { if (draftKey && event.key === draftKey && event.newValue) syncDraft(); });
    beat();
    setInterval(beat, 15000);
  }
  init();
})();
