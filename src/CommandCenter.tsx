import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { History, Search } from 'lucide-react';
import { CloseButton, MotionOverlay } from './ui-motion';
import { isImeKey } from './ime';
import { projectCategory } from '../shared/project-details';
import type { Project, Session } from '../shared/types';
import type { PortfolioCard, PortfolioPreferences } from '../shared/portfolio';
import { filterSearchDocuments, highlightSearch, searchCompletions, searchNeedle, searchResults, searchTags, searchText,
  type SearchDocument, type SearchKind, type SearchScope } from './command-search';
import './command-center.css';

const eventName = 'flowrium:open-command-center';
export const openCommandCenter = () => window.dispatchEvent(new Event(eventName));

const pages = [
  ['dashboard', '대시보드'], ['timeline', '일정'], ['archive', '완료한 업무'],
  ['outputs', '산출물'], ['music', '뮤직'], ['settings', '설정'],
  ['kickoff', '프로젝트 추가'], ['workflow', '업무 센터'], ['dictionary', '사전'],
];
const kindLabels = { all: '전체', project: '프로젝트', conversation: '대화', screen: '화면' };
const scopeLabels = { all: '전체 범위', title: '제목', body: '본문', tag: '태그' };
const shortcutLabels = { search: '전체 검색', dashboard: '대시보드', newChat: '새 대화', history: '작업 기록', settings: '설정' };
const recentLimit = 8;
const queryLimit = 160;

type Props = {
  projects: Project[];
  sessions: Session[];
  accountRevision?: number;
  categoryRevision?: number;
  onOpenChange?(open: boolean): void;
  onProject(project: Project): void;
  onSession(session: Session): void;
  onView(view: string): void;
  onNew(): void;
};

function readRecent(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(saved)) return saved.filter(item => typeof item === 'string' && item.length <= queryLimit).slice(0, recentLimit);
  } catch { /* Search works in profiles with local storage disabled. */ }
  return [];
}

function Highlight({ value, query }: { value: string; query: string }) {
  return highlightSearch(value, query).map(({ text, match }, index) => match ? <mark key={index}>{text}</mark> : text);
}

function SearchChips<T extends string>({ label, labels, value, onChange }: {
  label: string;
  labels: Record<T, string>;
  value: T;
  onChange(value: T): void;
}) {
  return <div role="group" aria-label={label} className="command-chips">
    {(Object.keys(labels) as T[]).map(key => <button type="button" key={key} aria-pressed={key === value} onClick={() => onChange(key)}>
      {labels[key]}
    </button>)}
  </div>;
}

