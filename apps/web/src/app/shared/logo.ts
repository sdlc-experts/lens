import { ChangeDetectionStrategy, Component } from '@angular/core';

/** The SDLC Experts mark and the product name: the design system's .logo, with its logo-mark.svg. */
@Component({
  selector: 'app-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'logo' },
  template: `<img class="logo-mark" src="https://sdlc-experts.com/design/v1/logo-mark.svg" width="34" height="34" alt="" />Lens`,
})
export class Logo {}
