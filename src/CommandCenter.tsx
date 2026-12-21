import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { History, Search } from 'lucide-react';
import { CloseButton, MotionOverlay } from './ui-motion';
import { isImeKey } from './ime';
import { projectCategory } from '../shared/project-details';
import type { Project, Session } from '../shared/types';
import type { PortfolioCard, PortfolioPreferences } from '../shared/portfolio';
import type { CommandLocation } from '../shared/workbench';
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
const kindLabels = { all: '전체', project: '프로젝트', conversation: '대화', screen: '화면', artifact: '산출물', file: '파일', folder: '폴더' };
const scopeLabels = { all: '전체 범위', title: '제목', body: '본문', tag: '태그', path: '경로' };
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
  const [locations, setLocations] = useState<CommandLocation[]>([]);
  const [loadLocations, setLoadLocations] = useState(false);
  const [loadingLocations, setLoadingLocations] = useState(false);
  const [limitedLocations, setLimitedLocations] = useState(false);
  const [locationFailure, setLocationFailure] = useState('');
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [prefs, setPrefs] = useState<PortfolioPreferences>();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const historyKey = 'flowrium.command.recent.v1:' + accountRevision;
  const [recent, setRecent] = useState(() => readRecent(historyKey));
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scrolling = useRef<HTMLDivElement>(null);
  const opening = useRef(false);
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
      setLocationFailure('');
      setLoadLocations(false);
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
  useEffect(() => {
    const api = window.flowrium;
    if (!open || !loadLocations || !api?.listCommandLocations || !projectIds) return;
    let live = true;
    setLoadingLocations(true);
    setLimitedLocations(false);
    setLocationFailure('');
    void api.listCommandLocations().then(result => {
      if (live) {
        setLocations(result.entries);
        setLimitedLocations(result.limited);
      }
    }).catch(() => {
      if (live) setLocationFailure('파일 목록을 읽지 못했습니다. 검색을 다시 열어 주세요.');
    }).finally(() => {
      if (live) setLoadingLocations(false);
    });
    return () => { live = false; };
  }, [open, loadLocations, projectIds, accountRevision]);
  useEffect(() => {
    if (!open) {
      setLocations([]);
      setLoadingLocations(false);
      setLimitedLocations(false);
    }
  }, [open]);
  useEffect(() => {
    if (scrolling.current) scrolling.current.scrollTop = 0;
  }, [query, kind, scope]);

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
        path: project.path,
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
    const projectIndex = new Map(projects.map(project => [project.id, project]));
    const locationsForSearch = locations.flatMap((location, index): SearchDocument[] => {
      const project = projectIndex.get(location.projectId);
      if (!project) return [];
      const separator = project.path.includes('\\') ? '\\' : '/';
      const fullPath = project.path.replace(/[\\/]$/u, '') + separator + location.path.replaceAll('/', separator);
      return [{
        id: 'location-' + index, title: location.path.split('/').at(-1) || location.path,
        kind: location.kind, body: [], path: fullPath, relativePath: location.path,
        tags: [projectCategory(byProject.get(project.id))].filter(Boolean),
        open: async () => {
          if (location.kind === 'artifact') await window.flowrium?.revealWorkArtifact(project.id, location.path);
          else await window.flowrium?.revealCommandLocation(project.id, location.path);
        },
      }];
    });
    return [...projectsForSearch, ...sessionsForSearch, ...screensForSearch, ...locationsForSearch];
  }, [open, projects, sessions, cards, locations]);

  const trimmed = searchText(query);
  const searchable = useMemo(() => filterSearchDocuments(documents, kind), [documents, kind]);
  const results = useMemo(() => searchResults(searchable, trimmed, scope), [searchable, trimmed, scope]);
  const onlyFuzzy = !results.some(result => !result.fuzzy);
  const suggestions = useMemo(() => searchCompletions(searchable, trimmed, scope, onlyFuzzy),
    [searchable, trimmed, scope, onlyFuzzy]);

  const selected = results[Math.min(active, results.length - 1)];
  const optionId = (documentId: string) => listId + '-' + documentId;
  const remember = () => {
    if (!trimmed) return;
    const next = [trimmed, ...recent.filter(prior => searchNeedle(prior) !== searchNeedle(trimmed))].slice(0, recentLimit);
    setRecent(next);
    try { localStorage.setItem(historyKey, JSON.stringify(next)); } catch { /* Keep recent searches in this window. */ }
  };
  const pick = async (document: SearchDocument) => {
    if (opening.current) return;
    opening.current = true;
    setLocationFailure('');
    try {
      await document.open();
      remember();
      setOpen(false);
    } catch {
      setLocationFailure('파일이나 폴더를 표시하지 못했습니다. 검색을 다시 열어 위치를 확인해 주세요.');
    } finally {
      opening.current = false;
    }
  };
  const chooseQuery = (value: string) => {
    setQuery(value);
    setActive(0);
    if (searchText(value)) setLoadLocations(true);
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
      if (selected) void pick(selected.document);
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
    <div className="command-controls">
      <header className="command-dialog-heading"><h2>프로젝트와 대화 찾기</h2><CloseButton onClick={() => setOpen(false)}/></header>
      <div className="command-fields">
      <div className="command-input">
        <Search size={16} aria-hidden="true"/>
        <input ref={input} type="text" role="textbox" aria-label="전체 검색어" aria-controls={listId}
          aria-autocomplete="list" aria-activedescendant={selected ? optionId(selected.document.id) : undefined}
          value={query} maxLength={queryLimit} placeholder="프로젝트, 대화, 파일, 경로 찾기"
          onChange={event => chooseQuery(event.target.value)} onKeyDown={onInputKey}/>
      </div>
      <SearchChips label="결과 유형" labels={kindLabels} value={kind} onChange={value => {
        setKind(value);
        setActive(0);
        if (value === 'artifact' || value === 'file' || value === 'folder') setLoadLocations(true);
      }}/>
      <SearchChips label="검색 범위" labels={scopeLabels} value={scope} onChange={value => { setScope(value); setActive(0); }}/>
      </div>
    </div>
    <div className="command-scroll" ref={scrolling}>
    {!trimmed && recent.length > 0 && <section aria-label="최근 검색어" className="command-suggestions">
      <h3><History size={14} aria-hidden="true"/>최근 검색어</h3>
      <div className="command-chips">{recent.map(value => <button type="button" key={value} onClick={() => chooseQuery(value)}>{value}</button>)}</div>
    </section>}
    {suggestions.length > 0 && <section aria-label={onlyFuzzy ? '비슷한 검색어' : '자동완성'} className="command-suggestions">
      <h3>{onlyFuzzy ? '비슷한 검색어' : '자동완성'}</h3>
      <div className="command-chips">{suggestions.map(value => <button type="button" key={value} onClick={() => chooseQuery(value)}>{value}</button>)}</div>
    </section>}
    {locationFailure && <p className="command-empty" role="status">{locationFailure}</p>}
    {loadingLocations && <p className="command-empty" role="status">프로젝트 파일과 폴더를 확인하는 중입니다.</p>}
    {!!trimmed && !results.length && !loadingLocations && <p className="command-empty" role="status">{loadingDetails && scope !== 'title'
      ? '프로젝트 정보를 불러오는 중입니다.'
      : '검색 결과가 없습니다. 다른 검색어를 입력하거나 범위를 넓혀 보세요.'}</p>}
    <div ref={list} id={listId} role="listbox" aria-label="검색 결과" className="command-results" hidden={!results.length}>
      {results.map(({ document, match, fuzzy }) => <button type="button" role="option" id={optionId(document.id)}
        aria-selected={selected?.document.id === document.id} key={document.id} onClick={() => void pick(document)}>
        <span className="command-result-copy">
          <strong><Highlight value={document.title} query={scope === 'all' || scope === 'title' ? trimmed : ''}/></strong>
          {(match || document.path && document.kind !== 'project') && <small><Highlight value={match || document.path || ''} query={scope === 'path' ? trimmed.replace(/[\\/]/gu, document.path?.includes('\\') ? '\\' : '/') : trimmed}/></small>}
        </span>
        <small className="command-result-kind">{kindLabels[document.kind]}{fuzzy ? ' / 비슷한 결과' : ''}</small>
      </button>)}
    </div>
    {limitedLocations && <p className="command-empty" role="status">일부 프로젝트나 큰 폴더의 파일 목록이 검색 범위에서 제외됐습니다.</p>}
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
    </div>
  </MotionOverlay>;
}
