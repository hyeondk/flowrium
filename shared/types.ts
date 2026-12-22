import type {CodexTransferAPI,CodexTransferLink} from "./codex-transfer";
import type {CodexReference,CodexPluginsAPI} from './codex-plugins';
import type {TrashAPI} from './trash';
import type { DotsAPI } from "./dots";
import type { MigrationAPI } from "./migration";
import type { ProjectPortsAPI } from "./project-ports";
import type { VoiceServerAPI } from "./voice-server";
import type { WorkflowAPI } from "./workflow";
import type { DictionaryAPI } from "./dictionary";
import type { MemoryAPI } from "./memory";
import type { VoiceAPI } from "./voice";
import type { RemoteAPI } from "./remote";
import type { SystemToolsAPI } from "./system-tools";
import type { SecurityAPI } from "./security";
import type { IntegrationAPI } from "./integrations";
import type { MusicAPI } from "./music";
import type { TeamWorktreesAPI } from "./team-worktrees";
import type { PortfolioAPI } from "./portfolio";
import type { TerminalAPI } from "./terminal";
import type { ActivityAPI } from "./activity";
import type { ExternalRepositoryAPI, ProjectDetailsAPI } from "./project-details";
import type { TeamsAPI } from "./teams";
import type { RepositoryAPI } from "./repository";
import type { WorkbenchAPI, Workflow } from "./workbench";
export interface ChatPreferences {
  provider?: AIProvider;
  model?: string;
  effort?: Effort;
  speed?: Speed;
  chatGptUrl?: string;
  answerLength?: "short" | "normal" | "detailed";
  testing?: boolean;
  askNext?: boolean;
  autoCompact?: boolean;
  compactAt?: number;
  sandbox?: "read-only" | "workspace-write" | "danger-full-access";
  approval?: "on-request" | "manual" | "never";
  networkAccess?: boolean;
}
export type ConversationEdit =
  | { action: "preferences"; preferences: ChatPreferences }
  | { action: "model"; provider?: AIProvider; model: string; effort?: Effort | ""; speed?: Speed | "" }
  | { action: "rename"; title: string }
  | { action: "branch"; messageId?: string }
  | { action: "rewind"; messageId: string }
  | { action: "compact" };
