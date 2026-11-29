import { useRef, useState } from 'react';
import { ArrowRight, Download, ExternalLink, FolderSync, LoaderCircle, Search } from 'lucide-react';
import { AnimatedCheckbox } from './ui-motion';
import './claude-import.css';

type SourceSession = { id: string; title: string; updatedAt?: string };
type ImportResult = {
  sessions: { id: string; title: string }[];
  imported: number;
  alreadyImported: number;
};
type Props = {
  projects: { id: string; name: string }[];
  onChanged: () => void | Promise<void>;
  onOpen: (id: string) => void;
};

function localizedError(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : String(error);
  const detail = message.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
  return /[가-힣]/.test(detail) ? detail : fallback;
}

const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short' });

export default function ClaudeImportPanel({ projects, onChanged, onOpen }: Props) {
  const api = window.flowrium;
  const pending = useRef(false);
  const [projectId, setProjectId] = useState('');
  const [preview, setPreview] = useState<{ projectId: string; sessions: SourceSession[] }>();
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<{ projectId: string; data: ImportResult }>();
  const [busy, setBusy] = useState<'list' | 'import'>();
  const [error, setError] = useState('');

  const project = projects.find(({ id }) => id === projectId) ?? projects[0];
  const sessions = project && preview?.projectId === project.id ? preview.sessions : undefined;
  const imported = project && result?.projectId === project.id ? result.data : undefined;

  function reset() {
    setPreview(undefined);
    setSelected([]);
    setResult(undefined);
    setError('');
  }

  async function findSessions() {
    if (!api || !project || pending.current) return;
    pending.current = true;
    setBusy('list');
    reset();
    try {
      const { sessions } = await api.listClaudeCodeSessions(project.id);
      setPreview({ projectId: project.id, sessions });
    } catch (cause) {
      setError(localizedError(cause, 'Claude Code 대화 목록을 읽지 못했습니다. 프로젝트 폴더에 접근할 수 있는지 확인해 주세요.'));
    } finally {
      pending.current = false;
      setBusy(undefined);
    }
  }

  async function importSessions() {
    if (!api || !project || !sessions || !selected.length || pending.current) return;
    pending.current = true;
    setBusy('import');
    setError('');
    try {
      const data = await api.importClaudeCodeSessions(project.id, selected);
      setResult({ projectId: project.id, data });
      setSelected([]);
      try {
        await onChanged();
      } catch {
        setError('대화를 가져왔습니다. 대화 목록에 표시되지 않으면 앱을 다시 열어 주세요.');
      }
    } catch (cause) {
      setError(localizedError(cause, '선택한 Claude Code 대화를 가져오지 못했습니다. 다시 시도해 주세요.'));
    } finally {
      pending.current = false;
      setBusy(undefined);
    }
  }

  return <section className="settings-section settings-compact-panel claude-import-panel" aria-label="Claude Code 대화 가져오기">
    <header>
      <div className="settings-compact-heading claude-import-heading">
        <h3><FolderSync size={17} aria-hidden="true"/>Claude Code 대화 가져오기</h3>
        <button type="button" className="button subtle" aria-label="Claude Code 설치 안내" disabled={!api || !!busy} onClick={() => {
          setError('');
          void api?.openExternal('claude-code-docs').catch(cause => {
            setError(localizedError(cause, 'Claude Code 설치 안내를 열지 못했습니다.'));
          });
        }}>
          <ExternalLink size={14} aria-hidden="true"/>설치 안내
        </button>
      </div>
      <p>이 기기의 대화를 API 키 없이 복사합니다. 원본은 그대로 유지됩니다.</p>
    </header>
    {project ? <div className="settings-compact-fields claude-import-actions">
      <label className="field-label">가져올 프로젝트
        <select className="text-input" aria-label="대화를 가져올 프로젝트" value={project.id} disabled={!!busy} onChange={event => {
          setProjectId(event.target.value);
          reset();
        }}>
          {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <button type="button" className="button secondary" disabled={!api || !!busy} onClick={() => void findSessions()}
        aria-label={busy === 'list' ? 'Claude Code 대화 찾는 중' : 'Claude Code 대화 찾기'}
      >
        {busy === 'list' ? <LoaderCircle size={15} className="spin" aria-hidden="true"/> : <Search size={15} aria-hidden="true"/>}
        {busy === 'list' ? '찾는 중' : '대화 찾기'}
      </button>
    </div> : <p className="field-hint">프로젝트에 작업 폴더를 연결하면 대화를 가져올 수 있습니다.</p>}
    {sessions?.length === 0 && <p role="status" className="field-hint">이 프로젝트의 Claude Code 대화를 찾지 못했습니다.</p>}
    {!!sessions?.length && <div className="claude-import-preview">
      <div className="claude-import-preview-heading">
        <h4>가져올 대화 {sessions.length}개</h4>
        <button type="button" className="button subtle" disabled={!!busy} onClick={() => {
          setSelected(selected.length === sessions.length ? [] : sessions.map(({ id }) => id));
        }}>{selected.length === sessions.length ? '선택 해제' : '전체 선택'}</button>
      </div>
      <ul className="claude-import-list" aria-label="Claude Code 대화 목록">
        {sessions.map(session => {
          const updatedAt = session.updatedAt && Number.isFinite(Date.parse(session.updatedAt)) ? session.updatedAt : undefined;
          return <li key={session.id}>
            <label className="claude-import-entry">
              <AnimatedCheckbox aria-label={`대화 ${session.title}`} checked={selected.includes(session.id)} disabled={!!busy}
                onChange={event => setSelected(previous => event.target.checked
                  ? [...previous, session.id] : previous.filter(id => id !== session.id))}/>
              <span><strong>{session.title}</strong>
                {updatedAt && <time dateTime={updatedAt}>{dateFormat.format(new Date(updatedAt))}</time>}
              </span>
            </label>
          </li>;
        })}
      </ul>
      <div className="settings-buttons settings-compact-actions">
        <button type="button" className="button primary" disabled={!selected.length || !!busy} onClick={() => void importSessions()}>
          {busy === 'import' ? <LoaderCircle size={15} className="spin" aria-hidden="true"/> : <Download size={15} aria-hidden="true"/>}
          {busy === 'import' ? '대화 가져오는 중' : '선택한 대화 가져오기'}
        </button>
      </div>
    </div>}
    {imported && <div className="claude-import-preview">
      <p role="status">새로 가져온 대화 {imported.imported}개 / 이미 가져온 대화 {imported.alreadyImported}개</p>
      {!!imported.sessions.length && <ul className="claude-import-list" aria-label="가져온 대화">
        {imported.sessions.map(session => <li key={session.id}>
          <button type="button" className="button subtle claude-import-open" disabled={!!busy} onClick={() => onOpen(session.id)}>
            <span>{session.title}</span><ArrowRight size={15} aria-hidden="true"/>
          </button>
        </li>)}
      </ul>}
    </div>}
    {error && <p className="claude-import-error" role="alert">{error}</p>}
  </section>;
}
