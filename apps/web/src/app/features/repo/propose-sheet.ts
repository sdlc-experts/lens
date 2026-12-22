import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { ApiService, UiError, toUiError } from '../../core/api.service';
import { renderMarkdown } from '../../core/markdown';
import { Change, FormControl, ProposalPr, ProposalPreview, RepoFile } from '../../core/models';
import { ErrorNote } from '../../shared/error-note';
import { DiffFiles } from '../../shared/diff-files';
import { MarkdownBody } from '../../shared/markdown-body';
import { MdEditor } from '../../shared/md-editor';

export type ProposeMode = 'edit' | 'move' | 'delete' | 'create';
type Step = 'compose' | 'review' | 'done';

/** What a form control holds while editing: a vocabulary name, a date or text, or a list (of texts or item keys). */
type FieldValue = string | string[];

function initial(c: FormControl): FieldValue {
  const v = c.value;
  if (c.control === 'list' || c.control === 'refs') return Array.isArray(v) ? v.map(String) : [];
  if (v && typeof v === 'object' && 'name' in v) return String((v as { name: unknown }).name);
  return v === null || v === undefined ? '' : String(v as string | number);
}

/**
 * Unsent edits, per file, for this browser session only (forms skill: a long form keeps its draft). They live in
 * memory, never in browser storage: the text may come from a private repository. A draft is offered again only
 * while the file is unchanged on GitHub (same blob SHA).
 */
interface Draft {
  sha: string;
  values: Record<string, FieldValue>;
  body: string;
}
const drafts = new Map<string, Draft>();

const same = (a: FieldValue, b: FieldValue) => (Array.isArray(a) && Array.isArray(b) ? a.join('\u0000') === b.join('\u0000') : a === b);

/**
 * "Propose changes" (D-036): the declared form, the Markdown editor, or a move, delete or new file.
 * Every change becomes one pull request opened by the GitHub App (D-034), and the person reviews the exact
 * diff first: the API plans the commit with the same checks and returns every file before and after.
 * A slide-over sheet: the document stays in view, and the native modal <dialog> traps focus.
 */
@Component({
  selector: 'app-propose-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorNote, MdEditor, MarkdownBody, DiffFiles],
  templateUrl: './propose-sheet.html',
  styleUrl: './propose-sheet.scss',
})
export class ProposeSheet {
  private readonly api = inject(ApiService);
  readonly repo = input.required<string>();
  readonly blobBase = input.required<string>();
  readonly mdPaths = input.required<ReadonlySet<string>>();
  readonly created = output<ProposalPr>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  protected readonly mode = signal<ProposeMode>('edit');
  protected readonly file = signal<RepoFile | null>(null);
  protected readonly step = signal<Step>('compose');
  protected readonly closing = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<UiError | null>(null);
  protected readonly pr = signal<ProposalPr | null>(null);
  protected readonly preview = signal<ProposalPreview | null>(null);
  protected readonly showPreview = signal(false);
  /** Review was clicked with nothing to propose: say what is missing, next to the button. */
  protected readonly tried = signal(false);
  /** A draft of this file was put back when the sheet opened. */
  protected readonly restored = signal(false);
  private returnFocus: HTMLElement | null = null;

  protected readonly values = signal<Record<string, FieldValue>>({});
  protected readonly body = signal('');
  protected readonly target = signal('');
  protected readonly newText = signal('# Title\n\n');
  protected readonly title = signal('');
  protected readonly description = signal('');

  protected readonly form = computed(() => this.file()?.edit.form ?? []);
  protected readonly canText = computed(() => !!this.file()?.edit.text);

  constructor() {
    // Keep the draft of an edit while the sheet is open; forget it when nothing is changed any more.
    effect(() => {
      const f = this.file();
      const values = this.values();
      const body = this.body();
      if (!f || untracked(this.mode) !== 'edit' || untracked(this.step) !== 'compose') return;
      const key = this.draftKey(f.path);
      if (untracked(this.changes)) drafts.set(key, { sha: f.sha, values, body });
      else drafts.delete(key);
    });
  }

  private draftKey(path: string) {
    return `${this.repo()}:${path}`;
  }

  protected discardDraft() {
    const f = this.file();
    if (!f) return;
    drafts.delete(this.draftKey(f.path));
    this.values.set(Object.fromEntries((f.edit.form ?? []).map((c) => [c.field, initial(c)])));
    this.body.set(f.body);
    this.restored.set(false);
    this.editorKey.update((n) => n + 1);
  }

  /** Bumped to rebuild the editor with new text (CodeMirror reads its value once). */
  protected readonly editorKey = signal(0);