export default function CommandCenter({ projects, sessions, accountRevision = 0, categoryRevision = 0,
  onOpenChange, onProject, onSession, onView, onNew }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [kind, setKind] = useState<SearchKind>('all');
  const [scope, setScope] = useState<SearchScope>('all');
  const [cards, setCards] = useState<PortfolioCard[]>([]);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [prefs, setPrefs] = useState<PortfolioPreferences>();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const historyKey = 'flowrium.command.recent.v1:' + accountRevision;
  const [recent, setRecent] = useState(() => readRecent(historyKey));
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const latest = useRef({ onProject, onSession, onView, onNew });
  latest.current = { onProject, onSession, onView, onNew };
  const keyboardOpen = useRef(open);
  keyboardOpen.current = open;
  const listId = useId();

  useEffect(() => { setRecent(readRecent(historyKey)); }, [historyKey]);
  useEffect(() => { onOpenChange?.(open); }, [onOpenChange, open]);
  useEffect(() => { window.flowrium?.portfolioAction({ action: 'read' }).then(setPrefs).catch(() => {}); }, []);
  useEffect(() => {
    const show = () => {
      setQuery('');
      setActive(0);
      setKind('all');
      setScope('all');
      setEditing(false);
      setError('');
      setOpen(true);
    };
    window.addEventListener(eventName, show);
    const unsubscribe = window.flowrium?.onOpenCommandCenter?.(() => {
      if (keyboardOpen.current) setOpen(false);
      else show();
    });
    return () => {
      window.removeEventListener(eventName, show);
      unsubscribe?.();
    };
  }, []);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (isImeKey(event) || event.repeat) return;
      if (event.key === 'Escape' && keyboardOpen.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setOpen(false);
        return;
      }
      if (event.altKey || (!event.metaKey && !event.ctrlKey)) return;
      const key = /^(?:Digit[0-9]|Key[A-Z])$/.test(event.code) ? event.code.slice(-1).toLowerCase() : event.key.toLowerCase();
      const combo = 'mod+' + (event.shiftKey ? 'shift+' : '') + key;
      const action = combo === 'mod+k' ? 'search' : Object.entries(prefs?.shortcuts ?? {}).find(([, shortcut]) => shortcut === combo)?.[0];
      if (!action) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (action === 'search') {
        if (keyboardOpen.current) setOpen(false);
        else openCommandCenter();
      } else if (action === 'newChat') {
        latest.current.onNew();
      } else {
        latest.current.onView(action);
      }
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [prefs]);

  const projectIds = projects.map(project => project.id).join(',');
  useEffect(() => {
    const api = window.flowrium;
    if (!open || !api?.readPortfolio || !projectIds) return;
    let live = true;
    setLoadingDetails(true);
    void api.readPortfolio().then(next => { if (live) setCards(next); }).catch(() => {})
      .finally(() => { if (live) setLoadingDetails(false); });
    return () => { live = false; };
  }, [open, projectIds, categoryRevision, accountRevision]);

  const documents = useMemo(() => {
    if (!open) return [];
    const byProject = new Map(cards.map(card => [card.project.id, card.details]));
    const projectsForSearch = projects.map((project): SearchDocument => {
      const details = byProject.get(project.id);
      const body = [details?.goal, details?.kickoff?.goal, details?.kickoff?.notes, details?.owner,
        details?.kickoff?.owner, ...(details?.checklist.map(item => item.text) ?? [])]
        .filter((field): field is string => Boolean(field));
      return {
        id: 'p-' + project.id, title: project.name, kind: 'project', body,
        tags: [projectCategory(details), ...body.flatMap(searchTags)].filter(Boolean),
        open: () => latest.current.onProject(project),
      };
    });
    const sessionsForSearch = sessions.map((session): SearchDocument => {
      const body = session.messages.filter(message => message.role !== 'system' && !message.sourceOnly && !message.progressCommentary)
        .map(message => message.text);
      return {
        id: 's-' + session.id, title: session.title, kind: 'conversation', body,
        tags: [projectCategory(byProject.get(session.projectId)), ...new Set(body.flatMap(searchTags))].filter(Boolean),
        open: () => latest.current.onSession(session),
      };
    });
    const screensForSearch = pages.map(([id, title]): SearchDocument => ({
      id, title, kind: 'screen', body: [], tags: [], open: () => latest.current.onView(id),
    }));
    return [...projectsForSearch, ...sessionsForSearch, ...screensForSearch];
  }, [open, projects, sessions, cards]);

  const trimmed = searchText(query);
  const hasMinimum = [...trimmed].length >= 2;
  const searchable = useMemo(() => filterSearchDocuments(documents, kind), [documents, kind]);
  const results = useMemo(() => trimmed && !hasMinimum ? [] : searchResults(searchable, trimmed, scope),
    [searchable, trimmed, scope, hasMinimum]);
  const suggestions = useMemo(() => hasMinimum ? searchCompletions(searchable, trimmed, scope, results.length === 0) : [],
    [searchable, trimmed, scope, hasMinimum, results.length]);

  const selected = results[Math.min(active, results.length - 1)];
  const optionId = (documentId: string) => listId + '-' + documentId;
  const remember = () => {
    if (!hasMinimum) return;
    const next = [trimmed, ...recent.filter(prior => searchNeedle(prior) !== searchNeedle(trimmed))].slice(0, recentLimit);
    setRecent(next);
    try { localStorage.setItem(historyKey, JSON.stringify(next)); } catch { /* Keep recent searches in this window. */ }
  };
  const pick = (document: SearchDocument) => {
    remember();
    setOpen(false);
    document.open();
  };
  const chooseQuery = (value: string) => {
    setQuery(value);
    setActive(0);
    input.current?.focus();
  };
  const onInputKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeKey(event.nativeEvent)) return;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && results.length) {
      event.preventDefault();
      const current = Math.min(active, results.length - 1);
      const next = (current + (event.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length;
      setActive(next);
      list.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (selected) pick(selected.document);
      else remember();
    }
  };
  const saveShortcuts = () => {
    if (!prefs) return;
    if (Object.entries(prefs.shortcuts).some(([name, key]) => name !== 'search' && key === 'mod+k')) {
      setError('Ctrl + K와 Command + K는 전체 검색에 사용합니다.');
      return;
    }
    void window.flowrium?.portfolioAction({ action: 'save', revision: prefs.revision, shortcuts: prefs.shortcuts })
      .then(value => { setPrefs(value); setError('저장했습니다.'); })
      .catch((cause: Error) => setError(cause.message));
  };

  return <MotionOverlay open={open} onClose={() => setOpen(false)} label="프로젝트와 화면 찾기"
    className="command-scrim" initialFocus="input[aria-label='전체 검색어']">
    <header className="command-dialog-heading"><h2>프로젝트와 대화 찾기</h2><CloseButton onClick={() => setOpen(false)}/></header>
    <div className="command-fields">
      <div className="command-input">
        <Search size={16} aria-hidden="true"/>
        <input ref={input} type="text" role="textbox" aria-label="전체 검색어" aria-controls={listId}
          aria-autocomplete="list" aria-activedescendant={selected ? optionId(selected.document.id) : undefined}
          value={query} maxLength={queryLimit} placeholder="프로젝트, 대화, 화면 찾기"
          onChange={event => { setQuery(event.target.value); setActive(0); }} onKeyDown={onInputKey}/>
      </div>
      <SearchChips label="결과 유형" labels={kindLabels} value={kind} onChange={value => { setKind(value); setActive(0); }}/>
      <SearchChips label="검색 범위" labels={scopeLabels} value={scope} onChange={value => { setScope(value); setActive(0); }}/>
    </div>
    {!trimmed && recent.length > 0 && <section aria-label="최근 검색어" className="command-suggestions">
      <h3><History size={14} aria-hidden="true"/>최근 검색어</h3>
      <div className="command-chips">{recent.map(value => <button type="button" key={value} onClick={() => chooseQuery(value)}>{value}</button>)}</div>
    </section>}
    {suggestions.length > 0 && <section aria-label={results.length ? '자동완성' : '비슷한 검색어'} className="command-suggestions">
      <h3>{results.length ? '자동완성' : '비슷한 검색어'}</h3>
      <div className="command-chips">{suggestions.map(value => <button type="button" key={value} onClick={() => chooseQuery(value)}>{value}</button>)}</div>
    </section>}
    {!!trimmed && !hasMinimum && <p className="command-empty" role="status">두 글자부터 검색할 수 있습니다.</p>}
    {hasMinimum && !results.length && <p className="command-empty" role="status">{loadingDetails && scope !== 'title'
      ? '프로젝트 정보를 불러오는 중입니다.'
      : '검색 결과가 없습니다. 다른 검색어를 입력하거나 범위를 넓혀 보세요.'}</p>}
    <div ref={list} id={listId} role="listbox" aria-label="검색 결과" className="command-results" hidden={!results.length}>
      {results.map(({ document, match }) => <button type="button" role="option" id={optionId(document.id)}
        aria-selected={selected?.document.id === document.id} key={document.id} onClick={() => pick(document)}>
        <span className="command-result-copy">
          <strong><Highlight value={document.title} query={scope === 'all' || scope === 'title' ? trimmed : ''}/></strong>
          {match && <small><Highlight value={match} query={trimmed}/></small>}
        </span>
        <small className="command-result-kind">{kindLabels[document.kind]}</small>
      </button>)}
    </div>
    <footer className="command-footer">
      <button type="button" aria-expanded={editing} onClick={() => setEditing(value => !value)}>단축키 설정</button>
      {editing && prefs && <section className="command-shortcuts">
        <p>단축키 형식은 mod+k입니다. Mac에서는 Command, Windows에서는 Ctrl을 사용합니다.</p>
        {Object.entries(prefs.shortcuts).map(([name, key]) => <label key={name}>
          {shortcutLabels[name as keyof typeof shortcutLabels] ?? name}
          <input aria-label={name + ' 단축키'} value={key}
            onChange={event => setPrefs(value => value && ({ ...value, shortcuts: { ...value.shortcuts, [name]: event.target.value.toLowerCase() } }))}/>
        </label>)}
        <button type="button" onClick={saveShortcuts}>단축키 저장</button>
        {error && <p role="status">{error}</p>}
      </section>}
    </footer>
  </MotionOverlay>;
}
