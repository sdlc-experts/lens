import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Analysis, PracticeFinding, RepoAnalysis } from '../../core/models';

/** Lens's own names for the areas "Analyze repository" judges (D-054), in the order they are shown. */
const AREAS: Record<string, string> = {
  clarity: 'Clarity',
  structure: 'Structure',
  'ai-practice': 'Running AI coding agents',
  context: 'Context engineering',
};

/** The result of Analyze (one document) or Analyze repository (D-054). Findings with an area are grouped under it. */
@Component({
  selector: 'app-analysis-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let a = analysis();
    <section class="panel card card-ai enter-fade" [attr.aria-labelledby]="headingId()">
      @if (a.gist) {
        <div class="gist callout lilac-soft">
          <h3 class="gist-label">{{ gistLabel() }}</h3>
          <p>{{ a.gist }}</p>
          <p class="gist-by small">{{ a.gistBy === 'rules' ? 'Picked from the text by built-in rules' : 'Written by AI' }}</p>
        </div>
      }
      <header>
        <div class="score price" [style.color]="scoreColor()">{{ a.score }}<small>/100</small></div>
        <div>
          <h3 [id]="headingId()">{{ heading() }}</h3>
          <p>{{ a.summary }}</p>
          <p class="small">Engine: {{ a.engine === 'heuristic' ? 'built-in rules' : 'AI' }} · {{ a.generatedAt.slice(0, 16).replace('T', ' ') }}</p>
        </div>
      </header>

      @for (g of groups(); track g.label) {
        <h4>{{ g.label }} ({{ g.passed }} of {{ g.items.length }} pass)</h4>
        <ul class="checks rows">
          @for (p of g.items; track $index) {
            <li [class]="p.verdict">
              <span class="v">{{ p.verdict === 'pass' ? 'Pass' : p.verdict === 'warn' ? 'Check' : 'Fail' }}</span>
              <div><b>{{ p.practice }}</b><span>{{ p.note }}</span></div>
            </li>
          }
        </ul>
      }
    </section>`,
  styles: `
    .panel { margin-top: 24px; }
    .gist-label { font-size: var(--text-xs); font-weight: 600; margin-bottom: 4px; }
    .gist p { max-width: 65ch; }
    .gist-by { margin-top: 8px; color: var(--muted); }
    header { display: flex; gap: 16px; align-items: flex-start; }
    .score { flex: none; min-width: 72px; font-variant-numeric: tabular-nums; }
    h3 { font-size: var(--text-md); }
    header p { margin: 4px 0 0; font-size: var(--text-sm); max-width: 65ch; }
    h4 { margin: 16px 0 10px; }
    .checks li { display: flex; gap: 12px; align-items: flex-start; font-size: var(--text-sm); }
    .checks li div { display: flex; flex-direction: column; }
    .checks b { font-weight: 500; color: var(--ink); }
    .checks span { color: var(--muted); }
    .v { flex: none; width: 48px; font-size: var(--text-xs); font-weight: 600; padding-top: 2px; }
    .pass .v { color: var(--ok); } .warn .v { color: var(--warn); } .fail .v { color: var(--danger); }
  `,
})
export class AnalysisPanel {
  readonly analysis = input.required<Analysis | RepoAnalysis>();
  readonly heading = input('Analysis');
  readonly gistLabel = input('What this says');
  protected readonly headingId = computed(() => `an-${this.heading().toLowerCase().replace(/\W+/g, '-')}`);
  protected readonly scoreColor = computed(() => (this.analysis().score >= 80 ? 'var(--ok)' : this.analysis().score >= 55 ? 'var(--warn)' : 'var(--danger)'));

  /** One group, "Best-practice checks", for a document; one per area, in a fixed order, for a repository. */
  protected readonly groups = computed(() => {
    const ps: PracticeFinding[] = this.analysis().practices;
    const group = (label: string, items: PracticeFinding[]) => ({ label, items, passed: items.filter((p) => p.verdict === 'pass').length });
    if (!ps.some((p) => p.area)) return [group('Best-practice checks', ps)];
    return Object.entries(AREAS)
      .map(([id, label]) => group(label, ps.filter((p) => p.area === id)))
      .filter((g) => g.items.length);
  });
}