  open(mode: ProposeMode, file: RepoFile | null, opts: { dir?: string; returnFocus?: HTMLElement | null } = {}) {
    this.mode.set(mode);
    this.file.set(file);
    this.step.set('compose');
    this.error.set(null);
    this.pr.set(null);
    this.preview.set(null);
    this.showPreview.set(false);
    this.closing.set(false);
    this.tried.set(false);
    this.returnFocus = opts.returnFocus ?? null;
    const draft = file && mode === 'edit' ? drafts.get(this.draftKey(file.path)) : undefined;
    const fresh = draft && draft.sha === file?.sha ? draft : undefined;
    if (draft && !fresh && file) drafts.delete(this.draftKey(file.path)); // the file changed on GitHub since
    this.restored.set(!!fresh);
    this.values.set(fresh?.values ?? Object.fromEntries((file?.edit.form ?? []).map((c) => [c.field, initial(c)])));
    this.body.set(fresh?.body ?? file?.body ?? '');
    this.editorKey.update((n) => n + 1);
    this.target.set(file?.path ?? '');
    const dir = opts.dir ? `${opts.dir}/` : '';
    this.target.set(mode === 'create' ? `${dir}new-file.md` : (file?.path ?? ''));
    this.newText.set('# Title\n\n');
    this.description.set('');
    this.title.set('');
    const el = this.dialog().nativeElement;
    el.showModal();
    queueMicrotask(() => el.querySelector<HTMLElement>('.sheet-body input:not(:disabled), .sheet-body select:not(:disabled), .sheet-body button')?.focus());
  }

  /** Switch between edit, move and delete without losing what was typed. */
  protected setMode(m: ProposeMode) {
    this.mode.set(m);
    this.error.set(null);
    if (m === 'move' && this.target() === this.file()?.path) this.target.set(this.file()!.path);
  }

  protected setValue(field: string, v: FieldValue) {
    this.values.update((o) => ({ ...o, [field]: v }));
  }

  protected listText(field: string): string {
    const v = this.values()[field];
    return Array.isArray(v) ? v.join(', ') : '';
  }

  protected setList(field: string, text: string) {
    this.setValue(field, text.split(',').map((s) => s.trim()).filter(Boolean));
  }

  /** A refs control: the keys picked so far. */
  protected refs(field: string): string[] {
    const v = this.values()[field];
    return Array.isArray(v) ? v : [];
  }

  /** The option a refs entry shows: its title as LENS.md displays it, or the bare key when the item is gone. */
  protected refLabel(c: FormControl, key: string): string {
    return c.options?.find((o) => o.name === key)?.label ?? key;
  }

  /** The refs picker that is open (one at a time): its field, what was typed, and the highlighted option. */
  protected readonly pick = signal<{ field: string | null; query: string; active: number }>({ field: null, query: '', active: 0 });

  protected pickerOpen(field: string): boolean {
    return this.pick().field === field;
  }

  /** The options not picked yet whose title or key contains what was typed. */
  protected matches(c: FormControl): { name: string; label: string }[] {
    const taken = this.refs(c.field);
    const q = this.pick().field === c.field ? this.pick().query.trim().toLowerCase() : '';
    return (c.options ?? []).filter((o) => !taken.includes(o.name) && (!q || o.label.toLowerCase().includes(q) || o.name.toLowerCase().includes(q)));
  }

  protected openPicker(field: string) {
    if (this.pick().field !== field) this.pick.set({ field, query: '', active: 0 });
  }

  protected typePicker(field: string, query: string) {
    this.pick.set({ field, query, active: 0 });
  }

  protected hoverOption(i: number) {
    this.pick.update((p) => ({ ...p, active: i }));
  }

  protected closePicker(field: string) {
    if (this.pick().field === field) this.pick.set({ field: null, query: '', active: 0 });
  }

