'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const core = require('../lib/core');
const { render, highlightSource, fileReferences, sourceProjection, sourceWithoutMarkers, editProjection } = require('../ui/shared');

test('data directory defaults to thinklink and honors explicit overrides', () => {
  const previous = process.env.THINKLINK_HOME;
  try {
    delete process.env.THINKLINK_HOME;
    assert.equal(core.home(), path.join(os.homedir(), '.thinklink'));
    process.env.THINKLINK_HOME = path.join(os.tmpdir(), 'thinklink-data');
    assert.equal(core.home(), process.env.THINKLINK_HOME);
  } finally {
    if (previous === undefined) delete process.env.THINKLINK_HOME; else process.env.THINKLINK_HOME = previous;
  }
});

test('local file references preserve text and formatting, and exclude code blocks and remote paths', () => {
  const markdown = '**Read details.md** and `C:\\My Files\\notes.md`.\n\n[More](<docs/more%20info.md#section>) ![Shot](images/test.png)\n\nhttps://example.com/remote.md\n\n`\\\\server\\share\\hidden.md`\n\n[unsafe](javascript:bad.md)\n\n```md\nnot-a-reference.md\n```';
  assert.deepEqual(fileReferences(markdown), ['details.md', 'C:\\My Files\\notes.md', 'docs/more info.md', 'images/test.png']);
  const html = render(markdown);
  assert.match(html, /<strong>Read <span class="file-reference"[^>]+>details\.md<\/span><\/strong>/);
  assert.match(html, /<code>C:\\My Files\\notes\.md<\/code>/);
  assert.doesNotMatch(html, /<img|src=|href="javascript/);
  assert.match(render('[remote](https://example.com/?x=one%26two)'), /href="https:\/\/example.com\/\?x=one%26two"/);
  assert.deepEqual(fileReferences('`file:///C:/My%20Files/notes.md` `file://remote/share/no.md` `C:relative.md`'), ['C:/My Files/notes.md']);
  assert.deepEqual(fileReferences('"C:\\My Files\\notes.md" [literal percent](file:///C:/a%2520b.md)'), ['C:\\My Files\\notes.md', 'C:/a%20b.md']);
  const linkedImage = render('[![Overview](docs/overview.png)](docs/overview.png)');
  assert.equal((linkedImage.match(/class="file-reference"/g) || []).length, 1);
  assert.match(linkedImage, />Overview<\/span>/);
});

test('editor markers are display-only and preserve literal Markdown', () => {
  const source = 'Refresh and *literal*[1].';
  const projection = sourceProjection(source, [{ start: 0, end: 7, number: 1 }]);
  assert.equal(projection.text, '*Refresh*[1] and *literal*[1].');
  assert.equal(sourceWithoutMarkers(projection), source);
  const edited = editProjection(projection, '*Reload*[1] and *literal*[1].', { start: 1, end: 8 });
  assert.equal(sourceWithoutMarkers(edited), 'Reload and *literal*[1].');
  assert.equal(sourceWithoutMarkers(editProjection(projection, '*Refresh*[1] and *literal*[1]. Typed *text*[2].')),
    source + ' Typed *text*[2].');
});

test('editor retains marker ownership across insertions, deletes and overlapping annotations', () => {
  const projection = sourceProjection('Refresh now', [{ start: 0, end: 7, number: 1 }, { start: 0, end: 11, number: 2 }]);
  assert.equal(sourceWithoutMarkers(projection), 'Refresh now');
  assert.equal(sourceWithoutMarkers(editProjection(projection, '*' + projection.text, { start: 0, end: 0 })), '*Refresh now');
  assert.equal(sourceWithoutMarkers(editProjection(projection, 'Replacement', { start: 0, end: projection.text.length })), 'Replacement');
  const single = sourceProjection('Refresh now', [{ start: 0, end: 7, number: 1 }]);
  assert.equal(sourceWithoutMarkers(editProjection(single, single.text.slice(13), { start: 0, end: 13 })), 'now');
});

test('approval phrases (F10)', () => {
  for (const t of ['LGTM', 'lgtm!', 'Looks good to me.', 'all good, ship it 👍', '👍', 'Approved']) assert.ok(core.isApproval(t), t);
  for (const t of ['looks good but rename X', 'unapproved', 'not ok', '', 'fix step 2']) assert.ok(!core.isApproval(t), t);
});

test('decision rules (F10)', () => {
  const doc = '# Plan\n- a';
  assert.equal(core.decide({ action: 'done' }, doc), 'approved');
  assert.equal(core.decide({ action: 'done', comments: [{ text: 'LGTM' }], overall: 'all good' }, doc), 'approved');
  assert.equal(core.decide({ action: 'done', comments: [{ text: 'use Redis' }] }, doc), 'feedback');
  assert.equal(core.decide({ action: 'done', edited: doc }, doc), 'approved', 'unchanged edit is not a change');
  assert.equal(core.decide({ action: 'done', edited: doc + 'x' }, doc), 'feedback');
  assert.equal(core.decide({ action: 'done', images: [{}] }, doc), 'feedback');
  assert.equal(core.decide({ action: 'changes', comments: [{ text: 'LGTM' }] }, doc), 'feedback', 'Request changes always sends feedback');
  assert.equal(core.decide({ action: 'done', comments: [{ text: 'ship it' }] }, doc, ['ship it']), 'approved', 'custom list');
});

test('feedback format (F11)', () => {
  const text = core.formatFeedback({
    id: 'p-0123456789abcdef', action: 'changes',
    comments: [{ path: ['Plan', 'Step 2'], quote: 'use a  queue', text: 'Use Service Bus' }],
    diff: core.unifiedDiff('a\nb\nc', 'a\nB\nc'),
    images: [{ file: '/x/img-1.png', path: ['Plan'], quote: '', caption: 'error dialog' }],
    overall: 'Close',
  });
  assert.match(text, /^Review p-0123456789abcdef: the user requested changes\./);
  assert.match(text, /1\. § Plan > Step 2 — "use a queue" → Use Service Bus/);
  assert.match(text, /```diff\n--- original\n\+\+\+ edited\n@@ -1,3 \+1,3 @@\n a\n-b\n\+B\n c\n```/);
  assert.match(text, /- \/x\/img-1\.png — at § Plan → error dialog/);
  assert.match(text, /## Overall comment\nClose$/);
  assert.ok(text.indexOf('## Comments') < text.indexOf('## Edits') && text.indexOf('## Edits') < text.indexOf('## Screenshots'));
});

test('unified diff', () => {
  assert.equal(core.unifiedDiff('same', 'same'), '');
  const d = core.unifiedDiff(Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n'), Array.from({ length: 20 }, (_, i) => (i === 2 || i === 17 ? `X${i}` : `l${i}`)).join('\n'));
  assert.equal((d.match(/^@@/gm) || []).length, 2, 'far-apart changes make two hunks');
  assert.match(core.unifiedDiff('', 'new'), /\+new/);
});

test('markdown escapes all HTML', () => {
  const html = render('# T <img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) [ok](https://e.com/?a=1&b=2) `<b>`\n\n| a | <i>b</i> |\n|---|---|\n| 1 | 2 |');
  assert.ok(!/<script|<img|<i>|javascript:|onerror=alert/i.test(html.replace(/&lt;[^&]*&gt;/g, '')), html);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<a href="https:\/\/e\.com\/\?a=1&amp;b=2"/);
  assert.match(html, /<code>&lt;b&gt;<\/code>/);
});

test('markdown tables remain accessible and preserve inline code for constrained layouts', () => {
  const html = render('| Endpoint | Body |\n|---|---|\n| `POST /api/items` | `{"value":"abcdef"}` |');
  assert.match(html, /<div class="table-scroll" role="region" aria-label="Table, scroll horizontally if needed" tabindex="0"><table class="blk"/);
  assert.match(html, /<td><code>POST \/api\/items<\/code><\/td>/);
  assert.match(html, /<td><code>\{&quot;value&quot;:&quot;abcdef&quot;\}<\/code><\/td>/);
});

test('markdown heading paths', () => {
  const html = render('# A\n## B\ntext\n# C\n- item\n  - sub');
  assert.match(html, /<p class="blk" data-path="\[&quot;A&quot;,&quot;B&quot;\]">text<\/p>/);
  assert.match(html, /data-path="\[&quot;C&quot;\]"><ul><li>item<ul><li>sub<\/li><\/ul><\/li><\/ul>/);
});

test('markdown fragment links target headings and safe explicit anchors', () => {
  const html = render('[Go](#scope-header-risk-and-launch-decision)\n\n## Scope-header risk & launch decision\n\n## Scope-header risk & launch decision\n\n<details>\n<summary>More</summary>\n\nHeading *with* `code`\n-------------------\n</details>\n\n<a id="custom-id"></a>\n<sup>[Back](#custom-id)</sup>');
  assert.match(html, /<a href="#scope-header-risk-and-launch-decision" data-anchor-link>/);
  assert.match(html, /data-anchor="scope-header-risk--launch-decision"/);
  assert.match(html, /data-anchor="scope-header-risk--launch-decision-1"/);
  assert.match(html, /data-anchor="heading-with-code"/);
  assert.match(html, /<span data-anchor="custom-id"><\/span>/);
  assert.match(html, /<sup><a href="#custom-id" data-anchor-link>Back<\/a><\/sup>/);
  assert.match(render('## foo_bar and *emphasis*'), /data-anchor="foo_bar-and-emphasis"/);
  assert.doesNotMatch(render('<a id="x" onclick="alert(1)"></a>'), /<a /);
});

test('ordered list numbering continues across blank lines and preserves the starting number', () => {
  const html = render('## Proposal\n\n1. First.\n\n2. Second.\n\n3. Third.\n\nAfter list.\n\n4. Separate list.');
  assert.match(html, /<ol><li>First\.<\/li><li>Second\.<\/li><li>Third\.<\/li><\/ol>/);
  assert.match(html, /<p class="blk"[^>]*>After list\.<\/p>\n<div class="blk"[^>]*><ol start="4"><li>Separate list\.<\/li><\/ol>/);
  assert.match(render('7. First\n8. Next'), /<ol start="7"><li>First<\/li><li>Next<\/li><\/ol>/);
  assert.match(render('1. Ordered\n\n- Unordered'), /<ol><li>Ordered<\/li><\/ol>.*<ul><li>Unordered<\/li><\/ul>/s);
  assert.match(render('1. Parent\n   3. Nested\n\n   4. Next\n\n2. Next parent'),
    /<ol><li>Parent<ol start="3"><li>Nested<\/li><li>Next<\/li><\/ol><\/li><li>Next parent<\/li><\/ol>/);
  const withBlocks = render('## Proposal\n\n1. First\n\n2. Second\n\n3. Third\n\n   Explanation.\n\n   ```json\n   {"ok": true}\n   ```\n\n4. Fourth');
  assert.match(withBlocks, /<li>Third<p class="blk" data-path="\[&quot;Proposal&quot;\]">Explanation\.<\/p>\n<pre class="blk"[^>]*><code>\{&quot;ok&quot;: true\}<\/code><\/pre><\/li><li>Fourth<\/li><\/ol>/);
});

test('emphasis can surround inline code without exposing literal Markdown or unsafe HTML', () => {
  const html = render('A **`Surface OBO requests to user`** setting, and *`<tag>`*.\n\n`**literal**`');
  assert.match(html, /<strong><code>Surface OBO requests to user<\/code><\/strong>/);
  assert.match(html, /<em><code>&lt;tag&gt;<\/code><\/em>/);
  assert.match(html, /<code>\*\*literal\*\*<\/code>/);
  assert.doesNotMatch(html, /<tag>/);
  assert.match(render('**`details.md`**'), /<strong><span class="file-reference"[^>]*><code>details\.md<\/code><\/span><\/strong>/);
  assert.match(render('[`safe`](https://example.com)'), /<a href="https:\/\/example.com"[^>]*><code>safe<\/code><\/a>/);
});

test('comment box highlighting keeps every source character and escapes HTML', () => {
  const text = '# Title\n**bold** and *it* and _it_ `code` ~~gone~~ [link](https://x.y)\n- item\n> quote\n```\n<b>x</b>\n```\nsnake_case 2*3*4 <img src=x>\n';
  const html = highlightSource(text);
  const plain = html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  assert.equal(plain, `${text} `, 'the text layer must match the textarea exactly');
  for (const cls of ['md-h', 'md-b', 'md-i', 'md-code', 'md-s', 'md-a', 'md-q', 'md-mark']) assert.match(html, new RegExp(`class="${cls}"`));
  assert.doesNotMatch(html, /<img|<b>/);
  assert.doesNotMatch(highlightSource('snake_case_name and 2*3*4'), /md-i/);
});

test('markdown renders safe details and setext headings', () => {
  const html = render('Summary\n=======\n\n<details>\n<summary>More info</summary>\n\nSafe **Markdown**.\n\n<script>alert(1)</script>\n</details>');
  assert.match(html, /<h1 class="blk"[^>]*>Summary<\/h1>/);
  assert.match(html, /<details class="blk"[^>]*><summary>More info<\/summary>/);
  assert.match(html, /Safe <strong>Markdown<\/strong>\./);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});
