const { contextBridge, ipcRenderer } = require("electron");
const appearanceArgument = process.argv.find(arg => arg.startsWith("--flowrium-appearance="));
let appearanceName = appearanceArgument?.split("=")[1];
try { appearanceName = sessionStorage.getItem("flowrium.window.appearance") || appearanceName; } catch {}
const [theme, accentColor] = appearanceName?.split("-") ?? [];
const startupAppearance = Object.freeze({
  theme: theme === "dark" ? "dark" : "light",
  accentColor: ["green", "purple"].includes(accentColor) ? accentColor : "blue",
});
function applyStartupAppearance() {
  document.documentElement.dataset.theme = startupAppearance.theme;
  document.documentElement.dataset.accent = startupAppearance.accentColor;
}
if (document.documentElement) applyStartupAppearance();
else document.addEventListener("readystatechange", applyStartupAppearance, { once: true });

async function invoke(method, ...args) {
  const channel = `flowrium:${method}`;
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    const prefix = `Error invoking remote method '${channel}': `;
    const raw = String(error?.message ?? '');
    if (!raw.startsWith(prefix)) throw error;
    const message = raw.slice(prefix.length).replace(/^Error: /, '');
    throw new Error(/[가-힣]/u.test(message) ? message : '요청을 처리하지 못했습니다. 다시 시도해 주세요.');
  }
}
contextBridge.exposeInMainWorld(
  "flowrium",
  Object.freeze({
    startupAppearance,
    previewAppearance: appearance => ipcRenderer.send("flowrium:previewAppearance", appearance),
    projectShortcutAction:(id,input)=>invoke('projectShortcutAction',id,input),
    repositoryAccessAction:(project,input)=>invoke('repositoryAccessAction',project,input),
    readDotsState:()=>invoke('readDotsState'),
    setDotsNotifications:(key,enabled)=>invoke('setDotsNotifications',key,enabled),
    showDotsView:bounds=>invoke('showDotsView',bounds),
    hideDotsView:()=>invoke('hideDotsView'),
    reloadDotsView:()=>invoke('reloadDotsView'),
    openDotsExternal:()=>invoke('openDotsExternal'),
    trashAction: input=>invoke('trashAction',input),
    codexTransferAction: input=>invoke('codexTransferAction',input),
    listClaudeCodeSessions: projectId=>invoke('listClaudeCodeSessions',projectId),
    importClaudeCodeSessions: (projectId,sessionIds)=>invoke('importClaudeCodeSessions',projectId,sessionIds),
    openClaudeCodeSession: id=>invoke('openClaudeCodeSession',id),
    migrationAction: input => invoke('migrationAction',input),
    readProjectPorts: id => invoke('readProjectPorts',id),
    projectPortsAction: (id,input) => invoke('projectPortsAction',id,input),
    voiceServersState: () => invoke('voiceServersState'),
    configureVoiceServer: input => invoke('configureVoiceServer',input),
    previewVoiceServer: id => invoke('previewVoiceServer',id),
    voiceServerAction: input => invoke('voiceServerAction',input),
    chooseVoiceServerPath: kind => invoke('chooseVoiceServerPath',kind),
    reactMessage: input => invoke('reactMessage',input),
    readDrafts: revision => invoke("readDrafts", revision),
    addChatAttachments: (project, files) => invoke("addChatAttachments", project, files),
    readRequestSource: (session, message, offset) => invoke("readRequestSource",session,message,offset),
    copyRequestSource: (session, message) => invoke("copyRequestSource",session,message),
    readChatCitation: (session, message, index, action) => invoke("readChatCitation", session, message, index, action),
    readChatAttachment: (project, id) => invoke("readChatAttachment", project, id),
    listQueuedMessages: id => invoke("listQueuedMessages", id),
    cancelQueuedMessage: (id, queued) => invoke("cancelQueuedMessage", id, queued),
    sendQueuedToCodex: (id, queued) => invoke("sendQueuedToCodex", id, queued),
    clearUnconfirmedCodexQueue: (id, queued) => invoke("clearUnconfirmedCodexQueue", id, queued),
    resumeQueuedMessages: id => invoke("resumeQueuedMessages", id),
    portfolioAction: input => invoke("portfolioAction", input),
    repositoryFlow: input => invoke("repositoryFlow", input),
    artifactAction: (id, input) => invoke("artifactAction", id, input),
    storageAction: input => invoke("storageAction", input),
    analyzeSystemProcesses: input => invoke("analyzeSystemProcesses", input),
    writeDrafts: (revision, patch) => invoke("writeDrafts", revision, patch),
    listMemory: id => invoke("listMemory", id),
    memoryVersions: (id, scope, note) => invoke("memoryVersions", id, scope, note),
    changeMemory: (id, input) => invoke("changeMemory", id, input),
    assistantHome: () => invoke("assistantHome"),
    openAssistant: projectId => invoke("openAssistant", projectId),
    workflowState: () => invoke("workflowState"),
    workflowAction: input => invoke("workflowAction", input),
    exportMemory: project => invoke("exportMemory", project),
    previewMemoryImport: (project, bundle, scope) => invoke("previewMemoryImport", project, bundle, scope),
    applyMemoryImport: (project, plan, keys) => invoke("applyMemoryImport", project, plan, keys),
    moveMemory: (project, input) => invoke("moveMemory", project, input),
    securityState: () => invoke("securityState"),
    lockSecurity: () => invoke("lockSecurity"),
    unlockSecurity: (pin) => invoke("unlockSecurity", pin),
    setSecurityPin: (current, next) => invoke("setSecurityPin", current, next),
    setSecurityPreferences: (prefs) => invoke("setSecurityPreferences", prefs),
    securityPending: () => invoke("securityPending"),
    readAccountUsage: () => invoke("readAccountUsage"),
    logoutSecurity: () => invoke("logoutSecurity"),
    onSecurity: (callback) => {
      if (typeof callback !== "function") throw new TypeError("보안 상태 처리 함수가 필요합니다.");
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("flowrium:security", listener);
      return () => ipcRenderer.removeListener("flowrium:security", listener);
    },
    importWorkFiles: (projectId, files) => invoke("importWorkFiles", projectId, files),
    readWorkbench: (id) => invoke("readWorkbench", id),
    listCommandLocations: () => invoke("listCommandLocations"),
    revealCommandLocation: (projectId, relative) => invoke("revealCommandLocation", projectId, relative),
    startWork: (input) => invoke("startWork", input),
    updateWork: (id, change) => invoke("updateWork", id, change),
    saveWorkArtifact: (id, messageId, format) => invoke("saveWorkArtifact", id, messageId, format),
    readWeeklyReportFile: (id, messageId) => invoke("readWeeklyReportFile", id, messageId),
    saveWeeklyReportFile: (id, messageId) => invoke("saveWeeklyReportFile", id, messageId),
    readWorkArtifact: (projectId, path) => invoke("readWorkArtifact", projectId, path),
    revealWorkArtifact: (projectId, path) => invoke("revealWorkArtifact", projectId, path),
    repositoryAction: (id, input) => invoke("repositoryAction", id, input),
    terminalList: (id) => invoke("terminalList", id),
    terminalOpen: (id, purpose) => invoke("terminalOpen", id, purpose),
    terminalRead: (project, id, offset) => invoke("terminalRead", project, id, offset),
    terminalWrite: (project, id, data) => invoke("terminalWrite", project, id, data),
    terminalResize: (project, id, cols, rows) => invoke("terminalResize", project, id, cols, rows),
    terminalClose: (project, id) => invoke("terminalClose", project, id),
    readSystemActivity: () => invoke("readSystemActivity"),
    readPortfolio: () => invoke("readPortfolio"),
    selectKickoffLocation: (createFolder) => invoke("selectKickoffLocation", createFolder),
    kickoffProject: (input) => invoke("kickoffProject", input),
    setKickoffDetails: (id, revision, input) => invoke("setKickoffDetails", id, revision, input),
    listProjectNotes: (id, kind) => invoke("listProjectNotes", id, kind),
    readProjectNote: (id, kind, path) => invoke("readProjectNote", id, kind, path),
    createProjectNote: (id, kind, title, text) => invoke("createProjectNote", id, kind, title, text),
    revealProjectNote: (id, kind, path) => invoke("revealProjectNote", id, kind, path),
    readProjectDetails: (id) => invoke("readProjectDetails", id),
    updateProjectDetails: (id, rev, change) => invoke("updateProjectDetails", id, rev, change),
    directTeam: (id, team, prompt, request, options) => invoke("directTeam", id, team, prompt, request, options),
    changeTeamRun: (id, run, change, revision) => invoke("changeTeamRun", id, run, change, revision),
    openTeamNode: (id, run, index) => invoke("openTeamNode", id, run, index),
    teamWorktrees: (id, run) => invoke("teamWorktrees", id, run),
    teamWorktreeAction: (id, run, input) => invoke("teamWorktreeAction", id, run, input),
    readTeams: (id) => invoke("readTeams", id),
    saveTeam: (id, input) => invoke("saveTeam", id, input),
    removeTeam: (id, team, revision) => invoke("removeTeam", id, team, revision),
    runTeam: (id, team, prompt, request) => invoke("runTeam", id, team, prompt, request),
    openTeamRole: (id, run, index) => invoke("openTeamRole", id, run, index),
    openSessionChatGPT: (id) => invoke("openSessionChatGPT", id),
    editConversation: (id, action) => invoke("editConversation", id, action),
    updateState: () => invoke("updateState"),
    checkUpdate: () => invoke("checkUpdate"),
    installUpdate: () => invoke("installUpdate"),
    onOpenCommandCenter: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('검색 열기 처리 함수가 필요합니다.');
      const listener = () => callback();
      ipcRenderer.on('flowrium:open-command-center', listener);
      return () => ipcRenderer.removeListener('flowrium:open-command-center', listener);
    },
    onUpdate: (callback) => {
      if (typeof callback !== "function") throw new TypeError("업데이트 처리 함수가 필요합니다.");
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("flowrium:update", listener);
      return () => ipcRenderer.removeListener("flowrium:update", listener);
    },
    systemProcesses: () => invoke("systemProcesses"),
    stopSystemProcess: (pid) => invoke("stopSystemProcess", pid),
    dockerContainers: () => invoke("dockerContainers"),
    controlContainer: (id, action) => invoke("controlContainer", id, action),
    projectScripts: (id) => invoke("projectScripts", id),
    listServices: () => invoke("listServices"),
    runService: (id, script) => invoke("runService", id, script),
    stopService: (id) => invoke("stopService", id),
    linkDeliveryState: () => invoke('linkDeliveryState'),
    configureLinkDelivery: input => invoke('configureLinkDelivery',input),
    connectKakao: () => invoke('connectKakao'),
    disconnectKakao: () => invoke('disconnectKakao'),
    sendKakaoLink: () => invoke('sendKakaoLink'),
    sendLinkMail: to => invoke('sendLinkMail',to),
    checkLinkMail: () => invoke('checkLinkMail'),
    webPushState: () => invoke('webPushState'),
    webPushAction: input => invoke('webPushAction',input),
    macPimStatus: () => invoke("macPimStatus"),
    configureMacPim: enabled => invoke("configureMacPim", enabled),
    macPim: input => invoke("macPim", input),
    prepareMacEvent: input => invoke("prepareMacEvent", input),
    commitMacEvent: id => invoke("commitMacEvent", id),
    readGoogleConnection: () => invoke('readGoogleConnection'),
    googleConnectionAction: input => invoke('googleConnectionAction',input),
    readGoogleData: input => invoke('readGoogleData',input),
    stopSystemProcesses: input => invoke("stopSystemProcesses", input),
    remoteAccess: () => invoke("remoteAccess"),
    startRemoteAccess: () => invoke("startRemoteAccess"),
    stopRemoteAccess: () => invoke("stopRemoteAccess"),
    updateRemoteRelay: () => invoke("updateRemoteRelay"),
    voiceStatus: () => invoke("voiceStatus"),
    voicePreferences: () => invoke('voicePreferences'),
    configureVoicePreferences: (input,accountRevision) => invoke('configureVoicePreferences',input,accountRevision),
    cancelVoiceCapture: () => invoke('cancelVoiceCapture'),
    speakVoice: input => invoke('speakVoice',input),
    configureVoice: key => invoke("configureVoice", key),
    allowVoiceCapture: () => invoke("allowVoiceCapture"),
    transcribeVoice: value => invoke("transcribeVoice", value),
    musicState: () => invoke("musicState"),
    musicInfo: input => invoke('musicInfo', input),
    findMusicLyrics: input => invoke("findMusicLyrics", input),
    saveMusic: (value) => invoke("saveMusic", value),
    musicPlayer: () => invoke("musicPlayer"),
    bootstrap: () => invoke("bootstrap"),
    chooseProject: () => invoke("chooseProject"),
    requestProjectTrust: (projectId, provider) => invoke("requestProjectTrust",projectId,provider),
    openGeneralAssistant: provider => invoke("openGeneralAssistant",provider),
    createHubConversation: input => invoke("createHubConversation",input),
    listHubConversations: () => invoke("listHubConversations"),
    createSession: (projectId, model, provider) => invoke("createSession", projectId, model,provider),
    deleteSession: (id) => invoke("deleteSession", id),
    saveSettings: (input) => invoke("saveSettings", input),
    saveCodexAppearance: input=>invoke('saveCodexAppearance',input),
    connectionStatus: () => invoke("connectionStatus"),
    readClaudeConnection: () => invoke('readClaudeConnection'),
    checkClaudeConnection: () => invoke('checkClaudeConnection'),
    configureClaude: input => invoke('configureClaude',input),
    connect: () => invoke("connect"),
    readDesktopChatInstallation: () => invoke('readDesktopChatInstallation'),
    readChatConnection: () => invoke('readChatConnection'),
    readCodexPlugins: input => invoke('readCodexPlugins',input),
    manageCodexPlugin: input => invoke('manageCodexPlugin',input),
    readChatRecommendation: (sessionId,answerId) => invoke('readChatRecommendation',sessionId,answerId),
    dictionaryState: query => invoke('dictionaryState',query),
    dictionaryAction: (input,query) => invoke('dictionaryAction',input,query),
    listAvailableModels: () => invoke("listAvailableModels"),
    login: () => invoke("login"),
    send: (input) => invoke("send", input),
    interrupt: (id, provider) => invoke("interrupt", id,provider),
    answerInput: input => invoke("answerInput",input),
    approval: (input) => invoke("approval", input),
    openExternal: (target) => invoke("openExternal", target),
    openChatWebLink: (url) => invoke("openChatWebLink", url),
    copyText: (value) => invoke("copyText", value),
    openProject: (id) => invoke("openProject", id),
    exportSession: (id) => invoke("exportSession", id),
    listCodexHistory: (projectId) => invoke("listCodexHistory", projectId),
    importCodexHistory: (projectId, ids) =>
      invoke("importCodexHistory", projectId, ids),
    onEvent: (callback) => {
      if (typeof callback !== "function")
        throw new TypeError("이벤트 처리 함수가 필요합니다.");
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("flowrium:event", listener);
      return () => ipcRenderer.removeListener("flowrium:event", listener);
    },
  }),
);
