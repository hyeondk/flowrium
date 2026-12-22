const { samePath } = require('./path-boundary.cjs');
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { publicMessage } = require("./errors.cjs");
const {registryFromDisk,registryForDisk}=require('./effort-storage.cjs');
const {
  ProjectStore,
  portableSession,
  copySession,
  validateSession,
  validateDate,
  UUID,
} = require("./project-store.cjs");

const DEFAULT_SETTINGS = { effort: "medium", theme: "light", accentColor: "blue" };
const MAX_TEXT = 200_000;
function text(value, label, max = MAX_TEXT) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    value.includes("\0")
  )
    throw new Error(`${label} 값이 올바르지 않습니다.`);
  return value.trim();
}
function settings(input, current = DEFAULT_SETTINGS) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("설정 형식이 올바르지 않습니다.");
  const next = { ...current };
  for (const key of Object.keys(input)) {
    if (!["codexPath", "model", "effort", "speed", "theme", "accentColor", "chatDefaults", "provider", "providerMode", "providerSetupPending", "claudeEnabled", "claudeModel", "claudeEffort"].includes(key))
      throw new Error("지원하지 않는 설정입니다.");
    const value = input[key];
    if (key === 'provider') require('./ai-provider.cjs').checkedProvider(value);
    if (key === 'providerMode') {
      if(value!=='sync'&&value!=='mixed')throw Error('대화 구성을 확인해 주세요.');
      delete next.providerSetupPending;
    }
    if (key === 'providerSetupPending' && value!==true) throw Error('대화 구성 안내 상태를 확인해 주세요.');
    if (key === 'claudeEnabled' && typeof value !== 'boolean') throw Error('Claude 사용 설정을 확인해 주세요.');
    if (key === 'claudeEffort' && (value === '' || value == null)) { delete next.claudeEffort; continue; }
    if ((key === "effort" || key === 'claudeEffort') && !require('./mobile/model-display.js').validReasoningEffort(value))
      throw new Error("추론 강도를 확인해 주세요.");
    if (key === "speed") {
      if (value === "" || value == null) { delete next.speed; continue; }
      require('./model-speed.cjs').serviceTier(value);
    }
    if (key === "accentColor" && !["blue", "green", "purple"].includes(value))
      throw new Error("강조색을 확인해 주세요.");
    if (key === "theme" && !["dark", "light"].includes(value))
      throw new Error("화면 테마를 확인해 주세요.");
    if (key === "codexPath" || key === "model" || key === 'claudeModel') {
      if (value === "" || value == null) {
        delete next[key];
        continue;
      }
      text(value, key === 'codexPath' ? '실행 파일 경로' : '모델', key === 'claudeModel' ? 300 : 4096);
      if (key === "codexPath" && !path.isAbsolute(value))
        throw new Error("실행 파일의 절대 경로를 입력해 주세요.");
    }
    next[key] = key === "chatDefaults" ? require("./chat-preferences.cjs").preferences(value) : value;
  }
  return next;
}
function validProjectNameLink(value) {
  return value && typeof value.owner==='string' && /^[a-f0-9]{64}$/.test(value.owner) &&
    typeof value.id==='string' && value.id.length>0 && value.id.length<=300 &&
    typeof value.name==='string' && !!value.name.trim() && value.name.length<=140;
}
function validateProject(project) {
  if (
    !project ||
    !UUID.test(project.id) ||
    typeof project.name !== "string" ||
    !project.name.trim() ||
    project.name.length > 300 ||
    typeof project.path !== "string" ||
    !path.isAbsolute(project.path) ||
    !validateDate(project.createdAt) ||
    (project.codexNameLink!==undefined && !validProjectNameLink(project.codexNameLink)) ||
    (project.pendingCodexRegistration!==undefined && (typeof project.pendingCodexRegistration!=='string' || !/^[a-f0-9]{64}$/.test(project.pendingCodexRegistration))) ||
    (project.pendingCodexName!==undefined && (!validProjectNameLink(project.pendingCodexName) ||
      typeof project.pendingCodexName.before!=='string' || project.pendingCodexName.before.length>140))
  )
    throw new Error("저장된 프로젝트 형식이 올바르지 않습니다.");
}
function localThreadBinding(session, repository) {
  return {
    threadId: session.threadId,
    ...(session.requestReaderThreadId===session.threadId && {requestReader:true}),
    ...(session.desktopThread?.threadId===session.threadId && {desktopThread:session.desktopThread}),
    revision: repository.heads.get(session.id),
  };
}
class Store {
  constructor(directory, {projectTrustOwner = () => 'local'} = {}) {
    this.file = path.join(directory, "workspace-v2.json");
    this.legacyFile = path.join(directory, "workspace.json");
    this.revisionIndexDirectory = path.join(directory, "project-record-index");
    this.state = {
      projects: [],
      sessions: [],
      settings: { ...DEFAULT_SETTINGS },
    };
    this.queue = Promise.resolve();
    this.settingsQueue = Promise.resolve();
    this.registryQueue = Promise.resolve();
    this.repositories = new Map();
    this.projectTrust = new (require('./project-trust.cjs').ProjectTrust)(directory,
      id => this.state.projects.find(project => project.id === id), projectTrustOwner);
    this.conversations = new (require('./conversation-store.cjs').ConversationStore)(directory);
    this.codexAppearance = new (require('./codex-appearance.cjs').CodexAppearanceStore)(directory);
  }
  requestProjectTrust(id, confirm) { return this.projectTrust.request(id, confirm); }
  requireProjectTrust(id) { return this.projectTrust.require(id); }
  async isProjectTrusted(id) {
    try { await this.requireProjectTrust(id); return true; }
    catch { return false; }
  }
  async load() {
    await this.codexAppearance.load();
    try {
      let raw;
      let legacy = false;
      try {
        this.newWorkspace=false;
        raw = await this.readRegistry(this.file);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        try {
          raw = await this.readRegistry(this.legacyFile);
          legacy = true;
        } catch (oldError) {
          if (oldError.code !== "ENOENT") throw oldError;
          // 처음부터 비어 있던 작업 공간에서만 빈 등록의 첫 저장을 허용합니다.
          if (!Object.hasOwn(this, "initialRegistry"))
            this.initialRegistry = { version: 2, projects: [], localThreads: {} };
          this.newWorkspace=true;
          return this.state;
        }
      }
      if (
        !raw ||
        !Array.isArray(raw.projects) ||
        (legacy ? !Array.isArray(raw.sessions) : raw.version !== 2)
      )
        throw new Error("저장된 작업 공간 형식이 올바르지 않습니다.");
      const projectIds = new Set();
      for (const project of raw.projects) {
        validateProject(project);
        if (projectIds.has(project.id))
          throw new Error("중복된 프로젝트 식별자가 있습니다.");
        projectIds.add(project.id);
      }
      const sessionIds = new Set();
      if (legacy)
        for (const session of raw.sessions) {
          if (
            !session ||
            !projectIds.has(session.projectId) ||
            sessionIds.has(session.id)
          )
            throw new Error(
              "저장된 대화의 프로젝트를 찾을 수 없거나 식별자가 중복됩니다.",
            );
          validateSession(session, session.projectId);
          sessionIds.add(session.id);
        }
      const next = {
        projects: [],
        sessions: [],
        settings: settings({...raw.settings,accentColor:["blue","green","purple"].includes(raw.settings?.accentColor)?raw.settings.accentColor:"blue"}),
      };
      const legacyThreads = {};
      for (const project of raw.projects) {
        try {
          await fs.stat(project.path);
        } catch (error) {
          if (error.code === "ENOENT") {
            next.projects.push(project);
            continue;
          }
          throw error;
        }
        const repository = await ProjectStore.open(project.path, project.id, this.revisionIndexDirectory);
        if (next.projects.some((item) => item.id === repository.id))
          throw new Error(
            "동일한 프로젝트 식별자가 여러 연결 폴더에 있습니다. 복사본을 동시에 연결할 수 없습니다.",
          );
        const portableProject = {
          ...project,
          id: repository.id,
          createdAt: repository.createdAt,
        };
        if (legacy) {
          const imported = raw.sessions
            .filter((session) => session.projectId === project.id)
            .map((session) => ({...portableSession(session),projectId:repository.id}));
          for (const session of imported) {
            const existing = repository.saved.get(session.id);
            if (
              existing &&
              !isDeepStrictEqual(portableSession(existing), session)
            )
              throw new Error(
                "기존 로컬 기록과 프로젝트 기록이 다릅니다. 원본을 덮어쓰지 않았습니다. 필요한 대화를 내보낸 뒤 기록을 확인해 주세요.",
              );
          }
          await repository.commit([
            ...repository.saved.values(),
            ...imported.filter((session) => !repository.saved.has(session.id)),
          ]);
        }
        this.repositories.set(repository.id, repository);
        next.projects.push(portableProject);
        for (const saved of repository.saved.values()) {
          if(saved.scope)throw Error('프로젝트 기록에 개인 대화가 섞여 있습니다. 원본은 보존했습니다.');
          const session = copySession(portableSession(saved));
          session.compacting=false;
          const binding = raw.localThreads?.[session.id];
          const legacySession = legacy
            ? raw.sessions.find(
                (item) =>
                  item.id === session.id && item.projectId === project.id,
              )
            : null;
          if (legacySession?.threadId) {
            session.threadId = legacySession.threadId;
            if(legacySession.requestReaderThreadId===session.threadId)session.requestReaderThreadId=session.threadId;
          }
          else if (
            binding?.revision === repository.heads.get(session.id) &&
            typeof binding.threadId === "string"
          )
          {
            session.threadId = binding.threadId;
            // Older project revisions stored the reader ID alongside the portable messages.
            if(binding.requestReader===true || saved.requestReaderThreadId===binding.threadId)
              session.requestReaderThreadId=binding.threadId;
            if(binding.desktopThread?.threadId===binding.threadId){
              session.desktopThread=binding.desktopThread;
              validateSession(session,session.projectId);
            }
          }
          if (legacy && session.threadId)
            legacyThreads[session.id] = localThreadBinding(session, repository);
          next.sessions.push(session);
        }
      }
      next.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      // 이전 기록을 이관했다면 첫 v2 쓰기에도 이미 확정한 연결을 포함합니다.
      this.initialRegistry = legacy
        ? { version: 2, projects: structuredClone(next.projects), localThreads: legacyThreads }
        : undefined;
      this.state = next;
    } catch (error) {
      throw new Error(
        `작업 기록을 불러오지 못했습니다. 원본 파일은 보존됩니다. ${publicMessage(error)}`,
      );
    }
    return this.state;
  }
  async readRegistry(file) {
    if ((await fs.stat(file)).size > 32 * 1024 * 1024)
      throw new Error("저장된 작업 공간이 허용 크기를 초과했습니다.");
    return registryFromDisk(JSON.parse(await fs.readFile(file, "utf8")));
  }
  snapshot({forRenderer = false} = {}) {
    const {sessions: _, ...workspace} = this.state;
    const snapshot = {...workspace,conversationProjects:this.conversations.projects()};
    const sessions = this.visibleSessions();
    // IPC serializes the nested bodies. Isolate the rows the bootstrap handler decorates.
    if (forRenderer) return {...snapshot, projects:snapshot.projects.map(row=>({...row})), sessions:sessions.map(row=>({...row}))};
    return {...structuredClone(snapshot), sessions:sessions.map(copySession)};
  }
  visibleSessions(){return [...this.state.sessions,...this.conversations.sessions()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));}
  peekSession(id){return this.state.sessions.find(s=>s.id===id)||this.conversations.peekSession(id);}
  isCurrentConversation(id){return this.conversations.isCurrent(id);}
  syncConversationOwner(){return this.conversations.sync();}
  writeRegistry(update, { applySettings = false, beforePublish } = {}) {
    const write = this.registryQueue.then(async () => {
      const registry = await update();
      const data = JSON.stringify(registryForDisk(registry), null, 2);
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temp, data, { flag: "wx", mode: 0o600 });
        beforePublish?.();
        await fs.rename(temp, this.file);
        this.initialRegistry = undefined;
        if (applySettings) this.state.settings = registry.settings;
      } finally {
        await fs.rm(temp, { force: true });
      }
    });
    this.registryQueue = write.catch(() => {});
    return write;
  }
  save({beforePublish} = {}) {
    const snapshot = {projects:structuredClone(this.state.projects),sessions:this.state.sessions.map(copySession)};
    const conversationSnapshots = this.conversations.snapshots();
    const write = async () => {
      const localThreads = {};
      for (const project of snapshot.projects) {
        const sessions = snapshot.sessions.filter(
          (session) => session.projectId === project.id,
        );
        const repository = this.repositories.get(project.id);
        if (!repository) {
          if (sessions.length)
            throw new Error("프로젝트 폴더를 다시 연결한 뒤 저장해 주세요.");
          continue;
        }
        await repository.commit(sessions,{beforePublish});
        for (const session of sessions)
          if (session.threadId)
            localThreads[session.id] = localThreadBinding(session, repository);
      }
      beforePublish?.();
      await this.conversations.commit(conversationSnapshots);
      await this.writeRegistry(() => ({
        version: 2,
        projects: snapshot.projects,
        settings: this.state.settings,
        localThreads,
      }),{beforePublish});
    };
    this.queue = this.queue.then(write, write).catch((error) => {
      throw new Error(
        publicMessage(
          error,
          "작업 기록을 저장하지 못했습니다. 저장 폴더를 확인해 주세요.",
        ),
      );
    });
    return this.queue;
  }
  async addProject(directory, { restoreIndex, codexRegistration, check = () => {} } = {}) {
    if(codexRegistration && (!validProjectNameLink(codexRegistration.link)||!UUID.test(codexRegistration.localId)))
      throw Error('Codex 프로젝트 등록 정보를 확인해 주세요.');
    const canonical = await fs.realpath(text(directory, "프로젝트 경로", 4096));
    if(codexRegistration&&!samePath(directory,canonical))throw Error('자동으로 연결할 프로젝트 경로가 바뀌었습니다.');
    if(await this.conversations.isManagedPath(canonical))throw Error('개인 대화 저장소는 프로젝트로 연결할 수 없습니다.');
    if (!(await fs.stat(canonical)).isDirectory())
      throw new Error("폴더를 선택해 주세요.");
    const existing = this.state.projects.find((project) =>
      process.platform === "win32"
        ? project.path.toLowerCase() === canonical.toLowerCase()
        : samePath(project.path, canonical),
    );
    if (existing && this.repositories.has(existing.id))
      return structuredClone(existing);
    check();
    const repository = await ProjectStore.open(canonical, codexRegistration?.localId, this.revisionIndexDirectory,codexRegistration?check:undefined);
    check();
    if(codexRegistration && repository.id!==codexRegistration.localId)
      throw Error('이미 작업 기록이 있는 프로젝트는 직접 연결해 주세요.');
    if([...repository.saved.values()].some(session=>session.scope))throw Error('개인 대화 저장소는 프로젝트로 가져올 수 없습니다.');
    const sameIdentity = this.state.projects.find(
      (project) => project.id === repository.id && !samePath(project.path, canonical),
    );
    if (sameIdentity) {
      if(codexRegistration)throw Error('다른 경로의 프로젝트 연결은 직접 확인해 주세요.');
      try {
        await fs.stat(sameIdentity.path);
      } catch (error) {
        if (error.code === "ENOENT") {
          sameIdentity.path = canonical;
          sameIdentity.name = path.basename(canonical);
          this.repositories.set(repository.id, repository);
          this.state.sessions.push(
            ...[...repository.saved.values()].map((value) =>
              copySession(portableSession(value)),
            ),
          );
          await this.save();
          return structuredClone(sameIdentity);
        }
        throw error;
      }
      throw new Error(
        "이 프로젝트는 다른 경로에 이미 연결돼 있습니다. 같은 프로젝트의 복사본은 동시에 연결할 수 없습니다.",
      );
    }
    const project = existing || {
      id: repository.id,
      name: codexRegistration?.link.name || path.basename(canonical) || canonical,
      path: canonical,
      createdAt: repository.createdAt,
      ...(codexRegistration&&{codexNameLink:codexRegistration.link}),
    };
    if (existing && existing.id !== repository.id)
      throw new Error(
        "프로젝트 식별자가 변경됐습니다. 기존 연결과 원본 기록을 먼저 확인해 주세요.",
      );
    this.repositories.set(project.id, repository);
    if (!existing) {
      const index = Number.isSafeInteger(restoreIndex) && restoreIndex >= 0
        ? Math.min(restoreIndex, this.state.projects.length) : this.state.projects.length;
      this.state.projects.splice(index, 0, project);
    }
    const imported = [...repository.saved.values()].map((value) =>
      copySession(portableSession(value)),
    );
    this.state.sessions.push(...imported);
    try {
      await this.save(codexRegistration?{beforePublish:check}:undefined);
    } catch (error) {
      if (!existing)
        this.state.projects = this.state.projects.filter(
          (item) => item.id !== project.id,
        );
      this.state.sessions = this.state.sessions.filter(
        (item) => !imported.some((record) => record.id === item.id),
      );
      this.repositories.delete(project.id);
      throw error;
    }
    return structuredClone(project);
  }
  project(id) {
    const project = this.state.projects.find((p) => p.id === id)||this.conversations.findProject(id);
    if (!project) throw new Error("프로젝트를 찾을 수 없습니다.");
    return project;
  }
  session(id) {
    const session = this.state.sessions.find((s) => s.id === id)||this.conversations.findSession(id);
    if (!session) throw new Error("대화를 찾을 수 없습니다.");
    return session;
  }
  async createSession(projectId, extra = {}) {
    const project=this.project(projectId),pool=this.conversations.poolForProject(projectId),target=pool?.sessions||this.state.sessions;
    if(pool&&(extra.workflow||extra.personalAssistant||extra.scope&&extra.scope!==project.conversationScope))throw Error('프로젝트 업무는 프로젝트 대화에서 시작해 주세요.');
    const now = new Date().toISOString();
    let id = randomUUID();
    if (extra.generalAssistant === true && project.conversationScope !== "general") throw new Error("개인 비서는 일반 대화에서 열 수 있습니다.");
    if (extra.personalAssistant === true) {
      const hex = createHash("sha256").update("flowrium:personal-assistant:" + projectId).digest("hex");
      id = [hex.slice(0,8),hex.slice(8,12),"8"+hex.slice(13,16),"a"+hex.slice(17,20),hex.slice(20,32)].join("-");
      const existing = target.find(entry => entry.id === id);
      if (existing && !existing.personalAssistant) throw new Error("비서 대화 식별자가 다른 대화와 겹칩니다. 기존 대화를 확인해 주세요.");
      if (existing) return structuredClone(existing);
    }
    const session = {
      id,
      projectId,
      ...(pool&&{scope:project.conversationScope}),
      ...(!pool && !extra.workflow && !extra.personalAssistant && (extra.defaultProjectMode === "build" || (!extra.threadId && !extra.messages)) && {defaultProjectMode:"build"}),
      title: extra.title || "새로운 작업",
      ...(extra.personalAssistant === true && { personalAssistant: true }),
      ...(extra.generalAssistant === true && { generalAssistant: true }),
      ...(extra.workflow && { workflow: extra.workflow }),
      ...(extra.threadId && {threadId:extra.threadId}),
      ...(extra.provider && {provider:require('./ai-provider.cjs').checkedProvider(extra.provider)}),
      ...(extra.preferences && {preferences:structuredClone(extra.preferences)}),
      ...(extra.context && {context:structuredClone(extra.context)}),
      ...(extra.applicationTools && {applicationTools:true}),
      messages: extra.messages || [],
      createdAt: now,
      updatedAt: now,
    };
    target.unshift(session);
    try {
      await this.save();
    } catch (error) {
      target.splice(target.indexOf(session),1);
      throw error;
    }
    return copySession(session);
  }
  async deleteSession(id) {
    const session = this.session(id);
    const target=this.conversations.poolForProject(session.projectId)?.sessions||this.state.sessions;
    const index = target.indexOf(session);
    target.splice(index, 1);
    try {
      await this.save();
    } catch (error) {
      target.splice(
        Math.min(index, target.length),
        0,
        session,
      );
      throw error;
    }
  }
  async restoreSession(snapshot) {
    const project=this.project(snapshot.projectId),pool=this.conversations.poolForProject(project.id),target=pool?.sessions||this.state.sessions;
    validateSession(snapshot,project.id);
    if((pool&&snapshot.scope!==project.conversationScope)||(!pool&&snapshot.scope))throw Error('복원할 대화의 저장 범위를 확인해 주세요.');
    if(this.peekSession(snapshot.id))throw Error('같은 대화가 이미 있습니다. 기존 대화를 보존했습니다.');
    const session=structuredClone(snapshot);session.compacting=false;
    for(const queued of session.queuedMessages||[])if(['queued','sending'].includes(queued.status))queued.status='cancelled';
    target.unshift(session);
    try{await this.save();}catch(error){target.splice(target.indexOf(session),1);throw error;}
    return copySession(session);
  }
  async disconnectProject(id) {
    const project=this.state.projects.find(p=>p.id===id);if(!project)throw Error('연결한 프로젝트를 선택해 주세요.');
    const previousProjects=this.state.projects,previousSessions=this.state.sessions;
    this.state.projects=previousProjects.filter(p=>p.id!==id);this.state.sessions=previousSessions.filter(s=>s.projectId!==id);
    try{await this.save();}catch(error){this.state.projects=previousProjects;this.state.sessions=previousSessions;throw error;}
    this.repositories.delete(id);
    return structuredClone(project);
  }
  saveSettings(input, {mergeChatDefaults=false,beforeSave}={}) {
    const operation=this.settingsQueue.then(async()=>{
      const previous=this.state.settings;
      beforeSave?.(previous);
      const changes=mergeChatDefaults && input.chatDefaults
        ? {...input,chatDefaults:{...previous.chatDefaults,...input.chatDefaults}}
        : input;
      const next=settings(changes,previous);
      await this.writeRegistry(async () => {
        let registry;
        try { registry = await this.readRegistry(this.file); }
        catch (error) {
          if (error.code !== "ENOENT" || !this.initialRegistry) throw error;
          registry = this.initialRegistry;
        }
        if (registry?.version !== 2 || !Array.isArray(registry.projects))
          throw new Error("저장된 작업 공간 형식이 올바르지 않습니다.");
        return { ...registry, settings: next };
      }, {applySettings: true}).catch(error => {
        throw new Error(publicMessage(error, "설정을 저장하지 못했습니다. 설정 폴더를 확인해 주세요."));
      });
      return {...next};
    });
    this.settingsQueue=operation.catch(()=>{});
    return operation;
  }
}
module.exports = { Store, settings, text };
