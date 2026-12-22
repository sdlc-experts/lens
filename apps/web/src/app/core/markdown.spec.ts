import { findTarget, renderMarkdown, resolvePath, slugOf } from './markdown';

const ctx = { path: 'docs/notes/a.md', blobBase: 'https://github.com/acme/widgets/blob/main', mdPaths: new Set(['docs/notes/b.md', 'README.md']) };
const render = (md: string) => renderMarkdown(md, ctx);

describe('renderMarkdown (untrusted text)', () => {
  it('shows raw HTML as text instead of rendering it', () => {
    const html = render('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('never loads images, only shows their alt text', () => {
    const html = render('![tracker](https://evil.example/pixel.png)');
    expect(html).not.toContain('evil.example');
    expect(html).toContain('[image: tracker]');
  });

  it('drops dangerous link schemes and hardens external links', () => {
    expect(render('[x](javascript:alert(1))')).not.toContain('href');
    expect(render('[x](data:text/html,hi)')).not.toContain('href');
    expect(render('[x](//evil.example/a.md)')).not.toContain('href');
    expect(render('[x](https://example.com)')).toContain('rel="noopener noreferrer nofollow"');
  });

  it('opens Markdown files Lens shows inside Lens, and other relative links on GitHub', () => {
    expect(render('[b](b.md#setup)')).toContain('class="mdref" href="?path=docs%2Fnotes%2Fb.md#setup"');
    expect(render('[r](../../README.md)')).toContain('href="?path=README.md"');
    expect(render('[img](../pic.png)')).toContain('href="https://github.com/acme/widgets/blob/main/docs/pic.png"');
    expect(render('[gone](c.md)')).toContain('blob/main/docs/notes/c.md');
    expect(render('[out](../../../x.md)')).not.toContain('href');
  });

  it('keeps in-page anchors and knows no ID format', () => {
    expect(render('[why](#why)')).toContain('href="#why"');
    expect(render('See D-001.')).not.toContain('<a');
  });
});

describe('paths and anchors', () => {
  it('resolves relative paths and GitHub heading slugs', () => {
    expect(resolvePath('a/b/c.md', '../d.md')).toBe('a/d.md');
    expect(resolvePath('c.md', '../d.md')).toBeNull();
    expect(slugOf('Set up: the API (v2)!')).toBe('set-up-the-api-v2');
  });
});

describe('what GitHub renders (D-057)', () => {
  it('lets only <details> and <summary> through as HTML, with no attribute but open', () => {
    const html = render('<details open>\n<summary>More</summary>\n\nHidden **text**\n\n</details>');
    expect(html).toContain('<details open>');
    expect(html).toContain('<summary>More</summary>');
    expect(html).toContain('<strong>text</strong>');
    expect(render('<details onclick="x()">\n\nA\n\n</details>')).not.toContain('<details');
    expect(render('<summary open>x</summary>')).not.toContain('<summary');
    expect(render('<details>\n<script>alert(1)</script>\n</details>')).toContain('&lt;script&gt;');
  });

  it('turns GitHub alerts into callouts and leaves plain quotes alone', () => {
    const html = render('> [!WARNING]\n> Writes **pause**.');
    expect(html).toContain('<div class="callout sun alert" role="note"><p class="alert-title">Warning</p>');
    expect(html).toContain('<p>Writes <strong>pause</strong>.</p>');
    expect(render('> [!NOTE]\n\n> x')).toContain('class="callout lilac-soft alert"');
    expect(render('> Just a quote')).toContain('<blockquote>');
    expect(render('> [!BOGUS]\n> x')).toContain('<blockquote>');
  });

  it('shows task lists as boxes, since the sanitizer drops <input>', () => {
    const html = render('- [x] done\n- [ ] todo');
    expect(html).not.toContain('<input');
    expect(html).toContain('<span class="task done" aria-hidden="true">☑</span><span class="sr-only">Done:</span>');
    expect(html).toContain('<span class="task" aria-hidden="true">☐</span>');
  });

  it('gives headings a link and a to-<slug> target, numbering repeats as GitHub does', () => {
    const html = render('## Set *up*\n\n## Set up\n\n## !!!');
    expect(html).toContain('<h2 class="to-set-up">Set <em>up</em> <a class="anchor" href="#set-up"');
    expect(html).toContain('<h2 class="to-set-up-1">');
    expect(html).toContain('<h2>!!!</h2>');
  });

  it('renders footnotes whose links jump to to-… targets', () => {
    const html = render('Hi[^1].\n\n[^1]: One.');
    expect(html).toContain('<a class="to-footnote-ref-1" href="#footnote-1"');
    expect(html).toContain('<li class="to-footnote-1">');
    expect(html).not.toMatch(/ id="footnote-[^l]/);
  });

  it('leaves diagrams, math and code languages as escaped code for the page to draw', () => {
    expect(render('```mermaid\ngraph TD; A-->B<script>\n```')).toContain('<pre class="diagram-src"><code>graph TD; A--&gt;B&lt;script&gt;</code></pre>');
    expect(render('```math\nx^2\n```')).toContain('<pre class="math-block"><code>x^2</code></pre>');
    expect(render('$$\n\\frac{a}{b}\n$$')).toContain('<pre class="math-block"><code>\\frac{a}{b}</code></pre>');
    expect(render('Area $\\pi r^2$ here')).toContain('<code class="math-inline">\\pi r^2</code>');
    expect(render('From $5 to $10')).not.toContain('math-inline');
    expect(render('Costs \\$5 and $')).not.toContain('math-inline');
    expect(render('```ts\nconst a = 1;\n```')).toContain('<code class="language-ts">');
    expect(render('```"><x\ny\n```')).toContain('<pre><code>y');
  });
});

describe('findTarget', () => {
  it('finds a heading or footnote by its to- class, decoded and case-insensitive', () => {
    const host = document.createElement('div');
    host.innerHTML = render('## Ünïcode Title\n\nHi[^a].\n\n[^a]: Note.');
    expect(findTarget(host, '%C3%BCn%C3%AFcode-title')?.tagName).toBe('H2');
    expect(findTarget(host, 'Ünïcode-Title')?.tagName).toBe('H2');
    expect(findTarget(host, 'footnote-a')?.tagName).toBe('LI');
    expect(findTarget(host, 'missing')).toBeNull();
  });
});
