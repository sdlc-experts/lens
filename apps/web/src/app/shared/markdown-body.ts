import { Directive, ElementRef, SecurityContext, effect, inject, input, output } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { enhanceMarkdown } from '../core/markdown-enhance';

/**
 * Shows rendered Markdown, as `[innerHTML]` would (Angular's sanitizer runs first, D-017), then draws its
 * diagrams, math and code colours (D-057). `rendered` fires once the HTML is in place and drawn.
 */
@Directive({ selector: '[appMarkdown]' })
export class MarkdownBody {
  readonly appMarkdown = input.required<string>();
  readonly rendered = output<HTMLElement>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly sanitizer = inject(DomSanitizer);
  private run = 0;

  constructor() {
    effect(() => {
      const html = this.appMarkdown();
      const run = ++this.run;
      this.host.innerHTML = this.sanitizer.sanitize(SecurityContext.HTML, html) ?? '';
      const live = () => run === this.run;
      // After the drawing: a diagram drawn above a heading moves it down.
      void enhanceMarkdown(this.host, live).then(() => {
        if (live()) this.rendered.emit(this.host);
      });
    });
  }
}
