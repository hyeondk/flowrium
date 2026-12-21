import {projectCategory} from "../shared/project-details";
import {categoryAppearance,useCategoryColors} from './ProjectCategoryColors';
import LoadingProgress from './LoadingProgress';
import { AnimatedCheckbox, AnimatedCount, followPointer, resetPointer } from './ui-motion';
import { useEffect, useId, useMemo, useState } from "react";
import {useProjectGrip, type MoveProject} from './ProjectOrder';
import {
  Archive,
  ArrowRight,
  BookOpen,
  CalendarDays,
  Check,
  FileText,
  FolderOpen,
  FolderPlus,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Settings,
} from "lucide-react";
import type { Project, Session } from "../shared/types";
import type {
  Kickoff,
  KickoffInput,
  KickoffLocation,
  PortfolioCard,
  PortfolioView,
  ProjectTab,
} from "../shared/portfolio";
import type { Artifact } from "../shared/workbench";
import { workKinds } from "../shared/workbench";
import "./portfolio.css";
import PortfolioBoard from "./PortfolioBoard";
import ArtifactViewer from "./ArtifactViewer";
import DashboardInsights from "./DashboardInsights";
import DashboardWorkbench,{type DashboardWorkContext} from "./DashboardWorkbench";
import ChoicePicker from "./ChoicePicker";
import { RichTextNoteField } from './RichTextNote';
import SearchHighlight from './SearchHighlight';
import { searchCompletions, searchNeedle, searchResults, searchText, type SearchDocument } from './command-search';

const api = window.flowrium;
export const errorText = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "프로젝트 정보를 처리하지 못했습니다.";
export function localDay(date: string) {
  const value = new Date(date);
  if (!Number.isFinite(value.getTime())) return "";
  return [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, "0"),
    String(value.getDate()).padStart(2, "0"),
  ].join("-");
}
export const emptyKickoff: Kickoff = {
  name: "",
  category: "",
  phase: "킥오프",
  privacy: "일반",
  client: "",
  owner: "",
  members: "",
  goal: "",
  startedAt: "",
  dueDate: "",
  repository: "",
  notes: "",
};
const cardName = (card: PortfolioCard) =>
  card.details?.kickoff?.name || card.project.name;