export interface UpdateState {
  status:
    | "idle"
    | "checking"
    | "current"
    | "available"
    | "downloading"
    | "installing"
    | "error"
    | "unsupported";
  currentVersion: string;
  latestVersion?: string;
  launchFailed?: boolean;
  progress?: number;
  message: string;
}
/** Codex provides each model's available effort identifiers in its catalog. */
export type Effort = string;
export type AIProvider = "codex" | "claude";
export type ProviderMode = "sync" | "mixed";
export type Speed = "standard" | "fast" | "ultrafast";
export type Mode = "plan" | "build" | "review";
export type ConversationScope = "general" | "integrated";
export interface Project {
  trustedForFileAccess?: boolean;
  conversationScope?: ConversationScope;
  id: string;
  name: string;
  path: string;
  createdAt: string;
}
export interface ChatAttachment {id:string;name:string;type:string;size:number;sha256:string}
export interface QueuedMessage {id:string;text:string;mode:Mode;provider?:AIProvider;model?:string|null;effort?:Effort;speed?:Speed;attachments:ChatAttachment[];codexReferences?:CodexReference[];createdAt:string;status:"queued"|"sending"|"sent"|"cancelled";owner:string;sentAt?:string;waitingForWriter?:boolean;branchSessionId?:string;error?:string;nativeQueueAvailable?:boolean;autoDeliverToCodex?:true;nativeDelivery?:'submitting'|'queued'|'uncertain';nativeCleared?:boolean}
export interface Message {
  provider?: AIProvider;
  sourceTimestampUnknown?: true;
  workStartedAt?: string;
  workCompletedAt?: string;
  progressCommentary?: true;
  workSteps?: WorkStep[];
  reaction?: 'like';
  requestSource?: ChatAttachment;
  sourceOnly?: boolean;
  delegated?: true;
  attachments?: ChatAttachment[];
  codexReferences?:CodexReference[];
  turnId?: string;
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: string;
}
export interface WorkStep {
  completedAt?: string;
  id: string;
  label: string;
  state: "running" | "completed" | "failed" | "interrupted";
  createdAt: string;
  kind?: 'command' | 'file' | 'search' | 'agent' | 'tool' | 'image' | 'context' | 'approval' | 'question';
  target?: string;
  exitCode?: number;
  outcome?: 'noMatches' | 'declined';
  agents?: {id:string;name?:string;state:WorkStep['state']}[];
  files?: {path:string;added?:number;removed?:number}[];
  sourceUrl?: string;
}
export interface Session {
  provider?: AIProvider;
  claudeCode?: {sessionId:string};
  defaultProjectMode?: "build";
  desktopThread?: {threadId:string;cwd:string;ownerHash:string};
  codexLink?:CodexTransferLink;
  scope?: ConversationScope;
  restoredDraft?:{text:string;attachments:ChatAttachment[]};
  personalAssistant?: true;
  generalAssistant?: true;
  id: string;
  projectId: string;
  title: string;
  threadId?: string;
  sourceThreadId?: string;
  workflow?: Workflow;
  preferences?: ChatPreferences;
  messages: Message[];
  completedContinuationId?: string;
  queuedMessages?: QueuedMessage[];
  context?: {used:number;total:number;max:number;percent:number;updatedAt:string};
  claudeContext?: Session['context'];
  compacting?: boolean;
  applicationTools?: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface CodexHistoryEntry {
  id: string;
  title: string;
  updatedAt: string;
  imported: boolean;
}
export interface Settings {
  provider?: AIProvider;
  providerMode?: ProviderMode;
  claudeEnabled?: boolean;
  claudeModel?: string;
  claudeEffort?: Effort;
  chatDefaults?: ChatPreferences;
  aiFollowups?: boolean;
  codexPath?: string;
  codexAppearance?: import('../electron/mobile/codex-appearance.js').CodexAppearance;
  model?: string;
  effort: Effort;
  speed?: Speed;
  theme: "dark" | "light";
  accentColor?: "blue" | "green" | "purple";
}
export interface ConnectionStatus {
  available: boolean;
  authenticated: boolean;
  accountLabel?: string;
  accountPlan?: string;
  cliPath?: string;
  error?: string;
}
export interface Model {
  supportedReasoningEfforts?: {reasoningEffort:Effort;description?:string}[];
  defaultReasoningEffort?:Effort;
  supportedSpeeds?: Speed[];
  isDefault?:boolean;
  id: string;
  displayName: string;
  description?: string;
}
export interface ClaudeConnection {
  configured: boolean;
  connected: boolean;
  models: Model[];
  error?: string;
}
export interface InputQuestion {
  id: string; header: string; question: string; options: { label: string; description: string }[];
  isOther: boolean; isSecret: boolean;
}
export type InputAnswers = Record<string, { answers: string[] }>;
export interface FlowriumEvent {
  provider?: AIProvider;
  answerWriting?: boolean;
  runningProviders?: AIProvider[];
  streamingMessage?: Pick<Message,'id'|'createdAt'|'turnId'|'provider'>;
  contextUsage?: Session['context'];
  workProgress?: {messageId: string; step: WorkStep};
  workCommentary?: Message;
  questions?: InputQuestion[];
  isBlocking?: boolean;
  projectsChanged?: boolean;
  projectNames?: Pick<Project,'id'|'name'>[];
  projectAdditions?: Project[];
  restoredProjectIds?: string[];
  removedSessionIds?: string[];
  restoredSessions?: Session[];
  turnId?: string;
  submissionId?: string;
  turnMessages?: Message[];
  type: "contextUsage" | "externalTurn" | "sessionList" | "sessionTitle" | "projectNames" | "projectAdded" | "delta" | "status" | "error" | "done" | "approval" | "session" | "input" | "inputResolved" | "workCloseReady";
  sessionId?: string;
  title?: string;
  text?: string;
  status?: string;
  requestId?: string;
  method?: string;
  details?: string;
  session?: Session;
}
export interface Bootstrap {
  providerSetupRequired?: boolean;
  externalActivity?: Record<string,'running'|'pending'>;
  externalAnswerWriting?: Record<string,string>;
  conversationProjects?: Project[];
  projects: Project[];
  sessions: Session[];
  settings: Settings;
  version: string;
  platform: string;
}
export interface FlowriumAPI
  extends
    DotsAPI,
    ExternalRepositoryAPI,
    TrashAPI,
    CodexPluginsAPI,
    CodexTransferAPI,
    MigrationAPI,
    ProjectPortsAPI,
    VoiceServerAPI,
    WorkflowAPI,
    DictionaryAPI,
    MemoryAPI,
    VoiceAPI,
    RemoteAPI,
    SystemToolsAPI,
    SecurityAPI,
    IntegrationAPI,
    MusicAPI,
    TeamWorktreesAPI,
    PortfolioAPI,
    WorkbenchAPI,
    RepositoryAPI,
    TeamsAPI,
    ProjectDetailsAPI,
    ActivityAPI,
    TerminalAPI {
  listClaudeCodeSessions(projectId:string):Promise<{sessions:{id:string;title:string;updatedAt?:string}[]}>;
  importClaudeCodeSessions(projectId:string,sessionIds:string[]):Promise<{sessions:{id:string;title:string}[];imported:number;alreadyImported:number}>;
  openClaudeCodeSession(id:string):Promise<unknown>;
  startupAppearance?: Pick<Settings, "theme" | "accentColor">;
  previewAppearance?(appearance: Pick<Settings, "theme" | "accentColor">): void;
  reactMessage(input:{sessionId:string;messageId:string;liked:boolean}):Promise<Session>;
  openGeneralAssistant(provider?:AIProvider):Promise<Session>;
  createHubConversation(input:{scope:ConversationScope;title?:string;provider?:AIProvider}):Promise<Session>;
  listHubConversations():Promise<{projects:Project[];sessions:Session[]}>;
  addChatAttachments(projectId:string,files:{name:string;type:string;bytes:Uint8Array}[]):Promise<ChatAttachment[]>;
  readRequestSource(sessionId:string,messageId:string,offset:number|"full"):Promise<{text:string;next:number|null}>;
  copyRequestSource(sessionId:string,messageId:string):Promise<void>;
  readChatCitation(session:string,message:string,index:number|string,action:'preview'|'download'|'reveal'):Promise<{name:string;dataUrl?:string}>;
  readChatRecommendation(sessionId:string,answerId:string):Promise<import('../electron/mobile/answer-followup.js').LocalFollowup|null>;
  readChatAttachment(projectId:string,id:string):Promise<{attachment:ChatAttachment;dataUrl?:string}>;
  listQueuedMessages(sessionId:string):Promise<QueuedMessage[]>;
  cancelQueuedMessage(sessionId:string,id:string):Promise<void>;
  sendQueuedToCodex(sessionId:string,id:string):Promise<{accepted:boolean;queued:boolean;queueId:string;nativeDelivery?:QueuedMessage['nativeDelivery']}>;
  clearUnconfirmedCodexQueue(sessionId:string,id:string):Promise<unknown>;
  resumeQueuedMessages(sessionId:string):Promise<void>;
  openSessionChatGPT(id: string): Promise<void>;
  editConversation(id: string, input: ConversationEdit): Promise<Session>;
  updateState(): Promise<UpdateState>;
  checkUpdate(): Promise<UpdateState>;
  installUpdate(): Promise<UpdateState>;
  onOpenCommandCenter(callback: () => void): () => void;
  onUpdate(callback: (state: UpdateState) => void): () => void;
  bootstrap(): Promise<Bootstrap>;
  chooseProject(): Promise<Project | null>;
  requestProjectTrust(projectId: string, provider?: AIProvider): Promise<boolean>;
  createSession(projectId: string, model?: string, provider?:AIProvider): Promise<Session>;
  deleteSession(id: string): Promise<void>;
  saveSettings(settings: Partial<Settings>): Promise<Settings>;
  saveCodexAppearance(input:import('../electron/mobile/codex-appearance.js').CodexAppearance):Promise<import('../electron/mobile/codex-appearance.js').CodexAppearance>;
  connectionStatus(): Promise<ConnectionStatus>;
  readClaudeConnection(): Promise<ClaudeConnection>;
  checkClaudeConnection(): Promise<ClaudeConnection>;
  configureClaude(input: {apiKey: string} | {remove: true}): Promise<ClaudeConnection>;
  readDesktopChatInstallation(): Promise<boolean|null>;
  readChatConnection(): Promise<{ready:true} | {ready:false;reason:'login'|'unavailable'|'changed';message:string;desktopInstalled:boolean|null}>;
  listAvailableModels():ReturnType<FlowriumAPI['connect']>;
  connect(): Promise<{
    modelAccount?:string;
    status: ConnectionStatus;
    models: Model[];
    accountLabel?: string;
  }>;
  login(): Promise<{ authUrl?: string }>;
  send(input: {
    delivery?: "steer";
    submissionId?:string;
    sessionId: string;
    text: string;
    attachments?: string[];
    codexReferences?:CodexReference[];
    mode: Mode;
    provider?: AIProvider;
    model?: string;
    effort?: Effort;
    speed?: Speed;
  }): Promise<{ accepted: boolean; steered?: boolean; queued?: boolean; waitingForWriter?:boolean; queueId?:string;
    autoDeliverToCodex?:boolean; nativeQueueAvailable?:boolean; nativeDelivery?:QueuedMessage['nativeDelivery'] }>;
  interrupt(sessionId: string, provider?:AIProvider): Promise<void>;
  answerInput(input: { requestId: string; answers: InputAnswers }): Promise<void>;
  approval(input: {
    requestId: string;
    decision: "accept" | "decline";
  }): Promise<void>;
  openExternal(
    target: "chatgpt" | "chatgpt-desktop" | "codex-docs" | "dots-official" | "claude-console" | "claude-code-docs" | "download-docs" | "downloads",
  ): Promise<void>;
  openChatWebLink(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  openProject(id: string): Promise<void>;
  exportSession(id: string): Promise<boolean>;
  listCodexHistory(projectId: string): Promise<CodexHistoryEntry[]>;
  importCodexHistory(
    projectId: string,
    ids: string[],
  ): Promise<{ imported: number; skipped: number }>;
  onEvent(callback: (event: FlowriumEvent) => void): () => void;
}
declare global {
  interface Window {
    flowrium?: FlowriumAPI;
  }
}
