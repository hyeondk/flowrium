export { default as dictionaryLimits } from '../electron/dictionary-limits.json';

export interface DictionaryEntry {
  id: string;
  term: string;
  createdAt: string;
  definition?: string;
  categoryId?: string;
}

export interface DictionaryCategory {
  id: string;
  name: string;
}

export interface DictionaryQuery {
  search?: string;
  categoryId?: string | null;
  offset?: number;
}

export interface DictionaryState {
  revision: number;
  includeInChat: boolean;
  categories: DictionaryCategory[];
  entries: DictionaryEntry[];
  total: number;
  nextOffset?: number;
}

export type DictionaryInput = Pick<DictionaryEntry, 'term' | 'definition'> & {
  id?: string;
  categoryId?: string | null;
};

export type DictionaryAction =
  | { action: 'save'; revision: number; entry: DictionaryInput }
  | { action: 'delete'; revision: number; id: string }
  | { action: 'category-save'; revision: number; category: { id?: string; name: string } }
  | { action: 'category-delete'; revision: number; id: string }
  | { action: 'settings'; revision: number; includeInChat: boolean };

export interface DictionaryAPI {
  dictionaryState(query?: DictionaryQuery): Promise<DictionaryState>;
  dictionaryAction(input: DictionaryAction, query?: DictionaryQuery): Promise<DictionaryState>;
}