const matches = (query: string, ...values: (string | null | undefined)[]) =>
  values.some((value) =>
    value?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
const titleOf = (session: Session) =>
  workKinds[session.workflow?.kind || "task"].label;

export function KickoffForm({
  initial,
  editing = false,
  nameLink,
  onSave,
  onCancel,
}: {
  initial: Kickoff;
  editing?: boolean;
  nameLink?: import("../shared/portfolio").ProjectNameLink;
  onSave(input: KickoffInput): Promise<void>;
  onCancel(): void;
}) {
  const [values, setValues] = useState<KickoffInput>({
    ...initial,
    createFolder: true,
    scaffold: false,
    clone: false,
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [choosingFolder, setChoosingFolder] = useState(false);
  const [location, setLocation] = useState<KickoffLocation | null>(null);
  const helpId = useId();
  const field = (key: keyof Kickoff, value: string) =>
    setValues((v) => ({ ...v, [key]: value }));
  function folderMode(createFolder: boolean) {
    setValues((v) => ({ ...v, createFolder }));
    setLocation(null);
    setError("");
  }
  async function chooseLocation() {
    if (!api) return setError("데스크톱 앱에서 작업 폴더를 선택해 주세요.");
    setChoosingFolder(true);
    setError("");
    try {
      const picked = await api.selectKickoffLocation(!!values.createFolder);
      if (!picked) return;
      setLocation(picked);
      if (!values.createFolder)
        setValues((v) => v.name.trim() && v.name !== location?.name.slice(0, 140)
          ? v : { ...v, name: picked.name.slice(0, 140) });
    } catch (error) {
      setError(errorText(error));
    } finally {
      setChoosingFolder(false);
    }
  }
  function input(
    label: string,
    key: keyof Kickoff,
    max: number,
    extra: React.InputHTMLAttributes<HTMLInputElement> = {},
    help?: string,
  ) {
    return (
      <label>
        {label}
        <input
          value={values[key]}
          maxLength={max}
          onChange={(e) => field(key, e.target.value)}
          aria-describedby={help ? helpId + key : undefined}
          {...extra}
        />
        {help && <small className="pf-field-help" id={helpId + key}>{help}</small>}
      </label>
    );
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy || choosingFolder || (!editing && !location)) return;
    setBusy(true);
    setError("");
    try {
      await onSave(location ? { ...values, locationToken: location.token } : values);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="pf-form" onSubmit={save}>
      {!editing && (
        <fieldset className="pf-kickoff-location" disabled={busy || choosingFolder}>
          <legend>작업 폴더</legend>
          <div className="pf-folder-options">
            <label>
              <input type="radio" name="folder-mode" checked={!!values.createFolder} onChange={() => folderMode(true)} />
              상위 폴더에 새 폴더 만들기
            </label>
            <label>
              <input type="radio" name="folder-mode" checked={!values.createFolder} onChange={() => folderMode(false)} />
              기존 프로젝트 폴더 사용
            </label>
          </div>
          <div className="pf-kickoff-path">
            <div aria-live="polite">
              <strong>{values.createFolder ? "상위 폴더" : "프로젝트 폴더"}</strong>
              <small className="pf-path">{location?.path || "폴더를 선택해 주세요."}</small>
            </div>
            <button type="button" autoFocus onClick={() => void chooseLocation()}>
              <FolderOpen size={15} aria-hidden="true" />{choosingFolder ? "선택하는 중…" : "폴더 선택"}
            </button>
          </div>
          <small className="pf-field-help">{values.createFolder
            ? "선택한 폴더 아래에 프로젝트 이름으로 폴더를 만듭니다."
            : "선택한 폴더를 프로젝트에 연결하고 그 안의 작업 파일을 사용합니다."}</small>
        </fieldset>
      )}
      <fieldset disabled={busy || choosingFolder}>
        <legend>프로젝트 개요</legend>
        <div className="pf-grid2">
          {input("프로젝트 이름", "name", 140, {
            required: true,
            autoFocus: editing,
          })}
          <label>
            진행 단계
            <select
              value={values.phase}
              onChange={(e) => field("phase", e.target.value)}
            >
              {["킥오프", "진행", "유지보수", "중단"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        </div>
        {editing && nameLink && <small className="pf-muted">{{
          longName:'Codex 프로젝트 이름이 140자를 넘습니다. 140자 안으로 줄여 저장하면 양쪽에 반영됩니다.',
          queued:'이름 변경을 이 기기에 보관했습니다. 원래 Codex 계정에 연결하면 반영됩니다.',
          linked:'같은 폴더에 연결된 Codex 프로젝트와 표시 이름을 공유합니다.',
          local:'이름을 바꾸면 이 폴더를 Codex 프로젝트로 등록하고 표시 이름을 공유합니다.',
          ambiguous:'이 폴더가 여러 프로젝트 또는 여러 폴더를 묶은 프로젝트에 포함돼 있어 표시 이름을 Flowrium에 저장합니다.',
          offline:'Codex 연결을 확인하면 프로젝트 이름의 동기화 상태를 볼 수 있습니다.',
          unsupported:'현재 연결한 Codex는 프로젝트 이름 연동을 지원하지 않아 표시 이름을 Flowrium에 저장합니다.',
          unavailable:'Codex 프로젝트 목록을 불러오지 못했습니다. 연결을 확인해 주세요.',
          conflict:'연결이 끊긴 동안 양쪽 이름이 변경됐습니다. 두 앱에 사용할 이름을 입력하고 저장해 주세요.',
          differentAccount:'보관한 이름 변경은 원래 Codex 계정에 다시 연결하면 반영됩니다.'
        }[nameLink]}</small>}
        <label>
          프로젝트 목표
          <textarea
            rows={2}
            maxLength={4000}
            value={values.goal}
            onChange={(e) => field("goal", e.target.value)}
            placeholder="완료했을 때 어떤 결과가 있어야 하나요?"
          />
        </label>
        <div className="pf-grid2">
            <div className="category-choice-field"><span>프로젝트 구분</span>
            <ChoicePicker label="프로젝트 구분" editable maxLength={80} value={values.category}
              options={[{value:"개인",label:"개인"},{value:"업무",label:"업무"}]}
              onChange={value=>field("category",value)} placeholder="구분을 선택하거나 직접 입력"/>
              <small className="pf-field-help">개인과 업무는 홈 카드와 좌측 패널에서 서로 다른 색으로 표시됩니다.</small>
          </div>
          {input("발주처 또는 대상", "client", 200)}
          {input("담당자 또는 내 역할", "owner", 150)}
          {input("참여자", "members", 1500)}
          {input("시작일", "startedAt", 10, {
            type: "date",
            max: values.dueDate || undefined,
          })}
          {input("목표일", "dueDate", 10, {
            type: "date",
            min: values.startedAt || undefined,
          })}
        </div>
        <RichTextNoteField label="킥오프 메모" rows={3} maxLength={8000} value={values.notes}
          disabled={busy || choosingFolder} onChange={value => field("notes", value)} placeholder="범위, 합의한 내용, 첫 작업에 참고할 내용을 적으세요."/>
        <div className="pf-grid2">
          <label>
            자료 분류
            <select
              value={values.privacy} aria-describedby={helpId + 'privacy'}
              onChange={(e) => field("privacy", e.target.value)}
            >
              {["일반", "외부 공유 전 확인", "내부 자료"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <small className="pf-field-help" id={helpId+'privacy'}>자료의 공유 기준을 기록해 프로젝트 개요에서 확인합니다.</small>
          </label>
          {input("GitHub 저장소", "repository", 300, {
            type: "url",
            placeholder: "https://github.com/owner/project",
          }, "주소를 등록하면 프로젝트에서 해당 저장소로 바로 이동할 수 있습니다.")}
        </div>
        {!editing && (
          <div className="pf-folder-options">
            <div className="pf-option"><label>
              <AnimatedCheckbox
                checked={!!values.scaffold}
                aria-describedby={helpId + 'scaffold'}
                onChange={(e) =>
                  setValues((v) => ({ ...v, scaffold: e.target.checked }))
                }
              />
              규칙과 디자인, 회의록 폴더 만들기
            </label><small className="pf-field-help" id={helpId+'scaffold'}>작업 폴더의 docs 아래에 규칙 / 디자인 / 회의록 폴더를 만듭니다. 그곳에 넣은 파일은 프로젝트의 해당 자료 탭에서 확인할 수 있습니다.</small></div>
            {values.repository && (
              <div className="pf-option"><label>
                <AnimatedCheckbox
                  checked={!!values.clone}
                  aria-describedby={helpId + 'clone'}
                  onChange={(e) =>
                    setValues((v) => ({ ...v, clone: e.target.checked }))
                  }
                />
                이 저장소를 빈 프로젝트 폴더로 복제
              </label><small className="pf-field-help" id={helpId+'clone'}>저장소의 작업 파일을 새 폴더나 선택한 빈 폴더로 내려받습니다. Git 설치와 저장소 접근 권한이 필요합니다.</small></div>
            )}
          </div>
        )}
        {error && (
          <p className="pf-error" role="alert">
            {error}
          </p>
        )}
        <div className="pf-actions">
          <button type="button" onClick={onCancel}>
            취소
          </button>
          <button className="pf-primary" type="submit" disabled={!editing && !location}>
            {busy
              ? "저장하는 중…"
              : editing
                ? "킥오프 저장"
                : "프로젝트 만들기"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

interface Props {
  view: PortfolioView;
  projects: Project[];
  sessions: Session[];
  onNavigate(view: PortfolioView): void;
  onProject(project: Project, tab: ProjectTab): void;
  onProjectMove: MoveProject;
  onOpenSession(session: Session): void;
  onCreated(project: Project): void;
  onRefresh(): Promise<void>;
  onSessionChange?(session: Session): void;
  onArchived?(id: string, value: boolean): void;
  openProjectMenuId?: string;
  onProjectMenu(trigger: HTMLButtonElement, project: Project): void;
  categoryRevision: number;
  dashboard: DashboardWorkContext;
  tools?: React.ReactNode;
}
type FileRow = Artifact & { project: Project };
function OutputIndex({
  projects,
  sessions,
  onOpenSession,
}: {
  projects: Project[];
  sessions: Session[];
  onOpenSession(s: Session): void;
}) {
  const [files, setFiles] = useState<FileRow[]>([]),
    [unread, setUnread] = useState<string[]>([]);
  const [filter, setFilter] = useState(""),
    [scope, setScope] = useState(""),
    [selected, setSelected] = useState<FileRow>();
  const [body, setBody] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [revision, reload] = useState(0);
  const keys = projects.map((p) => p.id + "@" + p.path + "@" + p.name).join("|");
  useEffect(() => {
    let live = true;
    setLoading(true);
    void (async () => {
      const rows: FileRow[] = [],
        failed: string[] = [];
      for (const project of projects) {
        if (!live) break;
        try {
          const result = await api!.readWorkbench(project.id);
          rows.push(...result.artifacts.map((file) => ({ ...file, project })));
          if (result.truncated) failed.push(project.name + " (일부만 표시)");
        } catch {
          failed.push(project.name);
        }
      }
      if (live) {
        setFiles(rows.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)));
        setUnread(failed);
        setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [keys, revision]);
  useEffect(() => {
    let live = true;
    setBody("");
    setError("");
    if (selected?.preview)
      void api!
        .readWorkArtifact(selected.project.id, selected.path)
        .then((value) => {
          if (live) setBody(value);
        })
        .catch((e) => {
          if (live) setError(errorText(e));
        });
    return () => {
      live = false;
    };
  }, [selected]);
  if (selected) {
    const source = sessions.find((s) => s.id === selected.sessionId);
    return (
      <section className="pf-panel">
        <button onClick={() => setSelected(undefined)}>산출물 목록으로</button>
        <h2>{selected.path.split("/").pop()}</h2>
        <p className="pf-path">
          {selected.project.name} ({selected.path})
        </p>
        <div className="pf-actions">
          <button
            onClick={() =>
              void api!
                .revealWorkArtifact(selected.project.id, selected.path)
                .catch((e) => setError(errorText(e)))
            }
          >
            파일 위치 열기
          </button>
          {source && (
            <button onClick={() => onOpenSession(source)}>
              원본 대화 열기
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="pf-error">
            {error}
          </p>
        )}
        <ArtifactViewer project={selected.project} artifact={selected} onChange={()=>reload(r=>r+1)}/>
        {selected.preview && !/\.html?$/i.test(selected.path) && <pre className="pf-preview">{body}</pre>}
      </section>
    );
  }
  const list = files.filter(
    (f) =>
      (!scope || f.project.id === scope) &&
      matches(
        filter,
        f.path,
        f.project.name,
        sessions.find((s) => s.id === f.sessionId)?.title,
      ),
  );
  return (
    <>
      <div className="pf-filter">
        <Search size={16} />
        <input
          aria-label="전체 산출물 검색"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="파일, 업무, 프로젝트 이름 검색"
        />
        <select
          aria-label="산출물 프로젝트"
          value={scope}
          onChange={(e) => setScope(e.target.value)}
        >
          <option value="">모든 프로젝트</option>
          {projects.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button className="pf-primary portfolio-refresh" disabled={loading} onClick={() => reload((r) => r + 1)}><RefreshCw size={15} className={loading?'spin':undefined} aria-hidden="true"/>새로고침</button>
      </div>
      {loading && <LoadingProgress label="프로젝트 문서를 불러오는 중입니다." />}
      {unread.length > 0 && (
        <p role="status">확인이 필요한 폴더: {unread.join(", ")}</p>
      )}
      <div className="pf-list">
        {list.map((f) => (
          <button
            className="pf-row"
            key={f.project.id + f.path}
            onClick={() => setSelected(f)}
          >
            <FileText size={17} />
            <span>
              <strong>{f.path.split("/").pop()}</strong>
              <small className="pf-path">
                {f.project.name} ({f.path})
              </small>
            </span>
            <time>{localDay(f.modifiedAt)}</time>
          </button>
        ))}
      </div>
      {!loading && !list.length && (
        <p className="pf-empty">
          조건에 맞는 산출물이 없습니다. 프로젝트의 문서 탭에서 자료를 추가할 수
          있습니다.
        </p>
      )}
    </>
  );
}

export function ProjectPortfolio({
  view,
  projects,
  sessions,
  onNavigate,
  onProject,
  onProjectMove,
  onOpenSession,
  onCreated,
  onRefresh,
  onSessionChange,
  onArchived,
  openProjectMenuId,
  onProjectMenu,
  categoryRevision,
  dashboard,
  tools,
}: Props) {
  const {colors}=useCategoryColors();
  const [cards, setCards] = useState<PortfolioCard[]>([]),
    [q, setQ] = useState(""),
    [day, setDay] = useState("");
  const [rev, reload] = useState(0),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [refreshing,setRefreshing]=useState(false);
  const [overrides, setOverrides] = useState<Record<string, Session>>({});
  const keys = projects.map((p) => p.id + "@" + p.path + "@" + p.name).sort().join("|");
  useEffect(() => {
    let live = true;
    if (api)
      api
        .readPortfolio()
        .then((value) => {
          if (live) {
            setCards(value);
            setError("");
          }
        })
        .catch((e) => {
          if (live) setError(errorText(e));
        });
    return () => {
      live = false;
    };
  }, [keys, rev, view, categoryRevision]);
  async function refreshDashboard() {
    if (!api || refreshing) return;
    setRefreshing(true);
    setError("");
    try {
      const [portfolio,workspace] = await Promise.allSettled([api.readPortfolio(),onRefresh()]);
      if (portfolio.status === "fulfilled") setCards(portfolio.value);
      for (const result of [portfolio,workspace]) if (result.status === "rejected") throw result.reason;
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setRefreshing(false);
    }
  }
  useEffect(() => {
    setQ("");
    setDay("");
    setOverrides({});
  }, [view]);
  const byProject = new Map(cards.map((card) => [card.project.id, card]));
  const records = sessions.map((s) => overrides[s.id] || s);
  const pending = records.filter((s) => s.workflow?.status !== "done");
  const complete = records.filter((s) => s.workflow?.status === "done");
  const activeCards = projects.flatMap((p) => {
    const card = byProject.get(p.id);
    return card && !card.details?.archivedAt ? [card] : [];
  });
  const archived = cards.filter((c) => c.details?.archivedAt);
  const filtered = (list: PortfolioCard[]) =>
    list.filter((c) =>
      matches(
        q,
        cardName(c),
        c.project.name,
        c.details?.owner,
        c.details?.goal,
        projectCategory(c.details),
        c.details?.kickoff?.members,
      ),
    );
  const dashboardQuery = view === "dashboard" ? searchText(q) : "";
  const dashboardDocuments: SearchDocument[] = dashboardQuery ? activeCards.map(card => ({
    id: card.project.id,
    kind: "project",
    title: cardName(card),
    body: [card.project.name, card.details?.owner, card.details?.goal, card.details?.kickoff?.owner,
      card.details?.kickoff?.goal, card.details?.kickoff?.members]
      .filter((value): value is string => !!value && value !== cardName(card)),
    tags: [projectCategory(card.details)].filter(Boolean),
    open: () => onProject(card.project, "home"),
  })) : [];
  const dashboardResults = dashboardQuery ? searchResults(dashboardDocuments, dashboardQuery, "all", activeCards.length) : [];
  const dashboardMatches = new Map(dashboardResults.map(result => [result.document.id, result]));
  const dashboardCards = view === "dashboard"
    ? activeCards.filter(card => !dashboardQuery || dashboardMatches.has(card.project.id)) : [];
  const suggestedProjectQueries = dashboardQuery && !dashboardResults.some(result => !result.fuzzy)
    ? searchCompletions(dashboardDocuments, dashboardQuery, "all", true) : [];
  const grip = useProjectGrip(dashboardCards.map((c) => c.project), onProjectMove, "grid");
  const history = useMemo(() => {
    if (view !== "timeline") return [];
    return sessions
      .flatMap((s) => {
        const title = cards.find((c) => c.project.id === s.projectId);
        const location = title ? cardName(title) : "";
        const items = [
          { id: s.id, at: s.createdAt, label: "대화 시작", text: s.title },
          ...s.messages.map((m) => ({
            id: m.id,
            at: m.createdAt,
            label:
              m.role === "user"
                ? "요청"
                : m.role === "assistant"
                  ? "응답"
                  : "작업 알림",
            text: m.text,
          })),
        ];
        if (s.workflow?.completion)
          items.push({
            id: s.id + "-done",
            at: s.workflow.completion.at,
            label: "업무 완료",
            text: s.workflow.completion.summary,
          });
        return items
          .filter(
            (row) =>
              (!day || localDay(row.at) === day) &&
              matches(q, s.title, location, row.label, row.text),
          )
          .map((row) => ({ ...row, location, session: s }));
      })
      .sort((a, b) => b.at.localeCompare(a.at));
  }, [sessions, cards, q, day, view]);
  const [limit, setLimit] = useState(60);
  useEffect(() => {
    setLimit(60);
  }, [q, day, view]);
  async function resumeProject(c: PortfolioCard) {
    if (!c.details || busy || !api) return;
    setBusy(true);
    try {
      await api.updateProjectDetails(c.project.id, c.details.revision, {
        action: "resume",
      });
      onArchived?.(c.project.id, false);
      reload((r) => r + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function resumeWork(s: Session) {
    if (!api || busy) return;
    setBusy(true);
    try {
      const next = await api.updateWork(s.id, {
        action: "status",
        status: "active",
      });
      setOverrides((v) => ({ ...v, [next.id]: next }));
      onSessionChange?.(next);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={"pf-page"+(view==="dashboard"?" pf-portfolio-dashboard":"")}>
      <div className="pf-content">
        <header className={view === "dashboard" ? "pf-heading dashboard-heading" : "pf-heading"}>
          <div>
            <h1>
              {
                {
                  dashboard: "프로젝트 대시보드",
                  kickoff: "새 프로젝트 킥오프",
                  archive: "완료",
                  outputs: "전체 산출물",
                  timeline: "날짜별 작업 기록",
                }[view]
              }
            </h1>
            {view !== "dashboard" && <p>
              {
                {
                  dashboard: "",
                  kickoff:
                    "프로젝트의 목표와 담당자를 정하고 작업할 폴더를 선택하세요.",
                  archive:
                    "보관한 프로젝트와 마친 업무를 확인하고 다시 시작하세요.",
                  outputs:
                    "연결된 프로젝트의 문서와 업무에서 저장한 결과를 찾으세요.",
                  timeline: "날짜와 검색어로 요청, 응답, 완료 기록을 찾으세요.",
                }[view]
              }
            </p>}
          </div>
          {view === "dashboard" && <div className="dashboard-heading-actions">
            <button type="button" className="pf-primary portfolio-refresh" title="프로젝트, 최근 업무, 결정 상태 다시 불러오기" disabled={refreshing||!api} aria-busy={refreshing} onClick={()=>void refreshDashboard()}><RefreshCw size={15} className={refreshing?'spin':undefined} aria-hidden="true"/>새로고침</button>
            <button className="pf-primary dashboard-create" aria-label="새 프로젝트" title="새 프로젝트"
              onClick={() => onNavigate("kickoff")}><Plus size={16}/><span>새 프로젝트</span></button>
          </div>}
        </header>
        {error && (
          <p role="alert" className="pf-error">
            {error}{" "}
            <button onClick={() => reload((r) => r + 1)}>다시 확인</button>
          </p>
        )}
        {view === "kickoff" && (
          <KickoffForm
            initial={emptyKickoff}
            onCancel={() => onNavigate("dashboard")}
            onSave={async (input) => {
              if (!api)
                throw new Error("데스크톱 앱에서 폴더를 선택해 주세요.");
              const p = await api.kickoffProject({
                ...input,
                clone: !!input.repository && input.clone,
              });
              if (p) onCreated(p);
            }}
          />
        )}
        {view === "outputs" && (
          <OutputIndex
            projects={projects}
            sessions={sessions}
            onOpenSession={onOpenSession}
          />
        )}
        {view === "dashboard" && (
          <>
            <div className="pf-dashboard-summary">
              <div>
                <FolderOpen size={17} />
                <span>진행 프로젝트</span>
                <AnimatedCount value={activeCards.length}/>
              </div>
              <div>
                <Layers size={17} />
                <span>진행 중인 업무</span>
                <AnimatedCount value={pending.filter(s => !byProject.get(s.projectId)?.details?.archivedAt).length}/>
              </div>
              <button onClick={() => onNavigate("archive")}>
                <Check size={17} />
                <span>완료한 업무</span>
                <AnimatedCount value={complete.length}/>
              </button>
            </div>
            <DashboardWorkbench key={dashboard.accountRevision} {...dashboard} cards={cards} sessions={records} onOpen={onOpenSession}
              onProject={id=>{const project=projects.find(item=>item.id===id);if(project)onProject(project,"home");}}
              onDetails={details=>setCards(previous=>previous.map(card=>card.project.id===details.projectId?{...card,details}:card))}/>
            <section className="dashboard-projects" aria-label="프로젝트 목록">
            <div className="pf-section-header">
              <h2>프로젝트 <small>{activeCards.length}</small></h2>
              <label className="pf-project-search">
                <Search size={15} aria-hidden="true" />
                <input
                  aria-label="프로젝트 검색"
                  placeholder="이름, 담당자, 목표 검색"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </label>
            </div>
            {suggestedProjectQueries.length > 0 && <section className="command-suggestions pf-search-suggestions" aria-label="비슷한 검색어">
              <h3>비슷한 검색어</h3>
              <div className="command-chips">{suggestedProjectQueries.map(value =>
                <button key={value} type="button" onClick={() => setQ(value)}>{value}</button>)}</div>
            </section>}
            <div className="pf-project-entries project-order-list">
              {dashboardCards.map((c) => {
                const own = records.filter((s) => s.projectId === c.project.id);
                const category = projectCategory(c.details);
                const name = cardName(c);
                const description = c.error || c.details?.goal || c.details?.owner || "등록한 목표 없음";
                const result = dashboardMatches.get(c.project.id);
                const match = result?.match;
                const extra = match && ![name, category, description].some(value => searchNeedle(value).includes(searchNeedle(match))) ? match : "";
                const { 'data-project-sort-id': sortId, ...dragHandle } = grip.props(c.project.id);
                return (
                  <div className="pf-project-card" key={sortId} data-project-sort-id={sortId}
                    {...categoryAppearance(category,colors)}
                    onPointerMove={followPointer} onPointerLeave={resetPointer} onPointerCancel={resetPointer}>
                    <button
                      {...dragHandle}
                      type="button"
                      className="pf-project-entry"
                      onClick={() => onProject(c.project, "home")}
                    >
                      <span className="pf-project-card-top">
                        <span className="pf-project-card-heading">
                          <span className="pf-project-symbol"><FolderOpen size={16} aria-hidden="true"/></span>
                          <span className="pf-category" title={category || undefined}><SearchHighlight value={category || "미분류"} query={dashboardQuery}/></span>
                        </span>
                        <small className="pf-project-phase" data-phase={c.details?.kickoff?.phase||"진행"}>{c.details?.kickoff?.phase||"진행"}</small>
                      </span>
                      <span className="pf-project-name"><strong><SearchHighlight value={name} query={dashboardQuery}/></strong>
                        {result?.fuzzy && <small className="pf-project-match-kind">비슷한 결과</small>}
                      </span>
                      <span className="pf-project-description"><SearchHighlight value={description} query={dashboardQuery}/></span>
                      {extra && <span className="pf-project-description"><SearchHighlight value={extra} query={dashboardQuery}/></span>}
                      <span className="pf-project-card-foot"><small>업무 {own.length}개</small>
                        <span className="pf-project-open-arrow"><ArrowRight size={16} aria-hidden="true"/></span>
                      </span>
                    </button>
                    <button type="button" className="pf-project-settings"
                      aria-label={name + ' 프로젝트 설정'} title="프로젝트 설정"
                      aria-haspopup="menu" aria-expanded={openProjectMenuId === c.project.id}
                      onClick={event => onProjectMenu(event.currentTarget, c.project)}>
                      <Settings size={15} aria-hidden="true"/>
                    </button>
                  </div>
                );
              })}
            </div>
            <span className="project-order-readout" role="status">{grip.announcement}</span>
            {!activeCards.length && (
              <section className="pf-welcome">
                <FolderPlus size={30} />
                <h2>첫 프로젝트를 시작하세요</h2>
                <p>
                  새 프로젝트를 설계하거나 기존 폴더를 연결하면 업무, 팀, 자료를
                  한곳에서 관리할 수 있습니다.
                </p>

              </section>
            )}
            {!!activeCards.length && !dashboardCards.length && (
              <p className="pf-empty" role="status">검색 결과가 없습니다. 다른 검색어를 입력해 보세요.</p>
            )}
            </section>
            <section className="dashboard-recent" aria-label="최근 업무">
            <div className="pf-section-header">
              <h2>최근 업무</h2>
              <button onClick={() => onNavigate("timeline")}>
                날짜별 기록 <ArrowRight size={14} />
              </button>
            </div>
            <div className="pf-recent-cards">
              {records
                .filter((s) =>
                  matches(q, s.title, byProject.get(s.projectId)?.project.name),
                )
                .slice()
                .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
                .slice(0, 8)
                .map((s) => (
                  <button
                    className="pf-row"
                    key={s.id}
                    onClick={() => onOpenSession(s)}
                  >
                    <BookOpen size={16} />
                    <span>
                      <strong>{s.title}</strong>
                      <small>
                        {byProject.get(s.projectId)?.project.name} /{" "}
                        {titleOf(s)}
                      </small>
                    </span>
                    <time>{localDay(s.updatedAt)}</time>
                  </button>
                ))}
            </div>
            {!records.length && (
              <p className="pf-empty">
                프로젝트에서 업무를 열면 최근 대화가 여기에 표시됩니다.
              </p>
            )}
            </section>
            <DashboardInsights cards={cards} sessions={records} onOpen={onOpenSession} onProject={id=>{const p=projects.find(p=>p.id===id);if(p)onProject(p,"home");}}/>
            <PortfolioBoard tools={tools} cards={cards} onOpen={p=>onProject(p,"home")} onImported={onCreated} onChange={(id,archived)=>{if(id)onArchived?.(id,!!archived);reload(r=>r+1);}}/>
          </>
        )}
        {view === "archive" && (
          <>
            <div className="pf-filter">
              <Search size={15} />
              <input
                aria-label="완료 기록 검색"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="프로젝트 또는 업무 검색"
              />
            </div>
            <h2>보관한 프로젝트</h2>
            <div className="pf-list">
              {filtered(archived).map((c) => (
                <div className="pf-row" key={c.project.id}>
                  <Archive size={16} />
                  <button
                    className="pf-link"
                    onClick={() => onProject(c.project, "home")}
                  >
                    {cardName(c)}
                  </button>
                  <time>{localDay(c.details!.archivedAt!)}</time>
                  <button disabled={busy} onClick={() => void resumeProject(c)}>
                    프로젝트 재개
                  </button>
                </div>
              ))}
            </div>
            {!filtered(archived).length && (
              <p className="pf-empty">조건에 맞는 보관 프로젝트가 없습니다.</p>
            )}
            <h2>완료한 업무</h2>
            <div className="pf-list">
              {complete
                .filter((s) =>
                  matches(
                    q,
                    s.title,
                    byProject.get(s.projectId)?.project.name,
                    s.workflow?.completion?.summary,
                  ),
                )
                .map((s) => (
                  <div className="pf-row" key={s.id}>
                    <Check size={17} />
                    <button
                      className="pf-link"
                      onClick={() => onOpenSession(s)}
                    >
                      {s.title}
                    </button>
                    <time>
                      {localDay(s.workflow?.completion?.at || s.updatedAt)}
                    </time>
                    <button disabled={busy} onClick={() => void resumeWork(s)}>
                      업무 재개
                    </button>
                  </div>
                ))}
            </div>
            {!complete.some((s) =>
              matches(
                q,
                s.title,
                byProject.get(s.projectId)?.project.name,
                s.workflow?.completion?.summary,
              ),
            ) && <p className="pf-empty">조건에 맞는 완료 업무가 없습니다.</p>}
          </>
        )}
        {view === "timeline" && (
          <>
            <div className="pf-filter">
              <Search size={16} />
              <input
                aria-label="작업 기록 내용 검색"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="프로젝트, 대화, 메시지 내용 검색"
              />
              <input
                type="date"
                aria-label="기록 날짜"
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
              {day && <button onClick={() => setDay("")}>모든 날짜</button>}
            </div>
            <div className="pf-list">
              {history.slice(0, limit).map((row) => (
                <button
                  key={row.id}
                  className="pf-row"
                  onClick={() => onOpenSession(row.session)}
                >
                  <CalendarDays size={16} />
                  <span>
                    <small>
                      {row.location} ({row.label})
                    </small>
                    <strong>{row.session.title}</strong>
                    <p>{row.text.slice(0, 160)}</p>
                  </span>
                  <time>{localDay(row.at)}</time>
                </button>
              ))}
            </div>
            {history.length > limit && (
              <button onClick={() => setLimit((n) => n + 60)}>
                기록 더 보기
              </button>
            )}
            {!history.length && (
              <p className="pf-empty">조건에 맞는 기록이 없습니다.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
