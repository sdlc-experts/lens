import { renderMarkdown } from './markdown';
import { enhanceMarkdown } from './markdown-enhance';

const ctx = { path: 'docs/a.md', blobBase: 'https://github.com/acme/widgets/blob/main', mdPaths: new Set<string>() };

function page(md: string) {
  const host = document.createElement('div');
  host.innerHTML = renderMarkdown(md, ctx);
  document.body.append(host);
  return host;
}

describe('enhanceMarkdown', () => {
  it('never shows a diagram source while Mermaid loads: a placeholder takes its place at once', async () => {
    const host = page('Before\n\n```mermaid\ngraph TD; A-->B\n```\n\nAfter');
    const drawing = enhanceMarkdown(host);
    // Same step as the HTML going in, before any library has loaded.
    expect(host.querySelector('pre.diagram-src')).toBeNull();
    expect(host.querySelector('.skeleton.diagram-loading[role="status"]')?.textContent).toBe('Drawing the diagram');
    await drawing;
    expect(host.querySelector('.diagram-loading')).toBeNull();
    // Drawn, or (where the browser can't lay it out, as in this test DOM) the source back, with a note.
    const drawn = host.querySelector('figure.diagram svg');
    const restored = host.querySelector('pre.diagram-src');
    expect(drawn ?? restored).not.toBeNull();
    if (restored) expect(restored.nextElementSibling?.textContent).toContain("Couldn't draw this diagram");
    host.remove();
  }, 30000);

  it('puts a placeholder where a block of math will be drawn, and leaves inline math in the text', () => {
    const host = page('Area $\\pi r^2$.\n\n$$\nx^2\n$$');
    void enhanceMarkdown(host, () => false);
    expect(host.querySelector('pre.math-block')).toBeNull();
    expect(host.querySelector('.skeleton.math-loading')).not.toBeNull();
    expect(host.querySelector('code.math-inline')?.textContent).toBe('\\pi r^2');
    host.remove();
  });
});
