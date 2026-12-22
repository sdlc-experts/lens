/**
 * Draws what renderMarkdown leaves as code once it is on the page (D-057): Mermaid diagrams, KaTeX math and
 * code colours. Each library loads only when a document needs it. If one fails, its blocks stay readable code.
 * Untrusted text (D-017): Mermaid runs with securityLevel 'strict' (DOMPurify on its SVG, no click handlers),
 * KaTeX with trust off (no \href or \url links), and highlight.js escapes the code it colours.
 */

/** Read a design token, so diagrams use the page's colours and font without hardcoding them (D-025). */
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

let diagramCount = 0;
let mermaidReady: Promise<typeof import('mermaid').default> | null = null;

function loadMermaid() {
  mermaidReady ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily: token('--body'),
      themeVariables: {
        fontFamily: token('--body'),
        primaryColor: token('--lilac-soft'),
        primaryBorderColor: token('--ink'),
        primaryTextColor: token('--ink'),
        secondaryColor: token('--mint'),
        tertiaryColor: token('--paper'),
        lineColor: token('--ink'),
        textColor: token('--ink'),
        clusterBkg: token('--paper'),
        clusterBorder: token('--ink'),
        edgeLabelBackground: token('--white'),
        noteBkgColor: token('--sun'),
        noteBorderColor: token('--ink'),
      },
    });
    return mermaid;
  });
  mermaidReady.catch(() => (mermaidReady = null)); // a failed load is tried again next time
  return mermaidReady;
}

let katexStyles: Promise<void> | null = null;

function loadKatexStyles() {
  katexStyles ??= new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'katex.css';
    link.onload = () => resolve();
    const fail = () => {
      katexStyles = null; // try again next time
      link.remove();
      reject(new Error('katex.css did not load'));
    };
    link.onerror = fail;
    setTimeout(() => !link.sheet && fail(), 8000); // never a placeholder that spins forever
    document.head.append(link);
  });
  return katexStyles;
}

/** A short note under a block that could not be drawn; the code above it stays. */
function note(after: Element, text: string) {
  const p = document.createElement('p');
  p.className = 'small';
  p.textContent = text;
  after.after(p);
}

/**
 * Puts a loading placeholder in a block's place, synchronously, before its library loads: the source would
 * otherwise flash on screen until it is drawn. `restore` puts the source back, if drawing fails.
 */
function placeholder(block: HTMLElement, label: string) {
  const ph = document.createElement('div');
  ph.className = `skeleton md-loading ${block.classList.contains('diagram-src') ? 'diagram-loading' : 'math-loading'}`;
  ph.setAttribute('role', 'status');
  ph.innerHTML = `<span class="sr-only">${label}</span>`;
  block.replaceWith(ph);
  return { ph, restore: () => ph.isConnected && ph.replaceWith(block) };
}

async function drawDiagrams(host: HTMLElement, live: () => boolean) {
  const blocks = [...host.querySelectorAll<HTMLElement>('pre.diagram-src')].map((pre) => ({ pre, ...placeholder(pre, 'Drawing the diagram') }));
  if (!blocks.length) return;
  let mermaid: Awaited<ReturnType<typeof loadMermaid>>;
  try {
    mermaid = await loadMermaid();
  } catch (e) {
    blocks.forEach((b) => b.restore());
    throw e;
  }
  for (const { pre, ph, restore } of blocks) {
    if (!live()) return;
    const id = `lens-diagram-${++diagramCount}`;
    try {
      const { svg } = await mermaid.render(id, pre.textContent ?? '');
      if (!live()) return;
      const figure = document.createElement('figure');
      figure.className = 'diagram';
      figure.setAttribute('role', 'img');
      figure.setAttribute('aria-label', 'Diagram');
      figure.innerHTML = svg; // cleaned by Mermaid's strict mode
      // Natural size: Mermaid shrinks a wide diagram to the column, which makes its text unreadable. The frame scrolls instead.
      const drawn = figure.querySelector('svg');
      const width = drawn?.viewBox.baseVal?.width;
      if (drawn && width) {
        drawn.setAttribute('width', String(Math.ceil(width)));
        drawn.style.maxWidth = 'none';
      }
      ph.replaceWith(figure);
    } catch {
      document.getElementById(id)?.remove(); // Mermaid leaves its scratch element behind on a parse error
      restore();
      note(pre, "Couldn't draw this diagram. Its Mermaid source is shown instead.");
    }
  }
}

async function drawMath(host: HTMLElement, live: () => boolean) {
  const blocks = [...host.querySelectorAll<HTMLElement>('pre.math-block, code.math-inline')].map((el) =>
    el.tagName === 'PRE' ? { el, ...placeholder(el, 'Drawing the math') } : { el, ph: el, restore: () => true },
  );
  if (!blocks.length) return;
  let katex: typeof import('katex').default;
  try {
    // KaTeX and its stylesheet together: math drawn before its styles arrive shows twice for a moment.
    [{ default: katex }] = await Promise.all([import('katex'), loadKatexStyles()]);
  } catch (e) {
    blocks.forEach((b) => b.restore());
    throw e;
  }
  if (!live()) return;
  for (const { el, ph, restore } of blocks) {
    const display = el.tagName === 'PRE';
    const out = document.createElement(display ? 'div' : 'span');
    out.className = display ? 'math display' : 'math';
    try {
      katex.render(el.textContent ?? '', out, { displayMode: display, throwOnError: true, trust: false, maxSize: 20, maxExpand: 500 });
      ph.replaceWith(out);
    } catch {
      restore();
      el.title = "Couldn't draw this math";
    }
  }
}

async function colourCode(host: HTMLElement, live: () => boolean) {
  const blocks = [...host.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')];
  if (!blocks.length) return;
  const { default: hljs } = await import('highlight.js/lib/common');
  if (!live()) return;
  for (const code of blocks) {
    const lang = /language-([\w+#.-]+)/.exec(code.className)?.[1];
    if (!lang || !hljs.getLanguage(lang)) continue;
    code.innerHTML = hljs.highlight(code.textContent ?? '', { language: lang, ignoreIllegals: true }).value; // escaped by highlight.js
    code.classList.add('hljs');
  }
}

/** Draws everything it can in `host`. `live` says whether host still shows the same text. */
export async function enhanceMarkdown(host: HTMLElement, live: () => boolean = () => true): Promise<void> {
  await Promise.all(
    [drawDiagrams, drawMath, colourCode].map((step) =>
      step(host, live).catch(() => {
        /* a library failed to load: its blocks stay as code */
      }),
    ),
  );
}
