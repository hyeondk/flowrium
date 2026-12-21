export type SearchKind = 'all' | 'project' | 'conversation' | 'screen' | 'artifact' | 'file' | 'folder';
export type SearchScope = 'all' | 'title' | 'body' | 'tag' | 'path';
export type SearchDocument = {
  id: string;
  kind: Exclude<SearchKind, 'all'>;
  title: string;
  body: readonly string[];
  tags: readonly string[];
  path?: string;
  relativePath?: string;
  open(): void | Promise<void>;
};

export function searchText(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

export function searchNeedle(value: string) {
  return searchText(value).toLocaleLowerCase();
}

export function searchTags(value: string) {
  return [...value.matchAll(/(?:^|\s)#([\p{L}\p{N}][\p{L}\p{N}_-]*)/gu)].map(match => '#' + match[1]);
}

const includes = (value: string, needle: string) => searchNeedle(value).includes(needle);
const pathNeedle = (value: string) => searchNeedle(value).replaceAll('\\', '/');
const resultLimit = 60;

export function filterSearchDocuments(documents: SearchDocument[], kind: SearchKind) {
  return kind === 'all' ? documents : documents.filter(document => document.kind === kind);
}

type SearchResult = { document: SearchDocument; match: string; rank: number; fuzzy?: boolean };

function searchablePath(document: SearchDocument, scope: SearchScope, needle: string) {
  if (scope === 'path' || (scope === 'all' && /[\\/]/u.test(needle))) return document.path;
  if (scope === 'all') return document.relativePath ?? document.path;
}

export function searchResults(documents: SearchDocument[], query: string, scope: SearchScope): SearchResult[] {
  const needle = searchNeedle(query);
  if (!needle) return documents.slice(0, 20).map(document => ({ document, match: '', rank: 0 }));
  const results: SearchResult[] = [];
  const unmatched: SearchDocument[] = [];
  for (const document of documents) {
    const title = searchNeedle(document.title);
    if ((scope === 'all' || scope === 'title') && title.includes(needle)) {
      results.push({ document, match: '', rank: title === needle ? 0 : title.startsWith(needle) ? 1 : 2 });
      continue;
    }
    if (scope === 'all' || scope === 'tag') {
      const tag = document.tags.find(tag => includes(tag, needle));
      if (tag) {
        results.push({ document, match: tag, rank: 3 });
        continue;
      }
    }
    if (scope === 'all' || scope === 'body') {
      const body = document.body.find(body => includes(body, needle));
      if (body) {
        results.push({ document, match: searchExcerpt(body, needle), rank: 4 });
        continue;
      }
    }
    const path = searchablePath(document, scope, needle);
    if (path && pathNeedle(path).includes(pathNeedle(needle))) {
      results.push({ document, match: document.path ?? path, rank: 5 });
      continue;
    }
    unmatched.push(document);
  }
  results.sort((first, second) => first.rank - second.rank);
  if (results.length >= resultLimit || [...needle].length < 3 || needle.length > 80) return results.slice(0, resultLimit);
  const fuzzy: SearchResult[] = [];
  let bodyBudget = 14000;
  for (const document of unmatched) {
    const fields: { values: readonly string[]; rank: number; path?: boolean }[] = [];
    if (scope === 'all' || scope === 'title') fields.push({ values: [document.title], rank: 0 });
    if (scope === 'all' || scope === 'tag') fields.push({ values: document.tags, rank: 1 });
    const path = searchablePath(document, scope, needle);
    if (path) fields.push({ values: [path], rank: 2, path: true });
    if (scope === 'all' || scope === 'body') fields.push({ values: document.body, rank: 3 });
    let best: SearchResult | undefined;
    for (const field of fields) {
      for (const value of field.values) {
        if (field.rank === 3) {
          if (bodyBudget <= 0) break;
          bodyBudget -= Math.min(value.length, 640);
        }
        const sample = value.slice(0, field.rank === 3 ? 640 : 1500);
        const normalized = field.path ? pathNeedle(sample) : searchNeedle(sample);
        const terms = searchWords(normalized);
        const candidates = field.path ? [normalized, ...normalized.split('/'), ...terms] : [normalized, ...terms];
        for (const term of candidates) {
          const distance = closeDistance(field.path ? pathNeedle(needle) : needle, term);
          if (!Number.isFinite(distance)) continue;
          const rank = distance * 10 + field.rank;
          if (!best || rank < best.rank) {
            const match = field.rank === 0 ? '' : field.path ? document.path ?? value : searchExcerpt(sample, term);
            best = { document, match, rank, fuzzy: true };
          }
        }
      }
    }
    if (best) fuzzy.push(best);
  }
  return [...results, ...fuzzy.sort((first, second) => first.rank - second.rank)].slice(0, resultLimit);
}

function searchExcerpt(value: string, needle: string) {
  const text = searchText(value);
  const start = text.toLocaleLowerCase().indexOf(needle);
  const left = start < 48 ? 0 : Math.max(text.lastIndexOf(' ', start - 36) + 1, start - 48);
  const limit = start + needle.length + 72;
  const nextSpace = text.indexOf(' ', limit);
  const right = nextSpace < 0 ? Math.min(text.length, limit + 24) : Math.min(nextSpace, limit + 24);
  return (left ? '…' : '') + text.slice(left, right) + (right < text.length ? '…' : '');
}

export function searchCompletions(documents: SearchDocument[], query: string, scope: SearchScope, similar: boolean) {
  const needle = searchNeedle(query);
  if (!needle || needle.length > 80) return [];
  const values = new Map<string, string>();
  const add = (value: string) => {
    const display = searchText(value);
    const key = searchNeedle(display);
    if (key !== needle && key.length >= 2 && key.length <= 80 && !values.has(key)) values.set(key, display);
  };
  for (const document of documents) {
    if (scope === 'all' || scope === 'title') {
      add(document.title);
      for (const term of searchWords(document.title)) add(term);
    }
    if (scope === 'all' || scope === 'tag') {
      for (const tag of document.tags) add(tag);
    }
    const path = searchablePath(document, scope, needle);
    if (path) {
      const parts = path.split(/[\\/]/u);
      for (const part of parts.slice(-4)) add(part);
    }
  }
  if (scope === 'body' || (scope === 'all' && similar)) {
    // Keep autocomplete responsive on long conversations. Exact results still
    // search all accessible messages; suggestions sample available vocabulary.
    let remaining = 6000;
    for (const document of documents) {
      for (const body of document.body) {
        for (const word of body.matchAll(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu)) {
          add(word[0]);
          if (--remaining === 0) break;
        }
        if (!remaining) break;
      }
      if (!remaining) break;
    }
  }
  const candidates: { value: string; score: number }[] = [];
  for (const [key, value] of values) {
    const searchable = key.startsWith('#') && !needle.startsWith('#') ? key.slice(1) : key;
    if (searchable === needle) continue;
    if (searchable.startsWith(needle)) {
      candidates.push({ value, score: (searchable.length - needle.length) / 100 });
    } else if (similar && needle.length >= 3) {
      const score = closeDistance(needle, searchable);
      if (Number.isFinite(score)) candidates.push({ value, score: 1 + score });
    }
  }
  return candidates.sort((first, second) => first.score - second.score).slice(0, 5).map(candidate => candidate.value);
}

function searchWords(value: string) {
  return value.match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? [];
}

function closeDistance(source: string, candidate: string) {
  const from = [...source];
  const right = [...candidate];
  const limit = from.length > 5 ? 2 : 1;
  if (Math.abs(from.length - right.length) > limit || !right.length || !from.some(letter => candidate.includes(letter))) return Infinity;
  let preceding: number[] = [];
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (const [row, letter] of from.entries()) {
    const next = [row + 1];
    for (const [column, character] of right.entries()) {
      const swapped = row > 0 && column > 0 && from[row - 1] === character && right[column - 1] === letter;
      next.push(Math.min(
        next[column] + 1, previous[column + 1] + 1, previous[column] + Number(letter !== character),
        swapped ? preceding[column - 1] + 1 : Infinity,
      ));
    }
    if (Math.min(...next) > limit) return Infinity;
    preceding = previous;
    previous = next;
  }
  return previous[right.length] <= limit ? previous[right.length] : Infinity;
}

export function highlightSearch(value: string, query: string) {
  const parts = [];
  const text = searchText(value);
  const term = searchText(query);
  if (!term) return [{ text, match: false }];
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(literal, 'giu');
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    if (offset < match.index) parts.push({ text: text.slice(offset, match.index), match: false });
    parts.push({ text: match[0], match: true });
    offset = match.index + match[0].length;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset), match: false });
  return parts;
}
