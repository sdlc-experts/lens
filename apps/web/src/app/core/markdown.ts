import { Marked, Renderer, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import markedFootnote from 'marked-footnote';

/**
 * Renders a document's Markdown. Docs come from repositories anyone may control, so the text is
 * untrusted (D-017):
 * - raw HTML in the markdown is dropped (shown as text), never rendered, except <details> and <summary> (D-057);
 * - images never load (no tracking pixels, no IP leak to whoever wrote the doc); only their alt text shows;
 * - links are kept only for http(s), in-page anchors and repo-relative paths; anything else
 *   (javascript:, data:, vbscript:…) becomes plain text. External links open with noopener/noreferrer.
 * A relative link to a Markdown file Lens shows opens inside Lens (class "mdref", href "?path=…"); other
 * relative links open the file on GitHub. Nothing here knows a layout or an ID format (D-033).
 * Angular's sanitizer still runs on top when the result is bound with [innerHTML].
 */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface MarkdownContext {
  /** The document's own path, to resolve relative links. */
  path: string;
  /** The repository's blob URL on its default branch, e.g. https://github.com/o/r/blob/main. */
  blobBase: string;
  /** Markdown files Lens shows in the repository. */
  mdPaths: ReadonlySet<string>;
}

/** Resolves a relative link against a file's folder; null when it leaves the repository. */
export function resolvePath(from: string, href: string): string | null {
  const parts = from.split('/').slice(0, -1);
  for (const seg of href.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to dashes. */
export function slugOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

/** GitHub's alerts (`> [!NOTE]`…) as the design system's callouts: label and tone. */
const ALERTS: Record<string, [string, string]> = {
  note: ['Note', 'lilac-soft'],
  tip: ['Tip', 'mint'],
  important: ['Important', 'lilac-soft'],
  warning: ['Warning', 'sun'],
  caution: ['Caution', 'danger'],
};

/** Plain text of rendered inline HTML, for a heading's slug. */
const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/**
 * Math, as GitHub writes it: `$…$` inline and `$$…$$` as a block. Left as code here; KaTeX draws it once the
 * page is shown (markdown-enhance.ts), so without it the TeX still reads as code.
 */
const mathBlock: TokenizerAndRendererExtension = {
  name: 'mathBlock',
  level: 'block',
  start: (src) => /^\$\$/m.exec(src)?.index,
  tokenizer(src) {
    const m = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(src);
    return m ? { type: 'mathBlock', raw: m[0], text: m[1].trim() } : undefined;
  },
  renderer: (t) => `<pre class="math-block"><code>${esc(String(t['text']))}</code></pre>\n`,
};
const mathInline: TokenizerAndRendererExtension = {
  name: 'mathInline',
  level: 'inline',
  start: (src) => {
    const i = src.indexOf('$');
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    // No space just inside the dollars and no digit right after, so "$5 and $10" stays text.
    const m = /^\$(?!\s)((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/.exec(src);
    return m ? { type: 'mathInline', raw: m[0], text: m[1] } : undefined;
  },
  renderer: (t) => `<code class="math-inline">${esc(String(t['text']))}</code>`,
};

/**
 * The element a `#fragment` points to. Angular's sanitizer drops `id`, so headings and footnotes carry a
 * `to-<fragment>` class instead (D-057).
 */
export function findTarget(host: ParentNode, fragment: string): HTMLElement | null {
  let want = fragment;
  try {
    want = decodeURIComponent(fragment);
  } catch {
    /* keep it as written */
  }
  return host.querySelector<HTMLElement>(`.to-${CSS.escape(want)}`) ?? host.querySelector<HTMLElement>(`.to-${CSS.escape(want.toLowerCase())}`);
}

export function renderMarkdown(body: string, ctx: MarkdownContext): string {
  const renderer = new Renderer();
  // Raw HTML shows as text, except <details> and <summary> (with no attribute but `open`), as GitHub folds text (D-057).
  renderer.html = ({ text }: Tokens.HTML | Tokens.Tag) =>
    esc(text).replace(/&lt;(\/?)(details|summary)(\s+open)?\s*&gt;/gi, (all, slash: string, tag: string, open?: string) =>
      open && (slash || tag.toLowerCase() !== 'details') ? all : `<${slash}${tag.toLowerCase()}${open ? ' open' : ''}>`,
    );
  // Angular's sanitizer drops <input>, so a task shows as a box or a tick.
  renderer.checkbox = ({ checked }: Tokens.Checkbox) =>
    `<span class="task${checked ? ' done' : ''}" aria-hidden="true">${checked ? '☑' : '☐'}</span><span class="sr-only">${checked ? 'Done:' : 'To do:'}</span> `;
  // Diagrams and math stay code until markdown-enhance.ts draws them; other code keeps its language for colours.
  renderer.code = ({ text, lang }: Tokens.Code) => {
    const l = (lang ?? '').trim().split(/\s+/)[0].toLowerCase();
    if (l === 'mermaid') return `<pre class="diagram-src"><code>${esc(text)}</code></pre>\n`;
    if (l === 'math') return `<pre class="math-block"><code>${esc(text)}</code></pre>\n`;
    return `<pre><code${/^[\w+#.-]+$/.test(l) ? ` class="language-${l}"` : ''}>${esc(text)}</code></pre>\n`;
  };
  // A heading is a jump target, with a link to itself; repeated titles get -1, -2… as on GitHub.
  const seen = new Map<string, number>();
  renderer.heading = function (this: Renderer, { tokens, depth }: Tokens.Heading) {
    const inner = this.parser.parseInline(tokens);
    const base = slugOf(textOf(inner));
    if (!base) return `<h${depth}>${inner}</h${depth}>\n`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const slug = esc(n ? `${base}-${n}` : base);
    return `<h${depth} class="to-${slug}">${inner} <a class="anchor" href="#${slug}" aria-label="Link to this section">#</a></h${depth}>\n`;
  };
  renderer.blockquote = function (this: Renderer, { tokens }: Tokens.Blockquote) {
    const inner = this.parser.parse(tokens);
    const m = /^<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(\n|<\/p>\n?)/i.exec(inner);
    if (!m) return `<blockquote>\n${inner}</blockquote>\n`;
    const [label, tone] = ALERTS[m[1].toLowerCase()];
    const rest = (m[2] === '\n' ? '<p>' : '') + inner.slice(m[0].length);
    return `<div class="callout ${tone} alert" role="note"><p class="alert-title">${label}</p>\n${rest}</div>\n`;
  };
  renderer.image = ({ text }: Tokens.Image) => (text ? `<span class="img-alt">[image: ${esc(text)}]</span>` : '');
  renderer.link = function (this: Renderer, { href, tokens }: Tokens.Link) {
    const label = this.parser.parseInline(tokens);
    const h = href.trim();
    if (/^https?:\/\//i.test(h)) return `<a href="${esc(h)}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;
    if (h.startsWith('#')) return `<a href="${esc(h)}">${label}</a>`;
    if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//')) return label; // any other scheme is dropped
    const [target, anchor] = h.split('#');
    let decoded: string;
    try {
      decoded = decodeURIComponent(target);
    } catch {
      return label;
    }
    const path = decoded.startsWith('/') ? decoded.slice(1) : resolvePath(ctx.path, decoded);
    if (!path) return label;
    if (ctx.mdPaths.has(path)) return `<a class="mdref" href="?path=${encodeURIComponent(path)}${anchor ? '#' + esc(anchor) : ''}">${label}</a>`;
    if (!ctx.blobBase.startsWith('https://github.com/')) return label;
    return `<a href="${esc(`${ctx.blobBase}/${path.split('/').map(encodeURIComponent).join('/')}`)}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;
  };
  const html = new Marked({ gfm: true, breaks: false, renderer, extensions: [mathBlock, mathInline] })
    .use(markedFootnote())
    .parse(body, { async: false }) as string;
  // Footnotes and their references jump like headings: their ids become to-… classes.
  return html.replace(/<(a|li) id="(footnote-[^"]*)"/g, '<$1 class="to-$2"');
}
