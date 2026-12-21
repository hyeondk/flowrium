import { highlightSearch } from './command-search';

export default function SearchHighlight({ value, query }: { value: string; query: string }) {
  if (!query) return value;
  return highlightSearch(value, query).map(({ text, match }, index) =>
    match ? <mark className="search-highlight" key={index}>{text}</mark> : text);
}
