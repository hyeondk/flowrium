export type ComposerFormat = 'bold' | 'italic' | 'orderedList' | 'unorderedList';

export interface ComposerMarkdownEditor {
  view: HTMLElement;
  refresh(): void;
  dispose(): void;
  focus(options?: FocusOptions): void;
  selection(): {start: number; end: number};
  setSelectionRange(start: number, end?: number): void;
  format(kind: ComposerFormat): void;
}

export function attachComposerMarkdown(input: HTMLTextAreaElement, host: HTMLElement, scope?: object): ComposerMarkdownEditor;
export function editorFor(input?: HTMLTextAreaElement | null): ComposerMarkdownEditor | undefined;
export function focusComposer(input?: HTMLTextAreaElement | null, options?: FocusOptions): void;
