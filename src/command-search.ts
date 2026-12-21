export type SearchKind = 'all' | 'project' | 'conversation' | 'screen';
export type SearchScope = 'all' | 'title' | 'body' | 'tag';
export type SearchDocument = {
  id: string;
  kind: Exclude<SearchKind, 'all'>;
  title: string;
  body: readonly string[];
  tags: readonly string[];
  open(): void;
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

export function filterSearchDocuments(documents: SearchDocument[], kind: SearchKind) {
  return kind === 'all' ? documents : documents.filter(document => document.kind === kind);
}

export function searchResults(documents: SearchDocument[], query: string, scope: SearchScope) {
  const needle = searchNeedle(query);
  if (!needle) return documents.slice(0, 20).map(document => ({ document, match: '', rank: 0 }));
  const results: { document: SearchDocument; match: string; rank: number }[] = [];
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
      if (body) results.push({ document, match: searchExcerpt(body, needle), rank: 4 });
    }
  }
  return results.sort((first, second) => first.rank - second.rank).slice(0, 60);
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
  if ([...needle].length < 2) return [];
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
    } else if (similar) {
      const score = editDistance(needle, searchable);
      if (score <= (needle.length > 4 ? 2 : 1)) candidates.push({ value, score: 1 + score });
    }
  }
  return candidates.sort((first, second) => first.score - second.score).slice(0, 5).map(candidate => candidate.value);
}

function searchWords(value: string) {
  return value.match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? [];
}

function editDistance(source: string, candidate: string) {
  if (Math.abs(source.length - candidate.length) > 2) return Infinity;
  const right = [...candidate];
  let previous = right.map((_, index) => index + 1);
  previous.unshift(0);
  let row = 0;
  for (const left of source) {
    const next = [++row];
    for (const [column, character] of right.entries()) {
      next.push(Math.min(next[column] + 1, previous[column + 1] + 1, previous[column] + Number(left !== character)));
    }
    previous = next;
  }
  return previous[right.length];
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