  /** Arrows move, Enter adds, Escape closes the list (not the sheet), Backspace in an empty box removes the last pick. */
  protected pickerKey(c: FormControl, e: KeyboardEvent) {
    const list = this.matches(c);
    const p = this.pick();
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        if (p.field !== c.field) return this.openPicker(c.field);
        if (!list.length) return;
        const step = e.key === 'ArrowDown' ? 1 : -1;
        this.hoverOption((p.active + step + list.length) % list.length);
        queueMicrotask(() => document.getElementById(`ps-o-${c.field}-${this.pick().active}`)?.scrollIntoView({ block: 'nearest' }));
        return;
      }
      case 'Enter':
        e.preventDefault();
        if (p.field === c.field && list[p.active]) this.addRef(c, list[p.active].name);
        return;
      case 'Escape':
        if (p.field === c.field) {
          e.preventDefault();
          e.stopPropagation();
          this.closePicker(c.field);
        }
        return;
      case 'Backspace': {
        const picked = this.refs(c.field);
        if (!p.query && picked.length) this.removeRef(c.field, picked[picked.length - 1]);
        return;
      }
    }
  }

  /** Adds a picked item and keeps the list open for the next one. */
  protected addRef(c: FormControl, key: string) {
    if (!this.refs(c.field).includes(key)) this.setValue(c.field, [...this.refs(c.field), key]);
    this.pick.set({ field: c.field, query: '', active: 0 });
  }

  protected removeRef(field: string, key: string) {
    this.setValue(field, this.refs(field).filter((k) => k !== key));
  }

  protected textValue(field: string): string {
    const v = this.values()[field];
    return Array.isArray(v) ? v.join(', ') : (v ?? '');
  }

  /** The proposal as the API takes it, or null while nothing has changed. */
  protected readonly changes = computed<Change[] | null>(() => {
    const f = this.file();
    switch (this.mode()) {
      case 'create':
        return this.target().trim() ? [{ op: 'create', path: this.target().trim(), text: this.newText() }] : null;
      case 'delete':
        return f ? [{ op: 'delete', path: f.path, baseSha: f.sha }] : null;
      case 'move':
        return f && this.target().trim() && this.target().trim() !== f.path ? [{ op: 'rename', path: f.path, to: this.target().trim(), baseSha: f.sha }] : null;
      case 'edit': {
        if (!f) return null;
        const values: Record<string, FieldValue> = {};
        for (const c of f.edit.form ?? []) {
          const v = this.values()[c.field];
          if (!c.locked && v !== undefined && !same(v, initial(c))) values[c.field] = v;
        }
        const bodyChanged = this.canText() && this.body() !== f.body;
        if (Object.keys(values).length) return [{ op: 'fields', path: f.path, values, baseSha: f.sha, ...(bodyChanged ? { body: this.body() } : {}) }];
        if (bodyChanged) return [{ op: 'edit', path: f.path, text: f.text.slice(0, f.text.length - f.body.length) + this.body(), baseSha: f.sha }];
        return null;
      }
    }
  });

  protected readonly heading = computed(() => {
    const f = this.file();
    const name = f?.item?.title ?? f?.file.title ?? f?.path ?? '';
    return { edit: `Propose changes to ${name}`, move: `Move or rename ${name}`, delete: `Delete ${name}`, create: 'Propose a new file' }[this.mode()];
  });

  private defaultTitle(): string {
    const f = this.file();
    const name = f?.item?.title ?? f?.file.title ?? f?.path ?? '';
    switch (this.mode()) {
      case 'create':
        return `Add ${this.target().trim()}`;
      case 'delete':
        return `Delete ${f?.path}`;
      case 'move':
        return `Move ${f?.path} to ${this.target().trim()}`;
      default:
        return `Update ${name}`;
    }
  }

  protected readonly previewHtml = computed(() => {
    const path = this.mode() === 'create' ? this.target() : (this.file()?.path ?? '');
    return renderMarkdown(this.mode() === 'create' ? this.newText() : this.body(), { path, blobBase: this.blobBase(), mdPaths: this.mdPaths() });
  });

  protected async review() {
    const changes = this.changes();
    this.tried.set(true);
    if (!changes) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.preview.set(await this.api.preview(this.repo(), changes));
      if (!this.title()) this.title.set(this.defaultTitle());
      this.step.set('review');
    } catch (e) {
      this.error.set(toUiError(e, 'the preview'));
    } finally {
      this.busy.set(false);
    }
  }

  protected async submit() {
    const changes = this.changes();
    if (!changes) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const pr = await this.api.propose(this.repo(), this.title().trim() || this.defaultTitle(), this.description().trim(), changes);
      this.pr.set(pr);
      const f = this.file();
      if (f) drafts.delete(this.draftKey(f.path));
      this.restored.set(false);
      this.step.set('done');
      this.created.emit(pr);
    } catch (e) {
      this.error.set(toUiError(e, 'the pull request'));
    } finally {
      this.busy.set(false);
    }
  }

  protected back() {
    this.step.set('compose');
    this.error.set(null);
  }

  /** Exit animation (ease-in, 150ms); Escape is never blocked by it. */
  close() {
    if (this.busy()) return;
    const el = this.dialog().nativeElement;
    if (!el.open) return;
    this.closing.set(true);
    const done = () => {
      el.close();
      this.closing.set(false);
      this.returnFocus?.focus();
    };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) done();
    else setTimeout(done, 150);
  }

  protected onCancel(e: Event) {
    e.preventDefault();
    this.close();
  }

  protected onBackdrop(e: MouseEvent) {
    if (e.target === this.dialog().nativeElement) this.close();
  }

  protected optionHint(c: FormControl): string | null {
    // lockedBy is the value of the declared lockedWhen expression, e.g. what replaced this item.
    return c.locked ? `Locked by ${c.lockedBy ?? 'LENS.md'}` : null;
  }
}
