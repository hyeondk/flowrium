import {maxChatInput,isPendingQueuedInput,queuedSendNotice,queuedInputView,clearQueueAction,clearQueueQuestion,clearQueueExplanation} from './chat-input.js';
import {uploadText,discardUpload} from './request-upload.js';
import {attachDraftEditor} from './draft-editor-events.js';
import {canOfferFollowup,latestFollowupAnswer,prepareAnswerFollowup} from './answer-followup.js';
import {presentCitations} from './file-citations.js';
import {projectMode} from './project-mode.js';
import {creditBalance} from './usage-credits.js';
import {attachComposerMarkdown} from './composer-markdown.js';
import {attachmentDisplayText} from './attachment-text.js';
import {messageBody,groupMobileHistory,progressButton,clearProgressChoices} from './chat-reader.js';
import {chatClock} from './chat-clock.js';
import {codexDisplayName} from './codex-appearance.js';
import {installDatePicker} from './date-picker.js';
import {installKeyboardFocus} from './keyboard-focus.js';
import {settingsGuides,isHomeScreenApp} from './install.js';
import {openPairingScanner} from './pairing-qr.js';
import {mobileUpdateSection, resetUpdate, resumeUpdateSettings} from './mobile-update.js';
import {confirmationButton, reconcileConfirmation} from './confirmation.js';
import {QUESTION_DECISION_NOTICE} from './decision-notice.js';
import {modelDisplayName,effortDisplayName,effortShortName,reasoningEffortOptions} from './model-display.js';
import {createMobileLoading,updateMobileLoading} from './mobile-loading.js';
import {addActionIcon,emphasizeAction} from './mobile-action.js';
import {categoryColor,categoryInk,categoryKey} from './project-color.js';
const content = document.querySelector("#content");
const navigation = document.querySelector("#nav");
const connection = document.querySelector("#status");
const conversationHome = document.querySelector('#conversation-home');
installDatePicker();
installKeyboardFocus();
const notice = document.querySelector("#notice");
const keyStorage = "flowrium.mobile.key";
const rememberedKeyStorage="flowrium.mobile.rememberedKey",rememberFlag="flowrium.mobile.remember";
let rememberDevice=false;
const fragment = new URLSearchParams(location.hash.slice(1));
let handoff = fragment.get("handoff");
let key = fragment.get("key");
try {
  rememberDevice=localStorage.getItem(rememberFlag)==="1";
  if (key) {sessionStorage.setItem(keyStorage, key);if(rememberDevice)localStorage.setItem(rememberedKeyStorage,key);}
  else key = sessionStorage.getItem(keyStorage)||(rememberDevice?localStorage.getItem(rememberedKeyStorage):null);
} catch {
  /* 새 연결 주소의 키는 이 탭 메모리에서 사용할 수 있다. */
}
if (location.hash)
  history.replaceState(null, "", location.pathname + location.search);

const kinds = {
  task: "자유 업무",
  research: "리서치",
  briefing: "브리핑",
  document: "문서 작성",
  weekly: "주간업무보고",
  pause: "업무 마감",
};
const phases = {
  waiting: "대기",
  running: "실행 중",
  question: "결정 대기",
  done: "완료",
  completed: "완료",
  failed: "실패",
  interrupted: "중단",
  stopped: "종료",
  planning: "계획 중",
  draft: "계획 검토",
  decisions: "결정 대기",
  paused: "일시 중지",
  review: "검토",
  reporting: "보고 중",
};
const executionNames = {running:'작업중',waiting:'대기',decision:'결정'};
let data,
  route = resumeUpdateSettings() ? "settings" : "projects",
  statusFilter = "running",
  chatOriginStatus = "",
  selectedProject = "",
  selectedSession = "",
  detailTab = "work";
let conversationFilters = { projectOnly:false, projectId:'', state:'', query:'' };
let teamBoard,
  files,
  preview,
  assetRequest = 0, pendingAssetRequest,
  polling = false,
  signature = "",
  errorTimer;
let busy = false,
  savingChatModelFor,
  gate = "",
  accessEpoch = 0;
let historyPage, mobileRecommendation,
  historyBusy = false,
  historyLoadingOlder = false,
  historyOlderQueued = false,
  historyError = "",
  historyErrorOlder = false,
  historyEpoch = 0;
function resetHistory() {
  historyEpoch++;
  loadingStages.delete('최근 메시지');
  historyPage = undefined;
  mobileRecommendation = undefined;
  historyBusy = historyLoadingOlder = historyOlderQueued = historyErrorOlder = false;
  historyError = "";
}
function historyIsCurrent(session,page) {
  return page?.id===session.id &&
    session.messageCount===page.total &&
    session.revision===page.revision &&
    session.lastMessageId===page.lastMessageId &&
    session.updatedAt===page.updatedAt;
}
const drafts = new Map();
const draftPages = new Map();
const questionDrafts = new Map();
const selectedProposals = new Map();
const shownFolderGuides = new Set();
const attachedDrafts = new Map(), attachmentPreviews = new Map(), attachmentFlights = new Map(), missingCitations=new Set();
let photoObserver;
let queueItems=[],workflowData,mobileSettings,usageData,pushData,extrasEpoch=0;
const pendingExtras = new Map();
const loadErrors = new Map();
const loadingStages = new Map();
const preferenceWrites = new Map();
let workflowTab='decisions',editingTeam=null;
let teamDraft={name:'',roles:[{name:'',instruction:'',mode:'plan'},{name:'',instruction:'',mode:'review'}]};
const pushLabels={decision:'결정 / 승인',done:'작업 완료',error:'오류',report:'보고서',reminder:'예약 알림',message:'업무 메시지'};
const arrivedQuestions=new Map(),seenQuestions=new Set();
let arrivalInitialized=false,arrivalCard,arrivalTimer,arrivalComposing=false,arrivalQuietUntil=0;
function availableQuestions(){
  if(gate || !key || !data?.connection?.authenticated)return [];
  return (data.approvals||[]).filter(entry=>entry.type==='input' && entry.requestId && !entry.desktopOnly
    && entry.questions?.length && !entry.questions.some(q=>q.isSecret) && session(entry.sessionId));
}
function clearQuestionArrival(){
  clearTimeout(arrivalTimer);arrivalCard?.remove();arrivalCard=undefined;
  arrivedQuestions.clear();seenQuestions.clear();arrivalInitialized=false;arrivalComposing=false;arrivalQuietUntil=0;
}
function reconcileQuestionArrival(){
  const questions=availableQuestions(),ids=new Set(questions.map(entry=>entry.requestId));
  for(const id of arrivedQuestions.keys())if(!ids.has(id))arrivedQuestions.delete(id);
  for(const entry of questions){
    if(!seenQuestions.has(entry.requestId) && arrivalInitialized)arrivedQuestions.set(entry.requestId,{at:Date.now(),sessionId:entry.sessionId});
    seenQuestions.add(entry.requestId);
  }
  while(seenQuestions.size>512)seenQuestions.delete(seenQuestions.values().next().value);
  if(data?.connection?.authenticated)arrivalInitialized=true;
  renderQuestionArrival();
}
function renderQuestionArrival(){
  clearTimeout(arrivalTimer);
  const entry=availableQuestions().find(row=>arrivedQuestions.has(row.requestId));
  if(!entry || arrivalComposing || document.hidden || document.querySelector('dialog[open]')){
    arrivalCard?.remove();arrivalCard=undefined;return;
  }
  if(arrivalCard && arrivalCard.dataset.requestId!==entry.requestId){arrivalCard.remove();arrivalCard=undefined;}
  const wait=Math.max(arrivedQuestions.get(entry.requestId).at+800,arrivalQuietUntil)-Date.now();
  if(wait>0){arrivalTimer=setTimeout(renderQuestionArrival,wait);return;}
  if(arrivalCard?.dataset.requestId===entry.requestId)return;
  arrivalCard?.remove();
  const card=node('aside',undefined,'mobile-notification-card mobile-response-notice'),header=node('div',undefined,'mobile-notification-heading');
  card.dataset.requestId=entry.requestId;card.setAttribute('role','status');card.setAttribute('aria-live','polite');
  header.append(node('small','Flowrium / 응답 요청'));
  const dismiss=action('닫기',()=>{arrivedQuestions.delete(entry.requestId);renderQuestionArrival();},'popup-close-button');dismiss.setAttribute('aria-label','응답 요청 알림 닫기');header.append(dismiss);
  card.append(header,node('strong',QUESTION_DECISION_NOTICE,'mobile-notification-title'));
  const conversation=session(entry.sessionId);
  if(conversation)card.append(node('p',conversation.title,'mobile-notification-summary'));
  card.append(action('대화에서 답하기',()=>{
    const current=availableQuestions().find(row=>row.requestId===entry.requestId);
    if(!current || busy || arrivalComposing)return;
    arrivedQuestions.delete(entry.requestId);renderQuestionArrival();go('chat',current.sessionId);
    requestAnimationFrame(()=>{
      if(gate || route!=='chat' || selectedSession!==current.sessionId)return;
      const target=content.querySelector('[data-input-request="'+CSS.escape(current.requestId)+'"]');
      target?.scrollIntoView({block:'center',behavior:'instant'});
      target?.querySelector('input,select,textarea,button')?.focus({preventScroll:true});
    });
  },'mobile-notification-action'));
  arrivalCard=card;document.body.append(card);
}
document.addEventListener('compositionstart',event=>{
  if(event.target===mobileDraftSurface?.input)return;
  arrivalComposing=true;
  if(event.target instanceof HTMLElement && content.contains(event.target) && event.target.matches('input,textarea,[contenteditable="true"]')){
    composingField=event.target;compositionContext={route,session:selectedSession,epoch:accessEpoch};
  }
  renderQuestionArrival();
},true);
document.addEventListener('compositionend',event=>{
  if(event.target===mobileDraftSurface?.input)return;
  arrivalComposing=false;arrivalQuietUntil=Date.now()+500;renderQuestionArrival();
  if(composingField===event.target)queueMicrotask(()=>{
    if(composingField!==event.target)return;composingField=undefined;compositionContext=undefined;
    if(pendingComposerRender)requestAnimationFrame(()=>{if(pendingComposerRender&&!composingField)render();});
  });
},true);
document.addEventListener('submit',event=>{
  if(composingField?.isConnected && event.target instanceof HTMLFormElement && event.target.contains(composingField)){
    event.preventDefault();event.stopImmediatePropagation();
  }
},true);
function notificationPreview(source){
  let fence=false;const lines=[];
  for(const line of String(source||'').split(/\r?\n/)){
    if(/^\s*(?:```|~~~)/.test(line)){fence=!fence;continue;}
    if(fence || /^\s*(?:<|\{|\[|:codex-file-citation)/.test(line))continue;
    const text=line.replace(/^\s{0,3}#{1,6}\s+/,'').replace(/\*\*|__/g,'').trim();
    if(text)lines.push(text);
    if(lines.length===3)break;
  }
  return lines.join('\n')||'자세한 결과는 대화에서 확인해 주세요.';
}

const node = (tag, text, className) => {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
};
const action = (text, callback, className) => {
  const button = node("button", text, className);
  button.type = "button";
  button.addEventListener("click", callback);
  return button;
};
function loadingRegion(name, layout = 'rows') {
  const error = loadErrors.get(name);
  if (error) return node('p', error, 'hint');
  return createMobileLoading(name, layout, loadingStages.get(name));
}
function beginLoading(name, detail = '데스크톱에 자료를 요청하는 중', total = 2) {
  const progress = {value:0,total,detail};
  loadingStages.set(name,progress);
  const current = () => loadingStages.get(name) === progress;
  const update = () => {
    for (const region of content.querySelectorAll('.mobile-loading[data-loading-name="'+CSS.escape(name)+'"]'))
      updateMobileLoading(region,progress);
  };
  const discard = () => { if (current()) loadingStages.delete(name); };
  const advance = description => {
    if (!current() || progress.value >= total) return;
    progress.value++;
    progress.detail = description;
    update();
  };
  update();
  return {
    advance,
    received:() => advance('받은 자료를 읽는 중'),
    finish() {
      if (!current()) return;
      progress.value = total;
      progress.detail = '화면에 표시하는 중';
      update();
      discard();
    },
    discard,
  };
}
let connectingLoad;
const connectionScreen = () => route === 'settings' ? ['설정','settings'] : ['대시보드','dashboard'];
let noticeExitTimer;
const hideNotice = () => {
  clearTimeout(errorTimer);
  clearTimeout(noticeExitTimer);
  if (notice.hidden) return;
  notice.dataset.phase = "exit";
  noticeExitTimer = setTimeout(() => { notice.hidden = true; }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 240);
};
const showNotice = (message, tone = "info") => {
  notice.dataset.tone = tone;
  notice.setAttribute("role", tone === "error" ? "alert" : "status");
  clearTimeout(errorTimer);
  clearTimeout(noticeExitTimer);
  notice.textContent = message;
  notice.hidden = false;
  notice.dataset.phase = "enter";
  errorTimer = setTimeout(hideNotice, 5000);
};
const submissionReceipts=new Map();
const textUploads=new Map();
function longSubmission(sessionId,text){
  if(text.length<=maxChatInput)return {};
  const prior=submissionReceipts.get(sessionId);
  if(prior?.text===text)return {submissionId:prior.id};
  if(prior?.chunked)discardUpload(sessionId,prior.id,key);
  const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  const id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');submissionReceipts.set(sessionId,{id,text});
  return {submissionId:id};
}
function clearSentDraft(id,sent,files){
  const draftId='chat/'+id;
  if(drafts.get(draftId)===sent){drafts.delete(draftId);draftPages.delete(draftId);}
  const ids=new Set(files.map(file=>file.id));
  const remaining=(attachedDrafts.get(id)||[]).filter(file=>!ids.has(file.id));
  if(remaining.length)attachedDrafts.set(id,remaining);else attachedDrafts.delete(id);
  const receipt=submissionReceipts.get(id);
  if(receipt?.text===sent){if(receipt.chunked)discardUpload(id,receipt.id,key);submissionReceipts.delete(id);}
}
const ownSessions = () =>
  (data?.sessions ?? []).filter((s) => s.projectId === selectedProject);
const project = (id) => data?.projects.find((p) => p.id === id);
const session = (id) => data?.sessions.find((s) => s.id === id);
const date = (text) =>
  text
    ? new Date(text).toLocaleString("ko-KR", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
const running = (id) => (data?.running ?? []).includes(id);
const label = (name, field) => {
  const box = node("label", name);
  field.setAttribute("aria-label", name);
  if (field instanceof HTMLInputElement && field.type === "checkbox") {
    const control = node("span", undefined, "ui-checkbox-control");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 20 20"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("focusable", "false");
    const rect = document.createElementNS(svg.namespaceURI, "rect");
    for (const [key, value] of Object.entries({x:1,y:1,width:18,height:18,rx:5})) rect.setAttribute(key, String(value));
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", "M5 10.2 8.3 13.4 15 6.8"); path.setAttribute("pathLength", "1");
    svg.append(rect, path); control.append(field, svg); box.append(control);
  } else box.append(field);
  return box;
};
function select(options, initial) {
  const element = node("select");
  for (const [value, title] of options) {
    const option = node("option", title);
    option.value = value;
    element.append(option);
  }
  element.value = initial;
  return element;
}
function row(title, description, callback, badge) {
  const item = action("", callback, "row");
  const text = node("span");
  text.append(node("strong", title));
  if (description) text.append(node("small", description));
  item.append(text);
  if (badge) item.append(node("i", badge));
  return item;
}
function compactRefresh(name, refresh) {
  const button=action('',async()=>{
    button.disabled=true;
    button.setAttribute('aria-busy','true');
    try { await refresh(); }
    finally { button.disabled=false;button.removeAttribute('aria-busy'); }
  },'mobile-compact-refresh');
  button.setAttribute('aria-label',name);
  button.title=name;
  return button;
}
async function request(path, body, timeout = 18000, onResponse) {
  const headers = { Authorization: "Bearer " + key };
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    headers,
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(timeout),
  });
  if (response.ok) onResponse?.();
  const value = await response.json();
  if (!response.ok) {
    const error = new Error(value.error || "연결 상태를 확인해 주세요.");
    error.status = response.status;
    error.gate =
      response.status === 401
        ? "expired"
        : response.status === 403 && value.locked
          ? "locked"
          : "";
    throw error;
  }
  return value;
}
const call = (method, ...args) => callWithLoading(undefined,method,...args);
const callWithLoading = (loading, method, ...args) =>
  request("/api/mobile/call", { method, args }, undefined, loading?.received).then(r => r.result);
let dashboardFacts, dashboardFetched=0, dashboardRequest;
async function loadDashboard(retry=false){
  const visible=()=>route==='projects'||route==='project';
  if(!visible() || gate || !data || dashboardRequest || (!retry && Date.now()-dashboardFetched<15000))return;
  const epoch=accessEpoch;
  const loading = !dashboardFacts ? beginLoading('오늘 할 일') : undefined;
  if(retry && loadErrors.delete('오늘 할 일')) render();
  const work=request('/api/mobile/dashboard',undefined,undefined,loading?.received);dashboardRequest=work;
  try {
    const facts=await work;
    if(accessEpoch!==epoch)return;
    const changed=loadErrors.delete('오늘 할 일') || JSON.stringify(facts)!==JSON.stringify(dashboardFacts);
    dashboardFacts=facts;
    loading?.finish();
    if(changed && visible())render();
  } catch(error){
    if(epoch!==accessEpoch)return;
    if(error.gate)clearPrivateState(error.gate);
    else if(!dashboardFacts){
      loadErrors.set('오늘 할 일','오늘 할 일을 불러오지 못했습니다.');
      if(visible())render();
    }
  }
  finally{loading?.discard();if(dashboardRequest===work){dashboardRequest=undefined;dashboardFetched=Date.now();}}
}
function applyAppearance(settings={}) {
  const html=document.documentElement, dark=settings.theme==='dark';
  html.dataset.theme=dark?'dark':'light';
  html.dataset.accent=['blue','green','purple'].includes(settings.accentColor)?settings.accentColor:'blue';
  document.querySelector('meta[name="theme-color"]').content=dark?'#18212b':'#ffffff';
}
function clearPrivateState(nextGate) {
  clearQuestionArrival();
  shownFolderGuides.clear();
  if(nextGate==='expired'){clearProgressChoices();applyAppearance();}

  document.querySelector('dialog.citation-zoom[open]')?.close();
  for(const flight of textUploads.values())flight.abort.abort();
  textUploads.clear();
  submissionReceipts.clear();
  resetUpdate();
  connection.removeAttribute('data-connected');
  loadErrors.clear();
  loadingStages.clear();
  connectingLoad=undefined;
  pendingExtras.clear();
  dashboardFacts=undefined;dashboardRequest=undefined;dashboardFetched=0;
  accessEpoch++;
  resetHistory();
  gate = nextGate;
  data = undefined;
  teamBoard = files = preview = undefined;
  assetRequest++;
  signature = "";
  drafts.clear();
  draftPages.clear();
  questionDrafts.clear();
  selectedProposals.clear();
  attachedDrafts.clear();missingCitations.clear();attachmentPreviews.clear();attachmentFlights.clear();queueItems=[];workflowData=mobileSettings=usageData=pushData=undefined;chatCatalog=chatModelRequest=undefined;chatCatalogChecked=0;extrasEpoch++;
  for (const write of preferenceWrites.values()) clearTimeout(write.timer);
  preferenceWrites.clear();
  selectedSession = selectedProject = "";
  statusFilter = "running";
  conversationFilters = { projectOnly:false, projectId:'', state:'', query:'' };
  conversationProviderChoice = undefined;
  chatOriginStatus = "";
  route = "projects";
  routePositions.clear();
  recentRoutes.length = 0;
  browserRoutes.splice(0, browserRoutes.length, routeEntry());
  routeIndex = 0;
  history.replaceState({flowriumIndex:0},'');
  clearTimeout(errorTimer);
  clearTimeout(noticeExitTimer);
  notice.hidden = true;
  notice.textContent = '';
  if (gate === "expired") {
    key = null;
    try {
      sessionStorage.removeItem(keyStorage);
      localStorage.removeItem(rememberedKeyStorage);localStorage.removeItem(rememberFlag);rememberDevice=false;
    } catch {}
  }
  render();
}
function updateMobileAnswerProgress(element, progress) {
  if (!element || !progress || !Number.isFinite(progress.percent)) return;
  const label=progress.writing?'답변 작성 중':progress.paused?'확인 대기':'예상 진행률';
  element.textContent=`${label} (${progress.percent.toFixed(1)}%)${progress.estimate?` / ${progress.estimate}`:''}`;
}
async function poll() {
  if (polling || !key || document.hidden) return;
  polling = true;
  const epoch = accessEpoch;
  const loading = !data && !gate ? connectingLoad : undefined;
  try {
    const next = await request("/api/mobile/state",undefined,undefined,loading?.received);
    if (epoch !== accessEpoch) return;
    next.approvals = (next.approvals || []).filter(
      (event) =>
        (event.type === "approval" || event.type === "input") &&
        event.requestId,
    );
    const openQuestions = new Set(
      next.approvals
        .filter((e) => e.type === "input" && !e.desktopOnly)
        .map((e) => e.requestId),
    );
    for (const id of questionDrafts.keys())
      if (!openQuestions.has(id)) questionDrafts.delete(id);
    const fresh = JSON.stringify(next,(field,value)=>field==='answerProgress'&&value?{...value,percent:undefined,estimate:undefined}:value);
    const changed = gate || fresh !== signature;
    if (Boolean(next.settings?.claudeEnabled) !== Boolean(data?.settings?.claudeEnabled)) {
      chatCatalog=mobileSettings=undefined;
      chatCatalogChecked=0;
    }
    data = next;
    applyAppearance(next.settings);
    signature = fresh;
    gate = "";
    reconcileQuestionArrival();
    connection.toggleAttribute('data-connected', Boolean(data.connection?.authenticated));
    connection.textContent = data.connection?.authenticated
      ? "데스크톱 연결됨"
      : "계정 연결 필요";
    loading?.finish();
    if (changed) render();
    if(route==='projects'||route==='project') void loadDashboard();
    if (["assistant","settings"].includes(route)) void loadExtras(false);
    if (route === "chat") {
      void loadChatModels();
      void loadQueue();
      const current = session(selectedSession);
      if (!changed) updateMobileAnswerProgress(content.querySelector('.mobile-chat-answer-progress'),current?.answerProgress);
      if (!current) go("projects");
      else if (!historyError && !historyIsCurrent(current,historyPage))
        void loadMessages();
    }
    if (route === "project" && detailTab === "team" && !busy)
      await loadAssets(false);
  } catch (error) {
    if (error.gate) clearPrivateState(error.gate);
    else {
      connection.textContent = "연결 재시도 중";
      connection.removeAttribute('data-connected');
      if (!data) {
        gate = "offline";
        render();
      }
    }
  } finally {
    loading?.discard();
    if (connectingLoad === loading) connectingLoad=undefined;
    polling = false;
  }
}
async function run(callback, modelSessionId) {
  if (busy) return;
  busy = true;
  savingChatModelFor = modelSessionId;
  render();
  try {
    await callback();
    await poll();
  } catch (error) {
    if (error.gate) clearPrivateState(error.gate);
    else showNotice(error.message, "error");
  } finally {
    busy = false;
    savingChatModelFor = undefined;
    render();
  }
}
const routePositions = new Map(), recentRoutes=[],browserRoutes=[];
let routeIndex=0;
history.scrollRestoration='manual';
history.replaceState({flowriumIndex:0},'');
browserRoutes.push(routeEntry());
addEventListener('popstate',event=>{
  const index=event.state?.flowriumIndex,entry=browserRoutes[index];
  if(!entry || !data || gate || !Number.isInteger(index))return;
  const back=index<routeIndex;
  if(back)recentRoutes.splice(Math.max(0,recentRoutes.length-(routeIndex-index)));
  go(entry.view,entry.id,{back,tab:entry.tab,historyIndex:index});
});
function routeEntry() {
  return {view:route,id:route==='project'||route==='new'?selectedProject:route==='chat'?selectedSession:route==='status'?statusFilter:'',tab:detailTab};
}
const routeKey = entry => entry.view+'|'+(entry.id||'');
function goBack(fallback,id) {
  const entry=recentRoutes.pop();
  if(entry){
    if(routeIndex>0 && routeKey(browserRoutes[routeIndex-1])===routeKey(entry)){recentRoutes.push(entry);history.back();return;}
    go(entry.view,entry.id,{back:true,tab:entry.tab});
  }
  else go(fallback,id,{back:true});
}
function go(view, id, options={}) {
  const previous=routeEntry(),focus=document.activeElement?.closest('.row');
  browserRoutes[routeIndex]=previous;
  routePositions.set(routeKey(previous),{y:scrollY,row:focus?[...content.querySelectorAll('.row')].indexOf(focus):-1});
  const detailRoute=['chat','project','new','status','conversations'].includes(view);
  if(detailRoute && !options.replace && !options.back && routeKey(previous)!==routeKey({view,id}))recentRoutes.push(previous);
  else if(!options.back && !detailRoute)recentRoutes.length=0;
  if(recentRoutes.length>35)recentRoutes.shift();

  assetRequest++;
  if(view==='chat')chatOriginStatus=route==='status'?statusFilter:'';
  const previousRoute=route,previousSession=selectedSession;
  if (previousRoute==='assistant' && view!=='assistant') selectedProposals.clear();
  route = view;
  if(view==='status') statusFilter=id;
  resetHistory();
  preview = undefined;
  hideNotice();
  if (view === "project") {
    selectedProject = id;
    detailTab = options.tab || "work";
    teamBoard = files = undefined;
    loadErrors.delete('팀'); loadErrors.delete('문서');
  }
  if (view === 'new' && id && project(id)) selectedProject=id;
  if (view === "chat") {
    selectedSession = id;
    queueItems=[];
    selectedProject = session(id)?.projectId || selectedProject;
  }
  if(Number.isInteger(options.historyIndex))routeIndex=options.historyIndex;
  else if(routeKey(previous)!==routeKey(routeEntry())){
    if(!options.replace)routeIndex++;
    browserRoutes.splice(routeIndex);
    history[options.replace?'replaceState':'pushState']({flowriumIndex:routeIndex},'');
  }
  browserRoutes[routeIndex]=routeEntry();
  render();
  if(['project','new','chat'].includes(view)) {
    const id=view==='chat'?session(selectedSession)?.projectId:selectedProject;
    if(id && project(id)?.trustedForFileAccess===false && !shownFolderGuides.has(id) && openFolderGuide(id))shownFolderGuides.add(id);
  }
  if(view==='project'){
    void loadDashboard();
    if(detailTab!=='work'||project(id)?.trustedForFileAccess===true)void loadAssets(false);
  }
  const restored=options.back && routePositions.get(routeKey(routeEntry()));
  window.scrollTo({top:restored?.y||0,behavior:'instant'});
  if(restored?.row>=0)content.querySelectorAll('.row')[restored.row]?.focus({preventScroll:true});
  if(previousRoute!==view || view==='chat' && previousSession!==id){
    content.getAnimations().forEach(animation=>animation.cancel());
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches) content.animate([{opacity:.55,transform:'translateY(5px)'},{opacity:1,transform:'none'}],
      {duration:240,easing:'cubic-bezier(.16,1,.3,1)'});
  }
  if (view === "chat") {void loadMessages();void loadQueue();void loadChatModels();}
  if (view === "projects") void loadDashboard();
  if (["assistant","settings"].includes(view)) void loadExtras();
}
async function loadMessages(older = false) {
  if (gate || route !== "chat") return;
  if (historyBusy) {
    if (older && !historyLoadingOlder && historyPage?.before) historyOlderQueued = true;
    return;
  }
  const id = selectedSession,
    epoch = historyEpoch,
    previous = historyPage;
  if (older && !previous?.before) return;
  historyBusy = true;
  historyLoadingOlder = older;
  historyError = "";
  historyErrorOlder = false;
  const loading = !older && !previous ? beginLoading('최근 메시지') : undefined;
  render();
  const query = new URLSearchParams({ limit: "50", progress: "1" });
  if (older) query.set("before", previous.before);
  let refresh = false;
  try {
    const page = await request(
      "/api/mobile/sessions/" + encodeURIComponent(id) + "?" + query.toString(),
      undefined,undefined,loading?.received,
    );
    if (
      historyEpoch !== epoch ||
      route !== "chat" ||
      gate ||
      selectedSession !== id
    )
      return;
    if (older) {
      historyPage = {
        ...previous,
        before: page.before,
        start: page.start,
        messages: [...page.messages, ...previous.messages],
      };
    } else {
      const shared = previous?.messages.find((m) => m.index >= page.start);
      const connected =
        previous &&
        page.total >= previous.total &&
        previous.start < page.start &&
        page.start <= previous.end &&
        shared &&
        page.messages.some(
          (m) => m.index === shared.index && m.id === shared.id,
        );
      historyPage = connected
        ? {
            ...page,
            start: previous.start,
            before: previous.before,
            messages: [
              ...previous.messages.filter((m) => m.index < page.start),
              ...page.messages,
            ],
          }
        : page;
    }
    loading?.finish();
  } catch (error) {
    if (epoch !== historyEpoch) return;
    if (error.gate) {
      clearPrivateState(error.gate);
      return;
    }
    if (error.status === 409 && older) {
      historyPage = undefined;
      refresh = true;
    } else {
      historyError = error.message;
      historyErrorOlder = older;
    }
  } finally {
    loading?.discard();
    if (epoch === historyEpoch) {
      const loadQueuedOlder = historyOlderQueued;
      historyBusy = historyLoadingOlder = historyOlderQueued = false;
      render();
      if (!previous && historyPage?.messages.length && !historyError) {
        window.scrollTo({top:document.scrollingElement.scrollHeight,behavior:'instant'});
        historyScrollTop = window.scrollY;
      }
      if (refresh) void loadMessages();
      else if (historyPage?.before && !historyError && nearHistoryStart()
        && (loadQueuedOlder || older || document.scrollingElement.scrollHeight-innerHeight<96)) void loadMessages(true);
    }
  }
}
async function loadAssets(announce = true) {
  if (!announce && pendingAssetRequest === assetRequest) return;
  const id = ++assetRequest,
    tab = detailTab, label = tab === 'team' ? '팀' : '문서';
  pendingAssetRequest = id;
  const loading = (tab === 'team' ? !teamBoard : tab === 'files' && !files) ? beginLoading(label) : undefined;
  if (announce && loadErrors.delete(label)) render();
  try {
    if (tab === "team") {
      const result = await callWithLoading(loading,"readTeams", selectedProject);
      if (
        id !== assetRequest ||
        JSON.stringify(result) === JSON.stringify(teamBoard)
      )
        return;
      teamBoard = result;
    } else if (tab === 'files'||tab === 'work') {
      const result = await callWithLoading(loading,"readWorkbench", selectedProject);
      if (id !== assetRequest) return;
      files = result;
    }
    loadErrors.delete(label);
    loading?.finish();
    render();
  } catch (error) {
    if (id !== assetRequest) return;
    if (error.gate) clearPrivateState(error.gate);
    else if (tab === 'team' ? !teamBoard : !files) {
      loadErrors.set(label, label + ' 정보를 불러오지 못했습니다.');
      render();
    } else if (announce) showNotice(error.message, "error");
  } finally {
    loading?.discard();
    if(pendingAssetRequest===id)pendingAssetRequest=undefined;
  }
}
function openTab(tab) {
  assetRequest++;
  detailTab = tab;
  preview = undefined;
  render();
  if (tab === 'team'||tab === 'files'||(!files&&project(selectedProject)?.trustedForFileAccess===true))void loadAssets();
}
function sessionRow(s) {
  return row(
    s.title,
    [project(s.projectId)?.name,kinds[s.workflow?.kind] || "대화", date(s.updatedAt)].filter(Boolean).join(" / "),
    () => go("chat", s.id),
    executionNames[s.executionState],
  );
}
function conversationListPage(root) {
  const section=node('section',undefined,'mobile-conversation-list');
  const projects=data.projects||[];
  const target=projects.find(p=>p.id===conversationFilters.projectId)||projects.find(p=>p.id===selectedProject)||projects[0];
  const heading=node('header',undefined,'mobile-conversation-list-heading');
  const back=action('홈',()=>goBack('projects'),'mobile-conversation-back');
  back.setAttribute('aria-label','대화함에서 뒤로');
  heading.append(back,node('h1','대화'));
  if (conversationFilters.projectOnly&&target)
    heading.append(emphasizeAction(action('새 대화',()=>go('new',target.id),'main-action mobile-conversation-create'),'plus'));
  section.append(heading);
  const provider=appendConversationProviderFilter(section);
  const scope=node('div',undefined,'tabs mobile-conversation-scope');
  scope.setAttribute('role','group');scope.setAttribute('aria-label','대화 범위');
  for(const [projectOnly,title] of [[false,'전체'],[true,'프로젝트']]) {
    const tab=action(title,()=>{conversationFilters.projectOnly=projectOnly;conversationFilters.state='';render();});
    tab.setAttribute('aria-pressed',String(projectOnly===conversationFilters.projectOnly));
    if(projectOnly===conversationFilters.projectOnly)tab.setAttribute('aria-current','page');
    scope.append(tab);
  }
  section.append(scope);
  const controls=node('div',undefined,'mobile-conversation-controls');
  if(conversationFilters.projectOnly) {
    const projectPicker=select(projects.length?projects.map(p=>[p.id,p.name]):[['','프로젝트 없음']],target?.id||'');
    projectPicker.disabled=!projects.length;
    projectPicker.addEventListener('change',()=>{conversationFilters.projectId=projectPicker.value;render();});
    controls.append(label('프로젝트',projectPicker));
  }
  const search=node('input');
  search.type='search';search.placeholder='대화 검색';search.value=conversationFilters.query;
  search.dataset.field='mobile-conversation-search';search.setAttribute('aria-label','대화 검색');
  controls.append(search);
  section.append(controls);
  const sessions=data.sessions.filter(s=>!s.scope&&(!provider||sessionProvider(s)===provider)&&
    (!conversationFilters.projectOnly||s.projectId===target?.id))
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  const states=node('div',undefined,'mobile-conversation-states');states.setAttribute('role','group');states.setAttribute('aria-label','대화 진행 상태');
  for(const [state,title] of Object.entries(executionNames)) {
    const count=sessions.filter(s=>s.executionState===state).length;
    const button=action('',()=>{conversationFilters.state=conversationFilters.state===state?'':state;render();});
    button.dataset.state=state;
    button.setAttribute('aria-pressed',String(conversationFilters.state===state));
    button.append(node('span',title),node('strong',String(count)));
    states.append(button);
  }
  section.append(states);
  const entries=node('div',undefined,'mobile-conversation-entries');entries.setAttribute('aria-label','대화 목록');
  function redraw() {
    const query=conversationFilters.query.trim().toLocaleLowerCase();
    const list=sessions.filter(s=>(!conversationFilters.state||s.executionState===conversationFilters.state)&&
      (!query||[s.title,project(s.projectId)?.name].some(name=>name?.toLocaleLowerCase().includes(query))));
    entries.replaceChildren(list.length?sessionList(list):node('p',query||conversationFilters.state?'조건에 맞는 대화가 없습니다.':'아직 대화가 없습니다.','hint'));
  }
  search.addEventListener('input',()=>{conversationFilters.query=search.value;redraw();});
  redraw();section.append(entries);
  root.append(section);
}
function inputCard(entry) {
  const card = node("section", undefined, "box mobile-question");
  card.dataset.inputRequest=entry.requestId;
  card.setAttribute("aria-label", "추가 질문");
  card.append(
    node("h2", "추가 질문"),
    node("p", session(entry.sessionId)?.title || "실행 중인 대화", "hint"),
  );
  if (entry.desktopOnly || !entry.questions?.length) {
    card.append(
      node(
        "p",
        "이 질문은 데스크톱 Flowrium에서 확인하고 답해 주세요.",
        "body",
      ),
    );
    return card;
  }
  if (entry.isBlocking)
    card.append(node("p", "답변을 보내면 작업이 이어집니다.", "hint"));
  let fields = questionDrafts.get(entry.requestId);
  if (!fields) {
    fields = new Map();
    questionDrafts.set(entry.requestId, fields);
  }
  const form = node("form");
  for (const q of entry.questions) {
    const fieldset = node("fieldset");
    fieldset.append(node("legend", q.header || "질문"));
    const draft = fields.get(q.id) || { selection: "", text: "" };
    fields.set(q.id, draft);
    const options = q.options || [];
    if (options.length) {
      const choices = [
        ["", "보기 선택"],
        ...options.map((o, i) => [String(i), o.label]),
      ];
      if (q.isOther) choices.push(["other", "직접 입력"]);
      const picker = select(choices, draft.selection);
      picker.required = true;
      picker.disabled = busy;
      picker.dataset.field = JSON.stringify([entry.requestId, q.id, "choice"]);
      picker.addEventListener("change", () => {
        draft.selection = picker.value;
        render();
      });
      fieldset.append(label(q.question, picker));
      const chosen =
        draft.selection !== "" &&
        draft.selection !== "other" &&
        options[Number(draft.selection)];
      if (chosen?.description)
        fieldset.append(node("p", chosen.description, "hint"));
    }
    if (!options.length || draft.selection === "other") {
      const text = node("textarea");
      text.maxLength = 16000;
      text.required = true;
      text.disabled = busy;
      text.value = draft.text;
      text.dataset.field = JSON.stringify([entry.requestId, q.id, "text"]);
      text.addEventListener("input", () => {
        draft.text = text.value;
      });
      fieldset.append(
        label(options.length ? q.question + " / 직접 입력" : q.question, text),
      );
    }
    form.append(fieldset);
  }
  const submit = node("button", "질문 답변 보내기", "main-action");
  submit.type = "submit";
  submit.disabled = busy;
  form.append(submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const answers = [];
    for (const q of entry.questions) {
      const draft = fields.get(q.id),
        options = q.options || [];
      const answer =
        options.length && draft.selection !== "other"
          ? options[Number(draft.selection)]?.label
          : draft.text.trim();
      if (!answer || (options.length && draft.selection === "")) {
        showNotice("각 질문에 답해 주세요.", "error");
        return;
      }
      answers.push([q.id, { answers: [answer] }]);
    }
    const epoch = accessEpoch;
    void run(async () => {
      try {
        await call("answerInput", {
          requestId: entry.requestId,
          answers: Object.fromEntries(answers),
        });
        if (epoch === accessEpoch && data) {
          data.approvals = data.approvals.filter(
            (e) => e.requestId !== entry.requestId,
          );
          showNotice("질문에 답했습니다.");
        }
      } finally {
        questionDrafts.delete(entry.requestId);
      }
    });
  });
  card.append(form);
  return card;
}
function approvals(list, root) {
  if (!list.length)
    root.append(node("p", "대기 중인 승인 요청이 없습니다.", "hint"));
  for (const entry of list) {
    if (entry.type === "input") {
      root.append(inputCard(entry));
      continue;
    }
    const card = node("section", undefined, "box");
    card.append(
      node("h2", session(entry.sessionId)?.title || "작업 승인 요청"),
      node("p", entry.details || entry.method || "작업 실행 요청", "body"),
    );
    const buttons = node("div", undefined, "actions mobile-approval-actions");
    for (const [title, decision, icon] of [
      ["작업 승인", "accept", "circle"],
      ["거절", "decline", "x"],
    ]) {
      const b = action(title, () =>
        run(async () => {
          await call("approval", { requestId: entry.requestId, decision });
          data.approvals = data.approvals.filter(
            (a) => a.requestId !== entry.requestId,
          );
          showNotice(decision === "accept" ? "승인했습니다." : "거절했습니다.");
        }),
      );
      b.dataset.decision = decision;
      b.disabled = busy;
      buttons.append(emphasizeAction(b, icon));
    }
    card.append(buttons);
    root.append(card);
  }
}
function projects(root) {
  const today = new Date();
  const dayFormat=new Intl.DateTimeFormat('sv-SE');
  const header = node('header', undefined, 'page-heading');
  const heading = node('div');
  const calendar = node('time', new Intl.DateTimeFormat('ko-KR', {month:'long',day:'numeric',weekday:'short'}).format(today));
  calendar.dateTime=dayFormat.format(today);
  heading.append(calendar,node('h1','대시보드'));
  const refresh=compactRefresh('새로고침',()=>Promise.all([poll(),loadDashboard(true)]));
  header.append(heading,refresh);
  const overview = node('section', undefined, 'workspace-overview');
  const {due=[],goals=[],phases={},projects:projectDetails={}}=dashboardFacts||{};
  const activeProjects=data.projects.filter(p=>!projectDetails[p.id]?.archived);
  const activeIds=new Set(activeProjects.map(p=>p.id));
  const work=data.sessions.filter(s=>!s.scope);
  const progress=work.filter(s=>s.workflow?.status!=='done'&&activeIds.has(s.projectId));
  const completed=work.filter(s=>s.workflow?.status==='done');
  const summary=node('div',undefined,'mobile-portfolio-summary');
  summary.setAttribute('role','group');summary.setAttribute('aria-label','프로젝트 업무 요약');
  for(const [icon,title,count] of [['folder','진행 프로젝트',activeProjects.length],['tasks','진행 중인 업무',progress.length],['check','완료한 업무',completed.length]]){
    const metric=node('div');metric.dataset.icon=icon;
    metric.append(node('span',title),node('strong',String(count)));summary.append(metric);
  }
  overview.append(header,summary);
  const status=node('section',undefined,'mobile-execution');
  status.setAttribute('aria-label','프로젝트 대화 진행 상태');
  const sessionsByProject = new Map(), counts = {running:0,waiting:0,decision:0};
  for(const session of data.sessions) {
    if(Object.hasOwn(counts,session.executionState)) counts[session.executionState]++;
    const sessions = sessionsByProject.get(session.projectId);
    if(sessions) sessions.push(session);
    else sessionsByProject.set(session.projectId,[session]);
  }
  for(const [key,name] of Object.entries(executionNames)){
    const count=counts[key];
    const button=action('',()=>go('status',key));
    button.dataset.state=key;button.setAttribute('aria-label',name+' 대화 '+count+'개');
    button.append(node('span',name),node('strong',String(count)));status.append(button);
  }
  overview.append(status);
  root.append(overview);
  const tasks=node('section',undefined,'mobile-today mobile-dashboard-panel'),todo=progress
    .filter(s=>s.workflow)
    .sort((a,b)=>Number(b.executionState==='decision')-Number(a.executionState==='decision')||b.updatedAt.localeCompare(a.updatedAt));
  const tasksHeading=node('header',undefined,'list-heading');
  const taskDate=node('time',calendar.dateTime);taskDate.dateTime=calendar.dateTime;
  tasksHeading.append(node('h2','오늘 할 일'),taskDate);
  tasks.setAttribute('aria-label','오늘 할 일');
  tasks.append(tasksHeading);
  for(const item of due.slice(0,3))if(project(item.projectId))tasks.append(row(project(item.projectId).name,projectDetails[item.projectId]?.goal||item.due,()=>go('project',item.projectId),item.due===dashboardFacts.today?'오늘 기한':'기한 경과'));
  for(const item of goals.slice(0,5))if(project(item.projectId))tasks.append(row(item.text,project(item.projectId).name,()=>go('project',item.projectId),item.target!=null?(item.current||0)+' / '+item.target:'목표'));
  for(const s of todo.slice(0,3))tasks.append(row(s.workflow.nextTask||s.title,project(s.projectId)?.name,()=>go('chat',s.id),executionNames[s.executionState]));
  if(!dashboardFacts){
    tasks.append(loadingRegion('오늘 할 일'));
    if(loadErrors.has('오늘 할 일'))tasks.append(action('오늘 할 일 다시 불러오기',()=>loadDashboard(true)));
  }else if(!todo.length && !due.length && !goals.length)tasks.append(node('p','진행할 업무가 없습니다.','hint'));
  const projectList = node('section', undefined, 'mobile-list-panel mobile-dashboard-panel mobile-project-list');
  projectList.setAttribute('aria-label','프로젝트 현황');
  const projectsHeading=node('header',undefined,'list-heading');
  projectsHeading.append(node('h2','프로젝트 현황'),node('small',data.projects.length+'개'));
  const search=bindDraft(node('input'),'dashboard/project-search','');
  search.type='search';search.placeholder='이름, 담당자, 목표 검색';
  const searchField=label('프로젝트 검색',search);searchField.className='mobile-project-search';
  searchField.firstChild.remove();
  const cards=node('div',undefined,'mobile-project-cards');
  projectList.append(projectsHeading,searchField,cards);
  root.append(projectList);
  work.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  const recent=node('section',undefined,'mobile-list-panel mobile-dashboard-panel mobile-recent');
  recent.setAttribute('aria-label','최근 업무');
  const recentHeading=node('header',undefined,'list-heading');
  recentHeading.append(node('h2','최근 업무'));
  function filterProjects() {
    const query=search.value.trim().toLocaleLowerCase('ko');
    const matches=name=>!query||name?.toLocaleLowerCase('ko').includes(query);
    const shown=data.projects.filter(p=>{
      const info=projectDetails[p.id];
      return [p.name,info?.owner,info?.goal,info?.category].some(matches);
    });
    cards.replaceChildren(...shown.map(p=>dashboardProjectCard(p,projectDetails[p.id],sessionsByProject.get(p.id)||[])));
    if(!shown.length)cards.append(node('p',query?'조건에 맞는 프로젝트가 없습니다.':'데스크톱의 프로젝트 추가에서 작업할 폴더를 지정하세요.','hint'));
    const projectIds=new Set(shown.map(p=>p.id));
    const recentSessions=work.filter(s=>matches(s.title)||projectIds.has(s.projectId)).slice(0,4);
    recent.replaceChildren(recentHeading);
    for(const s of recentSessions){
      const entry=row(s.title,[project(s.projectId)?.name,kinds[s.workflow?.kind]||'대화'].filter(Boolean).join(' / '),()=>go('chat',s.id));
      const time=node('time',s.updatedAt?dayFormat.format(new Date(s.updatedAt)):undefined);time.dateTime=s.updatedAt;
      entry.append(time);recent.append(entry);
    }
    if(!recentSessions.length)recent.append(node('p','표시할 최근 업무가 없습니다.','hint'));
  }
  search.addEventListener('input',event=>{if(!event.isComposing)filterProjects();});
  search.addEventListener('compositionend',filterProjects);
  filterProjects();
  root.append(recent,tasks,activityChart(phases));
}
function dashboardProjectCard(project,info,sessions) {
  const state=['decision','running','waiting'].find(key=>sessions.some(s=>s.executionState===key));
  const card=action('',()=>go('project',project.id),'row mobile-project-card');
  applyProjectColor(card,info);
  const top=node('span',undefined,'mobile-project-card-top');
  const icon=node('span',undefined,'mobile-project-category-icon');icon.setAttribute('aria-hidden','true');
  top.append(icon,node('small',info?.category||'미분류','mobile-project-category'),node('small',info?.phase||'진행','mobile-project-phase'));
  const title=node('span',undefined,'mobile-project-card-title');
  const foot=node('span',undefined,'mobile-project-card-foot');
  foot.append(node('small','업무 '+sessions.length+'개'));
  if(state)foot.append(node('i',executionNames[state]));
  title.append(node('strong',project.name),foot);
  card.append(top,title);
  const description=info?.goal||info?.owner;
  if(description)card.append(node('small',description,'mobile-project-card-goal'));
  return card;
}
function applyProjectColor(element,info){
  const key=categoryKey(info?.category),hex=categoryColor(key,info?.categoryHex);
  if(hex){
    element.dataset.projectCategory=info?.categoryHex?'custom':'automatic';
    element.style.setProperty('--mobile-project-color',hex);
    element.style.setProperty('--mobile-project-ink',categoryInk(hex));
  }else if(key==='개인'||key==='업무')element.dataset.projectCategory=key==='개인'?'personal':'work';
}
function activityChart(phases){
  const chart=node('section',undefined,'activity-chart mobile-dashboard-panel'), days=[];
  for(let offset=6;offset>=0;offset--){
    const day=new Date();day.setHours(0,0,0,0);day.setDate(day.getDate()-offset);
    const next=new Date(day);next.setDate(next.getDate()+1);
    const during=value=>value&&Date.parse(value)>=day.getTime()&&Date.parse(value)<next.getTime();
    days.push({day,started:data.sessions.filter(s=>during(s.createdAt)).length,done:data.sessions.filter(s=>during(s.workflow?.completedAt)).length});
  }
  chart.append(node('h2','최근 7일 업무 흐름'));
  const bars=node('ol'),peak=Math.max(1,...days.flatMap(d=>[d.started,d.done]));
  for(const {day,started,done} of days){
    const label=day.toLocaleDateString('ko-KR',{month:'numeric',day:'numeric'});
    const cell=node('li'),pair=node('div',undefined,'bars');
    cell.setAttribute('aria-label',label+' 시작 '+started+'개 / 완료 '+done+'개');cell.title=cell.getAttribute('aria-label');
    for(const [key,value] of [['started',started],['done',done]]){
      const bar=node('meter');bar.min=0;bar.max=peak;bar.value=value;bar.className=key;
      bar.setAttribute('aria-hidden','true');pair.append(bar);
    }
    cell.append(pair,node('small',String(day.getDate())+'일'));bars.append(cell);
  }
  const legend=node('p',undefined,'chart-legend');
  legend.append(node('span','시작','started'),document.createTextNode(' / '),node('span','완료','done'));
  chart.append(bars,legend);
  if(Object.keys(phases).length){
    const info=node('p',Object.entries(phases).map(([phase,count])=>phase+' '+count+'개').join(' / '),'mobile-project-phases');
    info.setAttribute('aria-label','프로젝트 단계별 현황');chart.append(info);
  }
  return chart;
}
function statusPage(root){
  const label=executionNames[statusFilter];root.append(action('대시보드로',()=>goBack('projects')),node('h1',label+' 대화'));
  const provider=appendConversationProviderFilter(root);
  const list=data.sessions.filter(s=>s.executionState===statusFilter&&(!provider||sessionProvider(s)===provider)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  if(list.length) root.append(sessionList(list));
  if(!list.length)root.append(node('p',label+' 상태의 대화가 없습니다.','hint'));
}
function sessionList(sessions) {
  const list = node('div', undefined, 'mobile-list-panel session-list');
  for (const session of sessions) list.append(sessionRow(session));
  return list;
}
function team(root) {
  const reset = action("팀 상태 새로 고침", () => loadAssets());
  root.append(reset);
  if (!teamBoard) { root.append(loadingRegion('팀', 'project')); return; }
  root.append(action('새 팀 만들기',()=>{editingTeam='new';teamDraft={name:'',roles:[{name:'',instruction:'',mode:'plan'},{name:'',instruction:'',mode:'review'}]};render()}));
  if(editingTeam) teamEditor(root);
  for (const t of teamBoard.teams){
    const card=node('section',undefined,'box');
    card.append(node('p',t.name+' / '+t.roles.map(r=>r.name).join(' / ')),action(t.name+' 편집',()=>{editingTeam=t.id;teamDraft=structuredClone(t);render()}));
    const form=node('form'),goal=bindDraft(node('textarea'),'teamGoal/'+t.id,''),strategy=bindDraft(select([['plan','AI가 역할별 계획 배정'],['manual','역할 지시로 직접 배정']],'plan'),'teamStrategy/'+t.id,'plan');goal.required=true;goal.maxLength=12000;
    const isolate=node('input');isolate.type='checkbox';isolate.checked=drafts.get('teamIsolate/'+t.id)===true;isolate.addEventListener('change',()=>drafts.set('teamIsolate/'+t.id,isolate.checked));form.append(label(t.name+'의 목표',goal),label('배정 방식',strategy),label('역할별 Git 작업 공간 분리',isolate));
    const start=node('button','팀 업무 시작','main-action');start.type='submit';start.disabled=busy;form.append(start);
    form.addEventListener('submit',e=>{e.preventDefault();if(!mayStartProjectWork(selectedProject))return;const prompt=goal.value.trim(),method=strategy.value;void run(async()=>{const options={strategy:method,isolate:isolate.checked,autoReport:true,autoDispatch:method==='plan',autoPM:true,autoQA:true,autoIntegrate:false};if(method==='manual'){options.assignments=t.roles.map((r,index)=>({index,title:r.name,task:prompt+'\n'+r.instruction,steps:[]}));if(options.assignments.some(a=>a.task.length>6000))throw Error('직접 배정할 목표와 역할 지시를 합해 6,000자 이내로 입력하세요.');}await call('directTeam',selectedProject,t.id,prompt,crypto.randomUUID(),options);drafts.delete('teamGoal/'+t.id);await loadAssets();showNotice('팀 업무를 시작했습니다.')})});card.append(form);root.append(card);
  }
  for (const runEntry of teamBoard.runs) {
    const card = node("section", undefined, "box");
    card.append(node("h2", runEntry.name), node("p", runEntry.prompt, "body"));
    if (runEntry.directed)
      card.append(
        node(
          "span",
          phases[runEntry.directed.phase] || runEntry.directed.phase,
          "badge",
        ),
      );
    if(runEntry.directed) teamControls(card,runEntry);
    for (const r of runEntry.directed?.nodes ?? runEntry.roles) {
      const title = r.title || r.name || "역할 대화";
      if (r.sessionId && session(r.sessionId))
        card.append(
          row(
            title,
            r.summary,
            () => go("chat", r.sessionId),
            phases[r.status] || r.status,
          ),
        );
      else
        card.append(
          node("p", title + " / " + (phases[r.status] || r.status), "hint"),
        );
    }
    root.append(card);
  }
  if (!teamBoard.teams.length && !teamBoard.runs.length)
    root.append(
      node(
        "p",
        "데스크톱에서 팀을 만들면 역할과 진행 상태가 표시됩니다.",
        "hint",
      ),
    );
}
function artifacts(root) {
  if (preview) {
    root.append(
      action("문서 목록으로", () => {
        assetRequest++;
        preview = undefined;
        render();
      }),
      node("h2", preview.name),
      preview.loading ? loadingRegion('문서 내용', 'document') : node("pre", preview.body, "body box"),
    );
    return;
  }
  root.append(action("문서 새로 고침", () => loadAssets()));
  if (!files) { root.append(loadingRegion('문서', 'project')); return; }
  if (!files.artifacts.length)
    root.append(node("p", "아직 저장한 문서가 없습니다.", "hint"));
  for (const file of files.artifacts) {
    root.append(projectArtifactRow(file,file.path));
  }
}
function projectArtifactRow(file,description) {
  const item=row(file.path.split('/').pop(),description,()=>run(async()=>{
    detailTab='files';
    const id=++assetRequest;
    const loading=beginLoading('문서 내용');
    preview={name:file.path,loading:true};render();
    try{
      const body=await callWithLoading(loading,'readWorkArtifact',selectedProject,file.path);
      if(id===assetRequest){preview={name:file.path,body};loading.finish();}
    }catch(error){
      if(id!==assetRequest)return;
      preview=undefined;throw error;
    }finally{loading.discard();}
  }),file.preview?'미리보기':'데스크톱에서 열기');
  item.disabled=!file.preview||busy;
  return item;
}
function folderGuide(root,p) {
  if(!p || p.trustedForFileAccess===true)return;
  const title=p.trustedForFileAccess===false?'컴퓨터에서 프로젝트를 신뢰해 주세요':'컴퓨터 앱을 업데이트해 주세요';
  const description=p.trustedForFileAccess===false
    ? '컴퓨터의 Flowrium에서 ‘'+p.name+'’ 프로젝트에 첫 작업을 보내면 폴더 경로가 표시됩니다. 경로를 확인하고 ‘신뢰하고 편집 허용’을 누른 뒤 이 화면에서 요청을 보내세요.'
    : '이 컴퓨터의 Flowrium을 업데이트한 뒤 프로젝트 폴더를 확인하세요. 작성한 요청은 이 화면에 남아 있습니다.';
  const box=node('aside',undefined,'folder-guide');
  const guide=confirmationButton('확인 방법','folder-trust/'+p.id,title,description);
  box.append(node('span',title),guide);root.append(box);
}
function openFolderGuide(id) {
  const trigger=content.querySelector('[data-confirm-action="folder-trust/'+CSS.escape(id)+'"]');
  if(!trigger)return false;
  trigger.click();return true;
}
function mayStartProjectWork(id) {
  if(project(id)?.trustedForFileAccess===true)return true;
  if(!openFolderGuide(id))showNotice('컴퓨터의 Flowrium에서 프로젝트 폴더를 먼저 신뢰해 주세요.');
  return false;
}
function projectPage(root) {
  const p = project(selectedProject);
  if (!p) return projects(root);
  const info=dashboardFacts?.projects?.[p.id];
  const header=node('header',undefined,'mobile-project-header');
  const toolbar=node('div',undefined,'mobile-project-toolbar');
  toolbar.append(action('프로젝트 목록으로',()=>goBack('projects'),'mobile-project-back'),node('span','프로젝트'));
  const heading=node('div',undefined,'mobile-project-heading'),name=node('div');
  const location=node('p',[(info?.category||'프로젝트'),info?.phase].filter(Boolean).join(' / '),'mobile-project-path');
  applyProjectColor(location,info);
  name.append(location,node('h1',p.name));
  if(info?.goal)name.append(node('p',info.goal,'mobile-project-heading-goal'));
  if(info?.due)name.append(node('small','기한 '+info.due,'mobile-project-deadline'));
  heading.append(name,emphasizeAction(action('새 업무 대화',()=>go('new'),'main-action mobile-project-new'),'plus'));
  header.append(toolbar,heading);
  root.append(header);
  const tabs = node('nav',undefined,'tabs mobile-project-tabs');
  tabs.setAttribute('aria-label','프로젝트 보기');
  for (const [tab, name] of [
    ["work", "업무"],
    ["team", "팀"],
    ["files", "문서"],
  ]) {
    const b = action(name, () => openTab(tab));
    if (tab === detailTab) b.setAttribute("aria-current", "page");
    tabs.append(b);
  }
  root.append(tabs);
  folderGuide(root,p);
  if (detailTab === "team") return team(root);
  if (detailTab === "files") return artifacts(root);
  const weekly=projectSection('이번 주 목표',dashboardFacts?.today);
  if(info?.weeklyGoals?.length){
    for(const goal of info.weeklyGoals){
      const item=node('div',undefined,'mobile-project-goal');
      const copy=node('div');copy.append(node('strong',goal.text),node('small',goal.target>0?(goal.current||0)+' / '+goal.target:goal.done?'완료':'진행 중'));
      item.append(copy);
      if(goal.target>0){
        const meter=node('progress');meter.max=goal.target;meter.value=Math.min(goal.current||0,goal.target);
        meter.setAttribute('aria-label',goal.text+' 진척');item.append(meter);
      }
      if(goal.due)item.append(node('small','기한 '+goal.due));
      weekly.append(item);
    }
  }else if(loadErrors.has('오늘 할 일')){
    weekly.append(node('p','프로젝트 목표를 불러오지 못했습니다.','hint'),action('프로젝트 정보 다시 불러오기',()=>loadDashboard(true),'mobile-project-section-action'));
  }else weekly.append(node('p',dashboardFacts?'이번 주에 등록한 목표가 없습니다.':'프로젝트 목표를 불러오고 있습니다.','hint'));
  const tasks=projectSection('프로젝트 할 일',info?.checklist?String(info.checklist.length):undefined);
  if(info?.checklist?.length){
    const list=node('ol',undefined,'mobile-project-checklist');
    for(const task of info.checklist){
      const item=node('li');item.toggleAttribute('data-completed',Boolean(task.done));
      const detail=node('div');detail.append(node('strong',task.text),node('small',task.done?'완료':'진행 예정'));
      item.append(detail);list.append(item);
    }
    tasks.append(list);
  }else if(!loadErrors.has('오늘 할 일'))tasks.append(node('p',dashboardFacts?'등록한 할 일이 없습니다.':'프로젝트 할 일을 불러오고 있습니다.','hint'));
  root.append(weekly,tasks);
  const recent=projectSection('최근 활동','최근 대화');
  const provider=appendConversationProviderFilter(recent);
  const list=ownSessions().filter(s=>!provider||sessionProvider(s)===provider).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  if(list.length)recent.append(sessionList(list.slice(0,3)));
  else recent.append(node('p','이 프로젝트에서 맡길 첫 업무를 고르세요.','hint'));
  const saved=projectSection('저장된 산출물',files?String(files.artifacts.length):undefined);
  const documents=action('문서 보기',()=>openTab('files'),'mobile-project-section-action');
  saved.firstChild.append(documents);
  if(files?.artifacts.length){
    const rows=node('div',undefined,'mobile-list-panel mobile-project-artifact-list');
    const dayFormat=new Intl.DateTimeFormat('sv-SE');
    for(const file of files.artifacts.slice(0,3))rows.append(projectArtifactRow(file,file.modifiedAt?dayFormat.format(new Date(file.modifiedAt)):undefined));
    saved.append(rows);
  }else if(files)saved.append(node('p','저장된 산출물이 없습니다.','hint'));
  else if(loadErrors.has('문서'))saved.append(node('p','저장된 산출물을 불러오지 못했습니다.','hint'));
  else if(p.trustedForFileAccess===true)saved.append(loadingRegion('저장된 산출물'));
  root.append(recent,saved);
  if(list.length>3){
    const earlier=projectSection('이전 업무',String(list.length-3));
    earlier.append(sessionList(list.slice(3)));
    root.append(earlier);
  }
}
function projectSection(title,meta) {
  const section=node('section',undefined,'mobile-project-section');
  section.setAttribute('aria-label',title);
  const header=node('header',undefined,'list-heading');header.append(node('h2',title));
  if(meta)header.append(node('small',meta));
  section.append(header);
  return section;
}
function bindDraft(el, id, initial) {
  el.dataset.field = id;
  el.value = drafts.has(id) ? drafts.get(id) : initial;
  el.addEventListener("input", () => drafts.set(id, el.value));
  return el;
}
function newWork(root) {
  const p = project(selectedProject);
  if (!p) return projects(root);
  root.append(
    action("프로젝트로", () => goBack("project", p.id)),
    node("h1", "새 업무 대화"),
  );
  folderGuide(root,p);
  const form = node("form"),
    prefix = "new/" + p.id + "/";
  const kind = bindDraft(
    select(Object.entries(kinds), "task"),
    prefix + "kind",
    "task",
  );
  const title = bindDraft(node("input"), prefix + "title", "");
  title.required = true;
  title.maxLength = 160;
  const brief = bindDraft(node("textarea"), prefix + "brief", "");
  brief.maxLength = 12000;
  form.append(
    label("업무 유형", kind),
    label("업무 이름", title),
    label("목표와 요청", brief),
  );
  const b = emphasizeAction(node("button", "대화 만들기", "main-action"),'plus');
  b.type = "submit";
  b.disabled = busy;
  form.append(b);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const values = {
      projectId: p.id,
      kind: kind.value,
      title: title.value.trim(),
      brief: brief.value.trim(),
      ...(data.settings.claudeEnabled&&{provider:conversationProviderFilter()||defaultChatProvider()}),
    };
    if (!values.title) return;
    if(!mayStartProjectWork(p.id))return;
    void run(async () => {
      const s = await call("startWork", values);
      data.sessions = [s, ...data.sessions.filter((v) => v.id !== s.id)];
      if (values.brief) drafts.set("chat/" + s.id, values.brief);
      for (const k of ["kind", "title", "brief"]) drafts.delete(prefix + k);
      go("chat", s.id,{replace:true});
    });
  });
  root.append(form);
}
let chatModelRequest,chatCatalog,chatCatalogChecked=0,conversationProviderChoice;
const defaultChatProvider=()=>data.settings.claudeEnabled&&data.settings.provider==='claude'?'claude':'codex';
const sessionProvider=s=>s.providerLocked?s.provider:s.preferences?.provider||s.provider||defaultChatProvider();
const activeModelCatalog=()=>chatCatalog||mobileSettings||{};
const providerConnected=provider=>provider==='claude'
  ? data.settings.claudeEnabled&&activeModelCatalog().claudeConnected
  : data.connection?.authenticated;
const providerOptions=[['codex','Codex'],['claude','Claude']];
function conversationProviderFilter(){
  return data.settings.claudeEnabled&&data.settings.providerMode!=='mixed'?conversationProviderChoice||defaultChatProvider():undefined;
}
function appendConversationProviderFilter(root){
  const selected=conversationProviderFilter();
  if(!selected)return undefined;
  const filters=node('div',undefined,'tabs');
  filters.setAttribute('role','group');filters.setAttribute('aria-label','AI 서비스별 대화');
  for(const [id,title] of providerOptions){
    const button=action(title,()=>{conversationProviderChoice=id;render();});
    button.setAttribute('aria-pressed',String(id===selected));
    if(id===selected)button.setAttribute('aria-current','page');
    filters.append(button);
  }
  root.append(filters);
  return selected;
}
async function loadChatModels(){
  if(chatModelRequest || gate || !data || !(data.connection?.authenticated||data.settings.claudeEnabled) || Date.now()-chatCatalogChecked<30000)return;
  if(!data.settings.claudeEnabled&&(chatCatalog?.models?.length||mobileSettings?.models?.length))return;
  const epoch=accessEpoch,request=call('mobileSettings');chatModelRequest=request;
  try{
    const catalog=await request;
    if(epoch===accessEpoch){
      const changed=JSON.stringify(catalog)!==JSON.stringify(activeModelCatalog());
      chatCatalog=catalog;
      if(changed&&route==='chat')render();
    }
  }catch(error){if(epoch===accessEpoch&&error.gate)clearPrivateState(error.gate);}
  finally{if(chatModelRequest===request){chatModelRequest=undefined;chatCatalogChecked=Date.now();}}
}
function chatModelPicker(s){
  const catalog=activeModelCatalog(),provider=sessionProvider(s),claude=provider==='claude',multi=data.settings.claudeEnabled||claude;
  const preferences=(s.preferences?.provider||'codex')===provider?s.preferences:undefined;
  const models=(claude?catalog.claudeModels:catalog.models)||[],own=preferences?.model||'';
  const inherited=(claude?data.settings.claudeModel:data.settings.model)||models.find(m=>m.isDefault)?.id;
  const name=id=>modelDisplayName(models.find(row=>row.id===id)||id);
  const options=[['',inherited?name(inherited):'기본 모델']];
  if(own&&!models.some(m=>m.id===own))options.push([own,name(own)]);
  for(const model of models)options.push([model.id,modelDisplayName(model)]);
  const group=document.createDocumentFragment(),picker=select(options,own);
  const effortSupported=multi||data.canSetChatEffort===true;
  function addPicker(name,control,kind,defaultCaption='') {
    const field=label(name,control);field.firstChild.remove();
    field.dataset.chatPicker=kind;
    const caption=node('span',undefined,'mobile-chat-choice-text');caption.setAttribute('aria-hidden','true');
    const value=node('span');caption.append(value);
    const syncCaption=()=>{value.textContent=(!control.value&&defaultCaption)||control.selectedOptions[0]?.textContent||'';};
    syncCaption();control.addEventListener('change',syncCaption);
    field.prepend(caption);
    control.dataset.chatControl=name;group.append(field);
  }
  function change(selection) {
    const current=session(s.id);
    if(busy||!current)return;
    const previous=current.preferences;
    const optimistic={...previous,model:selection.model||undefined,
      ...(effortSupported&&{provider:selection.provider,effort:selection.effort||undefined})};
    current.preferences=optimistic;
    void run(async()=>{
      try {
        const saved=await call('setMobileChatModel',s.id,effortSupported?selection:selection.model);
        const updated=session(s.id);
        if(updated)updated.preferences={...updated.preferences,model:saved.model||undefined,
          ...(effortSupported&&{provider:saved.provider||selection.provider,effort:saved.effort||undefined})};
      } catch(error) {
        const updated=session(s.id);
        if(updated?.preferences===optimistic)updated.preferences=previous;
        throw error;
      }
    },s.id);
  }
  if(multi){
    const service=select(data.settings.claudeEnabled?providerOptions:[['codex','Codex'],['claude','Claude (꺼짐)']],provider);
    service.options[1].disabled=!data.settings.claudeEnabled;
    const serial=data.settings.providerMode!=='mixed'||Boolean(s.workflow);
    service.disabled=busy||(serial&&running(s.id))||s.providerLocked||Boolean(s.scope);
    service.addEventListener('change',()=>change({provider:service.value,model:'',effort:''}));
    addPicker('이 채팅의 AI 서비스',service,'provider');
  }
  picker.disabled=busy||Boolean(s.scope)||(!own&&!models.length)||(claude&&!data.settings.claudeEnabled);
  picker.addEventListener('change',()=>change({provider,model:picker.value,effort:''}));
  addPicker('이 채팅의 모델',picker,'model');
  const selectedModel=models.find(m=>m.id===(own||inherited));
  const available=reasoningEffortOptions(selectedModel);
  if(effortSupported&&available.length){
    const preferred=claude?data.settings.claudeEffort:data.settings.effort;
    const inheritedEffort=available.some(row=>row.reasoningEffort===preferred)?preferred:selectedModel.defaultReasoningEffort;
    const effort=select([['','Default'],
      ...available.map(row=>[row.reasoningEffort,effortShortName(row.reasoningEffort)])],preferences?.effort||'');
    effort.disabled=busy||Boolean(s.scope)||(claude&&!data.settings.claudeEnabled);
    effort.addEventListener('change',()=>change({provider,model:picker.value,effort:effort.value}));
    addPicker('이 채팅의 추론 수준',effort,'effort',effortShortName(inheritedEffort));
  }
  return group;
}
const chatIcons={
  back:'m12 5-7 7 7 7M5 12h14',
  folder:'M4 7V5h6l2 2h8v12H4z',
  message:'M4 5h16v11H9l-5 4z',
  attach:'m20 11-8.4 8.4a4 4 0 0 1-5.7-5.7l9.2-9.2a2.5 2.5 0 0 1 3.5 3.5l-9.2 9.2a1 1 0 0 1-1.4-1.4l8.4-8.4',
  send:'m6 11 6-6 6 6m-6-6v14',
  stop:'M7 7h10v10H7z',
  sparkles:'M9 3 7.3 8.3 2 10l5.3 1.7L9 17l1.7-5.3L16 10l-5.3-1.7ZM18 2v6m-3-3h6m-1 8v6m-3-3h6',
};
function chatIcon(kind) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'), path=document.createElementNS(svg.namespaceURI,'path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',chatIcons[kind]);svg.append(path);return svg;
}
let preferredMobileComposerHeight, activeComposerGrip;
function composerGrip(text,sessionId,signal) {
  const grip=node('div',undefined,'mobile-composer-grip');
  text.id='mobile-chat-request';
  grip.tabIndex=0;
  grip.setAttribute('role','separator');
  grip.setAttribute('aria-orientation','horizontal');
  grip.setAttribute('aria-label','입력창 높이 조절');
  grip.setAttribute('aria-controls',text.id);
  grip.dataset.chatControl='composer-grip';
  const minimum=44;
  const maximum=()=>Math.max(minimum,Math.min(132,Math.floor((window.visualViewport?.height||innerHeight)*.28)));
  const applyHeight=()=>{
    text.style.height=preferredMobileComposerHeight?preferredMobileComposerHeight+'px':'';
    if(preferredMobileComposerHeight)text.parentElement.style.setProperty('--composer-manual-height',preferredMobileComposerHeight+'px');
    else text.parentElement.style.removeProperty('--composer-manual-height');
    text.toggleAttribute('data-manual-height',preferredMobileComposerHeight!==undefined);
    updateValue();
  };
  const resize=height=>{
    preferredMobileComposerHeight=height===undefined?undefined:Math.max(minimum,Math.min(maximum(),Math.round(height)));
    applyHeight();
  };
  const updateValue=()=>{
    grip.setAttribute('aria-valuemin',String(minimum));
    grip.setAttribute('aria-valuemax',String(maximum()));
    grip.setAttribute('aria-valuenow',String(Math.min(maximum(),text.offsetHeight||preferredMobileComposerHeight||minimum)));
  };
  let drag;
  grip.addEventListener('pointerdown',event=>{
    if(event.button!==0||activeComposerGrip)return;
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    drag={id:event.pointerId,y:event.clientY,height:text.offsetHeight};
    activeComposerGrip={grip,sessionId,epoch:accessEpoch};
  });
  grip.addEventListener('pointermove',event=>{
    if(drag?.id===event.pointerId)resize(drag.height+drag.y-event.clientY);
  });
  grip.addEventListener('lostpointercapture',()=>{
    drag=undefined;
    if(activeComposerGrip?.grip!==grip)return;
    activeComposerGrip=undefined;
    if(pendingComposerRender)requestAnimationFrame(()=>{if(pendingComposerRender)render();});
  });
  signal.addEventListener('abort',()=>{if(activeComposerGrip?.grip===grip)activeComposerGrip=undefined;},{once:true});
  grip.addEventListener('dblclick',()=>resize(undefined));
  grip.addEventListener('focus',updateValue);
  grip.addEventListener('keydown',event=>{
    if(event.key==='Enter')resize(undefined);
    else if(event.key==='ArrowUp')resize(text.offsetHeight+18);
    else if(event.key==='ArrowDown')resize(text.offsetHeight-18);
    else return;
    event.preventDefault();
  });
  // Restore the chosen height when the current chat receives updates.
  applyHeight();
  return grip;
}
function chatHeading(s,provider) {
  const heading=node('header',undefined,'mobile-chat-heading'), origin=recentRoutes.at(-1);
  const backLabel=origin?.view==='conversations'?'대화 목록으로':origin?.view==='projects'?'대시보드로':chatOriginStatus?executionNames[chatOriginStatus]+' 대화 목록으로':'프로젝트로';
  const back=action('',()=>goBack('project',s.projectId),'mobile-chat-back');
  back.setAttribute('aria-label',backLabel);back.title=backLabel;back.dataset.chatControl='back';
  back.append(chatIcon('back'),node('span','뒤로'));
  const counts={running:0,waiting:0,decision:0};
  for(const item of data.sessions)if(Object.hasOwn(counts,item.executionState))counts[item.executionState]++;
  const states=node('div',undefined,'mobile-chat-states');
  states.setAttribute('role','group');states.setAttribute('aria-label','대화 진행 상태');
  for(const [state,label] of Object.entries(executionNames)){
    const control=action('',()=>go('status',state),'chat-state');
    control.dataset.execution=state;control.dataset.chatControl='state:'+state;
    const current=s.executionState===state;
    if(current)control.dataset.state=state;
    control.setAttribute('aria-label',label+' 대화 '+counts[state]+'개'+(current?' / 현재 대화 상태':''));
    control.append(node('span',label),node('strong',String(counts[state])));states.append(control);
  }
  const tools=node('div',undefined,'mobile-chat-header-tools');tools.append(back,states);
  const context=node('p',undefined,'chat-context'), projectName=project(s.projectId)?.name;
  const service=data.settings.claudeEnabled||provider==='claude'?(provider==='claude'?'Claude':'Codex'):'';
  const contextText=[s.scope==='general'?'일반 대화':projectName||'대화',kinds[s.workflow?.kind],service].filter(Boolean).join(' / ');
  context.append(chatIcon(s.scope==='general'||!projectName?'message':'folder'),node('span',contextText));
  const title=node('div',undefined,'mobile-chat-title'),name=node('h1',s.title);name.title=s.title;
  title.append(context,name);heading.append(tools,title);return heading;
}
function chat(root) {
  const s = session(selectedSession);
  if (!s) return projects(root);
  const provider=sessionProvider(s), connected=providerConnected(provider);
  root.append(chatHeading(s,provider));
  if(!s.scope&&!s.claudeCodeArchive)folderGuide(root,project(s.projectId));
  const pending = data.approvals.filter((a) => a.sessionId === s.id);
  if (pending.length) approvals(pending, root);
  if (historyError) {
    root.append(
      node("p", historyError, "hint"),
      action("기록 다시 불러오기", () => loadMessages(historyErrorOlder)),
    );
  } else if (!historyPage)
    root.append(loadingRegion('최근 메시지', 'chat'));
  const timeline=groupMobileHistory(historyPage?.messages||[],s,running(s.id));
  const history=node('div',undefined,'mobile-timeline');root.append(history);
  if (historyLoadingOlder) {
    const loading=node('p','이전 기록을 불러오는 중','hint');
    loading.setAttribute('role','status');
    history.append(loading);
  }
  for (const row of timeline.rows) {
    if(row.group){history.append(progressButton(row.group));continue;}
    const m=row.message;
    const block = node("article", undefined, "message");
    block.dataset.role = m.role;
    block.dataset.messageId = m.id;
    const citations=presentCitations(m.text||'',m.role,running(s.id)&&m.id===s.lastMessageId);

    const meta=node('div',undefined,'mobile-message-meta'),clock=m.sourceTimestampUnknown?null:chatClock(m.createdAt);
    const bubble=node('div',undefined,'mobile-message-bubble'),bubbleRow=node('div',undefined,'mobile-message-row');
    if(m.role==='assistant'){
      const claude=m.provider==='claude';
      const author=node('div',undefined,'mobile-message-author');
      const appearance=data.settings.codexAppearance;
      block.dataset.provider=claude?'claude':'codex';
      const avatar=node('span',undefined,'mobile-author-avatar');
      avatar.setAttribute('aria-hidden','true');
      if(!claude&&appearance&&appearance.avatar!=='codex'&&appearance.avatar!=='image'){
        const character=node('span',undefined,'codex-character');
        character.dataset.character=appearance.avatar;avatar.append(character);
      }else{
        const icon=node('img'),customImage=!claude&&appearance?.avatar==='image'?appearance.image:undefined;
        icon.src=claude?'/claude.svg':customImage||'/chatgpt.svg';icon.alt='';
        if(customImage){icon.className='codex-avatar';icon.dataset.customImage='true';}
        avatar.append(icon);
      }
      author.append(avatar,node('strong',claude?'Claude':codexDisplayName(appearance)));block.append(author);
    }else if(m.role==='user')block.setAttribute('aria-label','내 메시지');
    if(clock){
      const time=node('time');
      time.dateTime=m.createdAt;
      time.append(node('span',clock.date),node('span',clock.time));
      meta.append(time);
    }
    bubble.append(messageBody(m.role==='user'&&!m.attachmentHeaderRemoved?attachmentDisplayText(citations.text):citations.text));
    const cited=new Set(citations.references?.map(ref=>ref.attachmentId).filter(Boolean));
    appendAttachments(bubble,(m.attachments||[]).filter(file=>!cited.has(file.id)),s.projectId,m.id);
    for(const group of citations.groups)bubble.append(citationCard(s,m,group));
    if(m.sourceOnly){
      const details=node('details'),summary=node('summary','요청 원문 읽기'),body=node('p'),buttons=node('div',undefined,'actions');
      let offset=0,next=null;const previous=[];
      const load=async()=>{const page=await call('readRequestSource',s.id,m.id,offset);body.textContent=page.text;next=page.next;back.disabled=!previous.length;forward.disabled=next===null;};
      const back=action('이전 부분',async()=>{if(previous.length){offset=previous.pop();await load().catch(e=>showNotice(e.message,'error'));}});
      const forward=action('다음 부분',async()=>{if(next!==null){previous.push(offset);offset=next;await load().catch(e=>showNotice(e.message,'error'));}});
      body.style.whiteSpace='pre-wrap';body.style.overflowWrap='anywhere';buttons.append(back,forward);details.append(summary,body,buttons);
      details.addEventListener('toggle',()=>{if(details.open && !body.textContent)load().catch(error=>showNotice(error.message,'error'));});
      bubble.append(details);
    }
    if(m.role==='user'&&clock)bubbleRow.append(meta);
    bubbleRow.append(bubble);block.append(bubbleRow);
    if(m.role!=='user'&&clock)block.append(meta);
    history.append(block);
  }
  const runningServices=s.runningProviders||(running(s.id)?[undefined]:[]);
  const stopControls=new Map();
  for(const engine of runningServices){
    const stopLabel=engine?(engine==='claude'?'Claude':'Codex')+' 작업 중단':'작업 중단';
    const stop = confirmationButton(stopLabel, 'interrupt/'+s.id+(engine?'/'+engine:''), '실행 중인 작업을 중단할까요?', s.title, () =>
      run(async () => { await call('interrupt',s.id,...(engine?[engine]:[]));showNotice('작업 중단을 요청했습니다.'); }));
    stop.disabled = busy;
    stop.classList.add('mobile-chat-stop');stop.title=stopLabel;
    stop.firstChild.replaceWith(node('span',stopLabel,'chat-visually-hidden'),chatIcon('stop'));
    stopControls.set(engine||provider,stop);
  }
  const waitingRequests=queueItems.filter(isPendingQueuedInput);
  if(waitingRequests.length){
    const queue=node("section",undefined,"box");
    queue.append(node("h2","추가 지시 대기열"));
    for(const item of waitingRequests){
      const line=node("div",undefined,"queue-line");
      const view=queuedInputView(item);
      line.append(node("p",item.text||"첨부 요청","body"),node("small",view.status));
      if(view.hint)line.append(node("p",view.hint,"hint"));
      if(item.error)line.append(node("p",item.error,"hint"));
      if(view.canCancel)line.append(confirmationButton('이 지시 취소','queue/'+item.id,'대기 중인 지시를 취소할까요?',item.text||'첨부 요청',()=>
        run(async()=>{await call('cancelQueuedMessage',s.id,item.id);await loadQueue();showNotice('대기 중인 지시를 취소했습니다.');})));
      if(view.canClear)line.append(confirmationButton(clearQueueAction,'clear-codex-queue/'+s.id+'/'+item.id,clearQueueQuestion,clearQueueExplanation,()=>
        run(async()=>{await call('clearUnconfirmedCodexQueue',s.id,item.id);await loadQueue();})));
      queue.append(line);
    }
    if(waitingRequests.some(item=>item.error&&queuedInputView(item).canResume))queue.append(action("대기 지시 다시 시작",()=>run(async()=>{if(!mayStartProjectWork(s.projectId))return;await call("resumeQueuedMessages",s.id);await loadQueue()})));
    root.append(queue);
  }
  if(s.claudeCodeArchive){
    root.append(node('p','가져온 Claude Code 대화입니다. 데스크톱 Flowrium에서 Claude Code로 이어서 열 수 있어요.','hint'));
    return;
  }
  const dock=node('div',undefined,'mobile-chat-dock'), layoutForm=node('form',undefined,'chat-compose'), draftId='chat/'+s.id;
  const mounted=mobileDraftSurface?.input.dataset.field===draftId && mobileDraftSurface.epoch===accessEpoch &&
    mobileDraftSurface.form.isConnected;
  const form=mounted?mobileDraftSurface.form:layoutForm;
  const text=mounted?mobileDraftSurface.input:node('textarea');
  const editor=mounted?mobileDraftSurface.editor:node('div',undefined,'markdown-editor');
  const previewLayer=mounted?mobileDraftSurface.preview:node('div',undefined,'composer-preview');
  const editorSlot=node('div',undefined,'markdown-input');
  editorSlot.dataset.composerSurface='';
  if(!mounted){
    previewLayer.setAttribute('aria-hidden','true');previewLayer.inert=true;
    editorSlot.append(text,editor,previewLayer);
  }
  form.setAttribute('aria-label','작업 요청');
  editor.setAttribute('aria-label','요청');
  text.dataset.field=draftId;
  const fullText=()=>drafts.get(draftId)||'';
  const listener={signal:chatRenderEvents.signal};

  const mode = projectMode(s);
  text.addEventListener('flowrium-draft-change',()=>{
    const previous=submissionReceipts.get(s.id);
    if(!busy && previous && previous.text!==fullText()){
      if(previous.chunked)discardUpload(s.id,previous.id,key);
      submissionReceipts.delete(s.id);
    }
  },listener);
  const selectedRunning=runningServices.includes(provider)||runningServices.includes(undefined);
  const waits=selectedRunning||running(s.id)&&(data.settings.providerMode!=='mixed'||Boolean(s.workflow));
  const canSteer = provider==='codex' && selectedRunning && data.canSteer;
  const submit = node("button", canSteer ? "지금 전달" : waits ? "추가 지시 대기열에 넣기" : "요청 보내기", "main-action");
  submit.type = "submit";
  submit.disabled = busy || !connected;
  submit.dataset.chatControl='submit';
  const options=node('div',undefined,'chat-options');
  options.toggleAttribute('data-multiple-providers',Boolean(data.settings.claudeEnabled||provider==='claude'));
  options.append(chatModelPicker(s));
  const emptyHint='어떤 작업을 함께 해볼까요?';
  const setPreview=preview=>{
    editor.dataset.placeholder=preview||emptyHint;
    editor.toggleAttribute('data-inline-suggestion',Boolean(preview));
    if(previewLayer.textContent!==(preview||emptyHint))previewLayer.textContent=preview||emptyHint;
  };
  setPreview();
  layoutForm.append(composerGrip(editor,s.id,listener.signal),editorSlot);
  const focusEditor=()=>{
    if(mobileDraftSurface?.input!==text||!mobileEditor)return;
    mobileEditor.focus({preventScroll:true});
    mobileEditor.setSelectionRange(text.selectionStart,text.selectionEnd);
  };
  const pages=node('div',undefined,'mobile-draft-pages');
  const previousPage=action('이전',()=>mobileDraftEditor.go(pageNumber-1));
  const nextPage=action('다음',()=>mobileDraftEditor.go(pageNumber+1));
  previousPage.setAttribute('aria-label','원문 이전 구간');nextPage.setAttribute('aria-label','원문 다음 구간');
  const position=node('input'),countLabel=node('span');
  position.type='text';position.inputMode='numeric';position.setAttribute('aria-label','원문 편집 구간');
  let pageNumber=draftPages.get(draftId)||0;
  const goToTypedPage=()=>{const value=Number(position.value);if(Number.isSafeInteger(value)&&value>=1)mobileDraftEditor.go(value-1);else position.value=String(pageNumber+1);};
  position.addEventListener('change',goToTypedPage);
  position.addEventListener('keydown',e=>{if(e.isComposing||e.keyCode===229||composingField===position)return;if(e.key==='Enter'){e.preventDefault();goToTypedPage();}});
  pages.append(node('span','원문 편집'),previousPage,position,countLabel,nextPage);layoutForm.append(pages);
  const requestedPage=pageNumber;
  const updatePage=({page,count})=>{
      pageNumber=page;pages.hidden=count===1;
      if(count>1)draftPages.set(draftId,page);else draftPages.delete(draftId);
      position.value=String(page+1);countLabel.textContent='/ '+count;
      previousPage.disabled=page===0;nextPage.disabled=page+1>=count;
  };
  pages.append(action('전체 선택',()=>mobileDraftEditor.selectAll()),action('전체 복사',async()=>{
    try{await navigator.clipboard.writeText(fullText());showNotice('원문 전체를 복사했습니다.');}
    catch{showNotice('클립보드에 복사할 수 없습니다. 브라우저의 클립보드 접근을 확인해 주세요.','error');}
  }));
  if(mobileDraftSurface?.input!==text){
    mobileEditor?.dispose();mobileEditor=undefined;
    mobileDraftEditor?.dispose();
    const surface={form,input:text,editor,preview:previewLayer,container:editorSlot,update:updatePage,epoch:accessEpoch};
    mobileDraftSurface=surface;
    mobileDraftEditor=attachDraftEditor(text,{
      read:fullText,change:value=>{
        drafts.set(draftId,value);
        text.dispatchEvent(new Event('flowrium-draft-change'));
      },
      render:view=>{surface.view=view;surface.update(view);}
    });
    if(requestedPage)mobileDraftEditor.go(requestedPage);
  }else{
    mobileDraftSurface.update=updatePage;
    mobileDraftEditor.refresh();updatePage(mobileDraftSurface.view);
  }
  const uploadStatus=node('div',undefined,'text-upload-status');
  uploadStatus.dataset.uploadStatus=s.id;
  const uploadLabel=node('span');uploadLabel.setAttribute('role','status');
  uploadStatus.append(uploadLabel,action('전송 취소',()=>{
    const flight=textUploads.get(s.id);if(!flight)return;
    flight.abort.abort();discardUpload(s.id,flight.id,key);
  }));
  uploadStatus.hidden=!textUploads.has(s.id);
  uploadLabel.textContent=textUploads.get(s.id)?.label||'';layoutForm.append(uploadStatus);
  let nextCommand;
  if(historyIsCurrent(s,historyPage) && s.executionState !== 'decision' && !running(s.id) && !pending.length && (!busy || savingChatModelFor===s.id)) {
    const history={...s,messages:historyPage.messages};
    const serverRecommendation=Object.hasOwn(historyPage,'recommendation');
    const suggestedByDesktop=historyPage.recommendation;
    const answer=serverRecommendation && Object.hasOwn(s,'recommendationMessageId') ? undefined : latestFollowupAnswer(history);
    const answerId=Object.hasOwn(s,'recommendationMessageId') ? s.recommendationMessageId : answer?.id;
    const model=serverRecommendation && historyPage.recommendationEligible===true && data.settings.aiFollowups===true && data.connection?.authenticated;
    // The server reads the complete conversation even when the page omits its last answer.
    const hasRecommendation=serverRecommendation ? suggestedByDesktop?.answerId===answerId
      : answer?.id===answerId && canOfferFollowup(history);
    if(answerId && (hasRecommendation || model)){
      const recommendation=node('div',undefined,'mobile-followup-progress');
      recommendation.setAttribute('role','progressbar');
      recommendation.setAttribute('aria-label','작업 추천 중');
      recommendation.setAttribute('aria-valuemax','100');
      const progress=percent=>{
        recommendation.replaceChildren(chatIcon('sparkles'),node('span','작업 추천 중 ('+percent.toFixed(1)+'%)'));
        recommendation.setAttribute('aria-valuenow',String(percent));
      };
      let suggestionButton,suggestionLabel;
      const show=suggested=>{
        nextCommand=suggested.prompt;
        const syncPreview=()=>{
          const preview=!fullText()&&!composingField;
          setPreview(preview?nextCommand:undefined);
          if(suggestionButton)suggestionButton.hidden=!preview;
        };
        if(suggestionButton){suggestionLabel.textContent=suggested.title;syncPreview();return;}
        const accept=()=>{
          if(fullText() || composingField || busy)return;
          text.value=nextCommand;text.dispatchEvent(new Event('input',{bubbles:true}));
          text.setSelectionRange(text.value.length,text.value.length);focusEditor();
        };
        const button=action('',accept,'mobile-followup');
        button.disabled=busy;
        suggestionButton=button;
        suggestionLabel=node('span',suggested.title);
        button.append(chatIcon('sparkles'),node('small','다음 작업 추천'),suggestionLabel,
          node('kbd','Tab','mobile-followup-hint'),node('small','Touch','mobile-followup-hint touch-hint'));
        syncPreview();
        text.addEventListener('flowrium-draft-change',syncPreview,listener);
        text.addEventListener('compositionstart',()=>{button.hidden=true;setPreview();},listener);
        text.addEventListener('compositionend',()=>queueMicrotask(syncPreview),listener);
        text.addEventListener('keydown',event=>{
          if(event.key==='Tab' && !busy && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && event.keyCode!==229 && !composingField && !fullText() && !button.hidden){
            event.preventDefault();accept();
          }
        },listener);
        recommendation.replaceWith(button);
      };
      layoutForm.append(recommendation);
      if(model){
        const cached=mobileRecommendation?.id===s.id && mobileRecommendation.answerId===answerId &&
          mobileRecommendation.messages===historyPage.messages && mobileRecommendation.model===true;
        if(!cached){
          const record={id:s.id,answerId,messages:historyPage.messages,model:true};
          record.work=request('/api/mobile/call',{method:'readChatRecommendation',args:[s.id,answerId]},21000)
            .then(response=>response.result).catch(()=>null).then(suggested=>{
              record.suggested=suggested || (hasRecommendation?suggestedByDesktop:null);
              record.done=true;
              return record.suggested;
            });
          mobileRecommendation=record;
        }
        const record=mobileRecommendation;
        if(record.suggested)show(record.suggested);
        else if(record.done)recommendation.remove();
        else progress(50);
        if(!record.done){
          void record.work.then(suggested=>{
            if(listener.signal.aborted)return;
            if(suggested)show(suggested);
            else recommendation.remove();
          });
        }
      }
      else if(serverRecommendation)
        show(suggestedByDesktop);
      else if(mobileRecommendation?.id===s.id && mobileRecommendation.messages===historyPage.messages){
        if(mobileRecommendation.suggested)show(mobileRecommendation.suggested);
        else recommendation.remove();
      }
      else void prepareAnswerFollowup(history,progress,listener.signal).then(suggested=>{
        if(listener.signal.aborted)return;
        mobileRecommendation={id:s.id,messages:history.messages,suggested};
        if(suggested)show(suggested);
        else recommendation.remove();
      });
    }
  }
  const continuationMessageId=s.continuationMessageId||s.lastMessageId;
  if(s.canCompleteWaiting&&continuationMessageId){
    const choices=node('div',undefined,'actions continuation-actions');
    const proceed=action('진행하기',()=>{if(!s.scope&&!mayStartProjectWork(s.projectId))return;return run(async()=>{
      const attachments=attachedDrafts.get(s.id)||[];
      const value=fullText();
      await call('workflowAction',{action:'continueConversation',sessionId:s.id,messageId:continuationMessageId,...await mobileChatInput(s,value.trim()?value:nextCommand||value),attachments:attachments.map(a=>a.id),mode,...(data.settings.claudeEnabled&&{provider})});
      clearSentDraft(s.id,value,attachments);
    });});
    const complete=action('완료',()=>run(async()=>{
      await call('workflowAction',{action:'completeContinuation',sessionId:s.id,messageId:continuationMessageId});showNotice('후속 대기를 완료했습니다.');
    }));
    proceed.disabled=busy||!connected;complete.disabled=busy;choices.append(proceed,complete);layoutForm.append(choices);
  }
  const toolbar=node('div',undefined,'mobile-chat-toolbar'),attach=attachmentComposer(layoutForm,form,s,listener);
  toolbar.append(attach,options);
  const otherStops=[...stopControls].filter(([engine])=>engine!==provider);
  if(runningServices.length||s.answerProgress){
    const live=node('div',undefined,'mobile-chat-live'), status=node('p',undefined,'mobile-chat-live-copy');
    const names=runningServices.map(engine=>engine==='claude'?'Claude':engine==='codex'?'Codex':'').filter(Boolean);
    status.setAttribute('aria-live','polite');
    status.append(node('strong',s.answerProgress?.paused?'확인 대기':names.length?names.join(' / ')+' 작업 중':'작업 중'));
    if(s.activity&&!s.answerProgress?.writing)status.append(node('span',s.activity));
    if(s.answerProgress){
      const progress=node('small',undefined,'mobile-chat-answer-progress');
      progress.setAttribute('aria-live','off');
      updateMobileAnswerProgress(progress,s.answerProgress);
      status.append(progress);
    }
    live.append(status,...otherStops.map(([,button])=>button));dock.append(live);
  }
  if(waits){
    const choices=node('div',undefined,'actions mobile-delivery-actions');
    const queue=canSteer?node('button','다음 차례'):submit;
    queue.textContent='다음 차례';queue.type='submit';queue.dataset.delivery='queue';
    queue.dataset.chatControl='queue';queue.disabled=submit.disabled;
    queue.setAttribute('aria-label','추가 지시 대기열에 넣기');choices.append(queue);
    if(canSteer){submit.dataset.delivery='steer';submit.setAttribute('aria-label','현재 작업에 추가 지시 보내기');choices.append(submit);}
    layoutForm.append(choices);
    const stop=stopControls.get(provider);
    if(stop)toolbar.append(stop);
  }else{
    submit.setAttribute('aria-label','요청 보내기');submit.title='요청 보내기';
    submit.replaceChildren(chatIcon('send'));submit.classList.add('mobile-chat-send');toolbar.append(submit);
    const syncSend=()=>{submit.disabled=busy||!connected||(!fullText().trim()&&!(attachedDrafts.get(s.id)||[]).length);};
    text.addEventListener('flowrium-draft-change',syncSend,listener);syncSend();
  }
  layoutForm.append(toolbar);
  if (!connected)
    layoutForm.append(
      node("p", provider==='claude'?"컴퓨터의 Flowrium 설정에서 Claude 사용을 켜고 API 키를 연결하세요.":"데스크톱 설정에서 본인의 ChatGPT 계정을 연결하세요.", "hint"),
    );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const value = fullText();
    const attachments=attachedDrafts.get(s.id)||[];
    if (!connected || (!value.trim() && !attachments.length)) return;
    if(!s.scope&&!mayStartProjectWork(s.projectId))return;
    void run(async () => {
      const result=await call("send", {
        ...(canSteer && e.submitter?.dataset.delivery!=='queue' && {delivery:'steer'}),
        sessionId: s.id,
        ...await mobileChatInput(s,value),
        attachments:attachments.map(a=>a.id),
        mode,
        ...(data.settings.claudeEnabled&&{provider}),
      });
      clearSentDraft(s.id,value,attachments);await loadQueue();
      showNotice(result.steered ? "현재 작업에 추가 지시를 전달했습니다." : result.queued ? queuedSendNotice(result) : "요청을 보냈습니다.");
    });
  },listener);
  dock.append(layoutForm);root.append(dock);
  return {dock,layoutForm,editorSlot,mounted};
}
async function mobileChatInput(session,text){
  if(text.length<=maxChatInput)return {text};
  if(!text.isWellFormed()||text.includes('\0'))throw Error('입력한 글에 저장할 수 없는 문자가 있습니다.');
  const receipt=longSubmission(session.id,text),saved=submissionReceipts.get(session.id);
  const blob=new Blob([text]);
  if(data?.canUploadRequestChunks){
    saved.chunked=true;
    const flight={abort:new AbortController(),id:receipt.submissionId,label:''},epoch=accessEpoch;
    textUploads.set(session.id,flight);
    const update=(current,total)=>{
      flight.label='원문 전송 중 ('+Math.floor(current*100/total)+'%)';
      const status=content.querySelector('[data-upload-status="'+CSS.escape(session.id)+'"]');
      if(status){status.hidden=false;status.firstChild.textContent=flight.label;}
    };
    const check=()=>{if(flight.abort.signal.aborted||epoch!==accessEpoch||gate)throw Error('전송을 중단했습니다. 작성한 요청을 확인해 주세요.');};
    try{
      update(0,blob.size);
      const id=await uploadText({blob,sessionId:session.id,id:flight.id,key,guard:check,signal:flight.abort.signal,onProgress:update});
      check();return {text:'',requestSourceId:id,...receipt};
    }finally{
      textUploads.delete(session.id);
      const status=content.querySelector('[data-upload-status="'+CSS.escape(session.id)+'"]');if(status)status.hidden=true;
    }
  }
  if(blob.size>20*1024*1024)throw Error('긴 원문을 한 번에 보내려면 컴퓨터의 Flowrium을 업데이트해 주세요. 작성한 내용은 이 화면에 남아 있습니다.');
  const response=await fetch('/api/mobile/request-source?sessionId='+encodeURIComponent(session.id),{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/octet-stream'},body:blob,credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(120000)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'원문을 보관하지 못했습니다. 작성한 글에서 다시 시도해 주세요.');
  return {text:'',requestSourceId:result.id,...receipt};
}
async function loadQueue(){
  const id=selectedSession,epoch=accessEpoch;if(route!=='chat'||gate||!id)return;
  try{const rows=await call('listQueuedMessages',id);if(epoch!==accessEpoch||id!==selectedSession)return;if(JSON.stringify(rows)!==JSON.stringify(queueItems)){queueItems=rows;render()}}catch{}
}
function citationCard(session,message,group) {
  const card=node('section',undefined,'mobile-citation'),status=node('p',undefined,'hint');
  const id=session.id+':'+message.id+':'+group.key;
  const epoch=accessEpoch, readable=()=>epoch===accessEpoch && !gate && selectedSession===session.id;
  const load=(file,action)=>call('readChatCitation',session.id,message.id,file.index,action);
  const report=error=>{
    if(epoch!==accessEpoch)return;
    if(error.gate){clearPrivateState(error.gate);return;}
    if(readable()){if(missingCitations.size>=128)missingCitations.delete(missingCitations.values().next().value);missingCitations.add(id);card.querySelector('.citation-preview')?.remove();status.hidden=false;status.textContent='파일을 열 수 없습니다. 컴퓨터에서 파일 위치를 확인하세요.';}
  };
  const picture=group.files.find(f=>f.image);
  if(picture && !missingCitations.has(id)) {
    const preview=node('button',undefined,'citation-preview'),image=node('img');
    preview.type='button';preview.setAttribute('aria-label',picture.name+' 확대');image.alt=picture.name+' 미리보기';
    preview.append(image);card.append(preview);
    const cacheId='ref:'+session.id+':'+message.id+':'+picture.index+':'+picture.path;
    observePhoto(image,{name:picture.name,id:cacheId},session.projectId,()=>load(picture,'preview'),report);
    preview.addEventListener('click',()=>{
      if(!readable()||!image.src)return;
      const dialog=node('dialog',undefined,'citation-zoom');dialog.setAttribute('aria-label',picture.name+' 확대');
      const full=node('img');full.src=image.src;full.alt=picture.name;
      dialog.append(full,action('닫기',()=>dialog.close(),'popup-close-button'));
      dialog.addEventListener('close',()=>{dialog.remove();preview.focus({preventScroll:true});},{once:true});
      document.body.append(dialog);dialog.showModal();
    });
  }
  status.hidden=true;status.setAttribute('role','status');
  if(missingCitations.has(id))report({});
  for(const file of group.files){
    const download=action(file.name+' 내려받기',async()=>{
      download.disabled=true;
      try{
        const result=await load(file,'download');
        if(!readable()||!result?.dataUrl?.startsWith('data:'))return;
        const link=node('a');link.href=result.dataUrl;link.download=result.name;document.body.append(link);link.click();link.remove();
        missingCitations.delete(id);status.hidden=true;
      }catch(error){report(error);}finally{download.disabled=false;}
    });
    card.append(download);
  }
  card.append(status);return card;
}
function observePhoto(img,attachment,projectId,read=()=>call('readChatAttachment',projectId,attachment.id),onError) {
  const id=projectId+':'+attachment.id;
  img.alt='첨부 사진';
  img.setAttribute('aria-label',attachment.name);
  const cached=attachmentPreviews.get(id);
  if(cached){img.src=cached;return;}
  const epoch=accessEpoch;
  img.loadPreview=async()=>{
    if(epoch!==accessEpoch||gate)return;
    if(!attachmentFlights.has(id)){
      const flight=read().then(result=>{
        if(epoch!==accessEpoch||gate)return;
        if(result.dataUrl) {
          if(attachmentPreviews.size>=48)attachmentPreviews.delete(attachmentPreviews.keys().next().value);
          attachmentPreviews.set(id,result.dataUrl);
        }
        return result.dataUrl;
      }).finally(()=>{if(attachmentFlights.get(id)===flight)attachmentFlights.delete(id)});
      attachmentFlights.set(id,flight);
    }
    try {
      const url=await attachmentFlights.get(id);
      if(img.isConnected && epoch===accessEpoch && url)img.src=url;
      else if(!url)img.alt='미리보기를 열 수 없습니다';
    }catch(error){if(error.gate&&epoch===accessEpoch)clearPrivateState(error.gate);else {img.alt='미리보기를 열 수 없습니다';onError?.(error);}}
  };
  photoObserver ||= new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){
      photoObserver.unobserve(entry.target);
      void entry.target.loadPreview();
    }
  },{rootMargin:'120px'});
  photoObserver.observe(img);
}
function appendAttachments(parent,items,projectId,id,remove) {
  if(!items.length)return;
  const photos=items.filter(a=>a.type?.startsWith('image/'));
  if(photos.length){
    const strip=node('ul',undefined,'mobile-photo-strip');
    strip.dataset.gallery=id;strip.tabIndex=0;strip.setAttribute('aria-label','첨부 사진');
    for(const a of photos){
      const tile=node('li',undefined,'attachment'),img=node('img');
      observePhoto(img,a,projectId);tile.append(img);
      if(remove){
        const button=action('×',()=>remove(a.id),'mobile-photo-remove');
        button.setAttribute('aria-label',a.name+' 첨부 해제');tile.append(button);
      }
      strip.append(tile);
    }
    parent.append(strip);
  }
  for(const a of items.filter(a=>!a.type?.startsWith('image/'))){
    const box=node('div',undefined,'attachment');box.append(node('span',a.name+' / '+Math.ceil(a.size/1024)+'KB'));
    if(remove){
      const button=action('×',()=>remove(a.id),'mobile-file-remove');
      button.setAttribute('aria-label',a.name+' 첨부 해제');box.append(button);
    }
    parent.append(box);
  }
}
function attachmentComposer(layoutForm,form,s,listener){
  const box=node('section',undefined,'attachments'),picker=node('input');picker.type='file';picker.multiple=true;picker.disabled=busy;picker.setAttribute('aria-label','파일 첨부');
  box.setAttribute('aria-label','첨부한 파일');
  picker.addEventListener('click',e=>{if(!s.scope&&!mayStartProjectWork(s.projectId))e.preventDefault();});
  picker.addEventListener('change',()=>{const files=[...picker.files];void uploadAttachments(s,files)});
  const choose=label('파일 첨부',picker);choose.className='mobile-attach-button';choose.title='파일 첨부';
  choose.firstChild.remove();choose.prepend(chatIcon('attach'));picker.dataset.chatControl='attachments';
  appendAttachments(box,attachedDrafts.get(s.id)||[],s.projectId,'draft:'+s.id,id=>{attachedDrafts.set(s.id,(attachedDrafts.get(s.id)||[]).filter(x=>x.id!==id));render()});
  form.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('Files'))e.preventDefault()},listener);
  form.addEventListener('drop',e=>{if(e.dataTransfer?.files.length){e.preventDefault();void uploadAttachments(s,[...e.dataTransfer.files])}},listener);
  form.addEventListener('paste',e=>{const files=[...(e.clipboardData?.files||[])];if(files.length){e.preventDefault();void uploadAttachments(s,files)}},listener);
  if(box.hasChildNodes())layoutForm.append(box);
  return choose;
}
let uploadTail=Promise.resolve();
function uploadAttachments(s,files){
  if(!files.length)return;
  if(!s.scope&&!mayStartProjectWork(s.projectId))return;
  const epoch=accessEpoch;
  uploadTail=uploadTail.catch(()=>{}).then(async()=>{
    if(epoch!==accessEpoch||gate)return;
    const current=attachedDrafts.get(s.id)||[];
    if(current.length+files.length>10||current.reduce((n,a)=>n+a.size,0)+files.reduce((n,a)=>n+a.size,0)>50*1024*1024)throw Error('첨부는 10개 / 합계 50MB까지 가능합니다.');
    for(const file of files){
      if(!file.size||file.size>20*1024*1024)throw Error('파일 한 개는 20MB까지 첨부할 수 있습니다.');
      const query=new URLSearchParams({projectId:s.projectId,name:file.name,type:file.type||'application/octet-stream'});
      const response=await fetch('/api/mobile/attachments?'+query,{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/octet-stream'},body:file,credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)});
      const result=await response.json();if(!response.ok)throw Error(result.error||'첨부 업로드에 실패했습니다.');
      if(epoch!==accessEpoch||gate)return;
      attachedDrafts.set(s.id,[...(attachedDrafts.get(s.id)||[]),...result.result]);render();
    }
  }).catch(e=>{if(epoch===accessEpoch)showNotice(e.message, "error")});
  return uploadTail;
}
function teamEditor(root){
  const form=node('form'),name=node('input');name.value=teamDraft.name;name.required=true;name.maxLength=80;name.dataset.field='team/name';name.addEventListener('input',()=>teamDraft.name=name.value);form.append(node('h2','팀 구성'),label('팀 이름',name));
  teamDraft.roles.forEach((role,index)=>{
    const row=node('fieldset'),title=node('input'),instruction=node('textarea'),mode=select([['plan','계획'],['build','구현'],['review','검토']],role.mode||'plan');title.value=role.name;instruction.value=role.instruction;title.required=instruction.required=true;title.maxLength=80;instruction.maxLength=2000;
    title.dataset.field='team/role/'+index;instruction.dataset.field='team/instruction/'+index;
    title.addEventListener('input',()=>role.name=title.value);instruction.addEventListener('input',()=>role.instruction=instruction.value);mode.addEventListener('change',()=>role.mode=mode.value);
    row.append(node('legend','역할 '+(index+1)),label('역할 이름 '+(index+1),title),label('역할 지시 '+(index+1),instruction),label('역할 모드 '+(index+1),mode));
    if(teamDraft.roles.length>2)row.append(action('역할 '+(index+1)+' 제거',()=>{teamDraft.roles.splice(index,1);render()}));form.append(row);
  });
  const save=node('button','팀 저장','main-action');save.type='submit';save.disabled=busy;
  const add=action('역할 추가',()=>{teamDraft.roles.push({name:'',instruction:'',mode:'plan'});render()});add.disabled=teamDraft.roles.length>=8;
  form.append(add,save,action('팀 편집 닫기',()=>{editingTeam=null;render()},'popup-close-button'));form.addEventListener('submit',e=>{e.preventDefault();const value=structuredClone(teamDraft);void run(async()=>{await call('saveTeam',selectedProject,value);editingTeam=null;await loadAssets();showNotice('팀을 저장했습니다.')})});root.append(form);
}
function teamControls(card,entry){
  const d=entry.directed,buttons=node('div',undefined,'actions');
  const change=change=>run(async()=>{await call('changeTeamRun',selectedProject,entry.id,change,d.revision);await loadAssets()});
  const commands=d.phase==='stopped'||d.phase==='done'?[['팀 다시 열기','reopen']]:d.phase==='paused'?[['다시 시작','resume'],['팀 중단','stop']]:[['일시 중지','pause'],['팀 중단','stop'],['결과 보고','report']];
  for(const [name,act] of commands){
    const button=act==='stop'
      ? confirmationButton(name,'team/'+entry.id+'/'+d.revision,'팀 작업을 중단할까요?',entry.name,()=>change({action:act}))
      : action(name,()=>change({action:act}));
    button.disabled=busy;
    buttons.append(button);
  }
  card.append(buttons);
  if(d.phase==='draft'){
    const form=node('form'),assignments=[];card.append(node('h3','역할별 업무 배정'));
    for(const r of(d.nodes||[])){const index=r.index;
      const title=bindDraft(node('input'),'assign/title/'+entry.id+'/'+index,r.title||entry.roles[index]?.name||'역할 '+(index+1));
      const task=bindDraft(node('textarea'),'assign/task/'+entry.id+'/'+index,r.task||entry.roles[index]?.instruction||'');title.required=task.required=true;
      form.append(label('배정 이름 '+(index+1),title),label('배정 업무 '+(index+1),task));assignments.push({index,title,task});
    }
    const submit=node('button','배정하고 실행');submit.type='submit';submit.disabled=busy;form.append(submit);
    form.addEventListener('submit',e=>{e.preventDefault();void change({action:'dispatch',assignments:assignments.map(r=>({index:r.index,title:r.title.value,task:r.task.value,steps:[]}))})});card.append(form);
  }
  for(const decision of d.decisions||[]){if(decision.answer)continue;const form=node('form'),answer=bindDraft(node('textarea'),'teamDecision/'+decision.id,'');answer.required=true;form.append(node('h3',decision.question),node('p',decision.why||'','hint'),label('팀 결정 답변',answer));const send=node('button','팀 결정 보내기');send.type='submit';form.append(send);form.addEventListener('submit',e=>{e.preventDefault();void change({action:'answer',decisionId:decision.id,text:answer.value})});card.append(form)}
  const form=node('form'),role=select((d.nodes||[]).map(r=>[String(r.index),r.title||entry.roles[r.index]?.name||'역할 '+(r.index+1)]),'0'),text=bindDraft(node('textarea'),'teamInstruction/'+entry.id,'');text.required=true;
  form.append(label('지시할 역할',role),label('추가 지시 / 피드백',text));const send=node('button','역할에 지시 보내기');send.type='submit';send.disabled=busy;form.append(send);form.addEventListener('submit',e=>{e.preventDefault();void change({action:'instruct',index:Number(role.value),text:text.value})});card.append(form);
}
function optimisticPreferences(section, stored) {
  const write = preferenceWrites.get(section);
  return { ...stored, ...write?.sending, ...write?.pending };
}
function queuePreferenceWrite(section, changes, save, delay = 0) {
  let write = preferenceWrites.get(section);
  if (!write) {
    write = { pending: {}, epoch: accessEpoch };
    preferenceWrites.set(section, write);
  }
  Object.assign(write.pending, changes);
  write.save = save;
  clearTimeout(write.timer);
  write.timer = setTimeout(() => {
    write.timer = undefined;
    void flushPreferenceWrite(section, write);
  }, delay);
}
async function flushPreferenceWrite(section, write) {
  if (write.sending || preferenceWrites.get(section) !== write) return;
  if (!Object.keys(write.pending).length) {
    preferenceWrites.delete(section);
    return;
  }
  write.sending = write.pending;
  write.pending = {};
  let error;
  try {
    const apply = await write.save(write.sending);
    if (write.epoch !== accessEpoch || preferenceWrites.get(section) !== write) return;
    extrasEpoch++;
    apply();
  } catch (cause) {
    if (write.epoch !== accessEpoch || preferenceWrites.get(section) !== write) return;
    if (cause.gate) return clearPrivateState(cause.gate);
    error = cause.message;
  }
  write.sending = undefined;
  if (!write.timer) void flushPreferenceWrite(section, write);
  if (route === (section === 'assistant' ? 'assistant' : 'settings')) {
    render();
    if (error) showNotice('설정을 저장하지 못했습니다. ' + error, 'error');
  }
}
async function loadExtras(announce=true){
  const target=route, settingsRevision=extrasEpoch;
  if(gate||!['assistant','settings'].includes(target)||(!announce && pendingExtras.has(target)))return;
  if(target==='settings' && mobileSettings && !announce)return;
  const label=target==='assistant'?'비서 상태':'계정 설정';
  const epoch=accessEpoch, ticket=Symbol();
  const loading = !(target==='assistant' ? workflowData : mobileSettings) ? beginLoading(label) : undefined;
  pendingExtras.set(target,ticket);
  const current=()=>epoch===accessEpoch && settingsRevision===extrasEpoch && target===route && pendingExtras.get(target)===ticket;
  if(announce && loadErrors.delete(label))render();
  try{
    if(target==='assistant'){
      const result=await callWithLoading(loading,'mobileWorkflowState');if(!current())return;
      loading?.finish();
      if(loadErrors.delete(label)||JSON.stringify(result)!==JSON.stringify(workflowData)){workflowData=result;render()}
    }else{
      const [settings,usage,push]=await Promise.all([callWithLoading(loading,'mobileSettings'),call('readAccountUsage').catch(()=>null),data.pushAvailable?call('webPushState').catch(()=>null):null]);
      if(!current())return;
      loading?.finish();
      loadErrors.delete(label);mobileSettings=chatCatalog=settings;chatCatalogChecked=Date.now();usageData=usage;pushData=push;render();
    }
  }catch(error){
    if(!current())return;
    if(error.gate)clearPrivateState(error.gate);
    else if(target==='assistant' ? !workflowData : !mobileSettings){
      loadErrors.set(label, label+' 정보를 불러오지 못했습니다.');
      render();
    }else if(announce) showNotice(error.message, "error");
  }finally{loading?.discard();if(pendingExtras.get(target)===ticket)pendingExtras.delete(target);}
}
function workflowDo(input){return run(async()=>{await call('workflowAction',input);await loadExtras();showNotice('반영했습니다.')})}
function reminderRepeat() {
  const group=node('fieldset',undefined,'repeat-segment');group.append(node('legend','반복'));
  for(const [value,name] of [['0','반복 안 함'],['1','매일'],['7','매주']]){
    const input=node('input');input.type='radio';input.name='repeatDays';input.value=value;
    input.checked=value===(drafts.get('reminder/repeat')||'0');
    input.addEventListener('change',()=>drafts.set('reminder/repeat',value));
    const option=node('label');option.append(input,node('span',name));group.append(option);
  }
  return group;
}
function assistantPreferences(root) {
  const prefs=optimisticPreferences('assistant', workflowData.preferences),form=node('form');
  const enabled=node('input'),report=node('input');
  const save=async value=>{
    const preferences=await call('workflowAction',{action:'preferences',value});
    return ()=>{workflowData={...workflowData,preferences}};
  };
  const prefKey=key=>'assistant/preferences/'+key;
  for(const [field,key] of [[enabled,'enabled'],[report,'aiReports']]){
    field.checked=prefs[key];field.dataset.field=prefKey(key);
    field.addEventListener('change',()=>queuePreferenceWrite('assistant',{[key]:field.checked},save));
  }
  const interval=node('input'),intervalKey=prefKey('intervalMinutes');
  interval.dataset.field=intervalKey;
  interval.value=drafts.get(intervalKey)??String(prefs.intervalMinutes);
  interval.type='text';interval.inputMode='numeric';interval.pattern='[0-9]{1,4}';interval.required=true;
  interval.setAttribute('aria-label','확인 주기 (분)');
  const group=node('div',undefined,'mobile-stepper'),step=delta=>{
    const button=action(delta>0?'+':'−',()=>{
      const value=Number(interval.value);
      interval.value=String(Math.min(1440,Math.max(5,(Number.isInteger(value)?value:prefs.intervalMinutes)+delta)));
      interval.dispatchEvent(new Event('input',{bubbles:true}));
    });
    button.setAttribute('aria-label','확인 주기 5분 '+(delta>0?'늘리기':'줄이기'));return button;
  };
  const minus=step(-5),plus=step(5);
  const validate=()=>{const n=Number(interval.value);interval.setCustomValidity(/^[0-9]{1,4}$/.test(interval.value)&&n>=5&&n<=1440?'':'5분부터 1,440분까지 숫자로 입력하세요.');minus.disabled=n<=5;plus.disabled=n>=1440;};
  interval.addEventListener('input',()=>{
    validate();
    if (!interval.validity.valid) {
      drafts.set(intervalKey,interval.value);
      const pending=preferenceWrites.get('assistant')?.pending;
      if(pending) delete pending.intervalMinutes;
      return;
    }
    drafts.delete(intervalKey);
    queuePreferenceWrite('assistant',{intervalMinutes:Number(interval.value)},save,320);
  });
  const restoreInvalid=()=>{
    if (interval.validity.valid) return;
    drafts.delete(intervalKey);
    interval.value=optimisticPreferences('assistant',workflowData.preferences).intervalMinutes;
    validate();
  };
  interval.addEventListener('blur',restoreInvalid);
  form.addEventListener('submit',event=>{event.preventDefault();restoreInvalid()});
  validate();
  group.append(minus,interval,plus);
  form.append(settingsSwitch('자동 비서 사용',enabled),settingsSwitch('ChatGPT로 보고 생성',report),node('strong','확인 주기 (분)'),group);
  for(const [key,name] of [['startHour','업무 시작 시간'],['endHour','업무 종료 시간']]){
    const slider=node('input');slider.type='range';slider.min='0';slider.max='23';slider.step='1';
    slider.dataset.field=prefKey(key);slider.value=String(prefs[key]);
    const control=label(name,slider),value=node('output');control.className='mobile-hour-range';
    const update=()=>{value.textContent=slider.value+'시';slider.setAttribute('aria-valuetext',value.textContent);};
    slider.addEventListener('input',update);
    slider.addEventListener('change',()=>queuePreferenceWrite('assistant',{[key]:Number(slider.value)},save));
    update();control.append(value);form.append(control);
  }
  root.append(form);
}
function assistantPage(root){
  const heading=node('header',undefined,'mobile-page-toolbar');
  heading.append(node('h1','업무 센터'),compactRefresh('업무 센터 새로고침',()=>loadExtras()));
  root.append(heading);
  if(!workflowData){root.append(loadingRegion('비서 상태','assistant'));return}
  const tabs=node('div',undefined,'tabs');for(const [id,title]of [['decisions','결정'],['messages','대화 연결'],['reminders','예약 알림'],['reports','보고'],['preferences','비서 설정']]){const b=action(title,()=>{workflowTab=id;render()});if(workflowTab===id)b.setAttribute('aria-current','page');tabs.append(b)}root.append(tabs);
  if(workflowTab==='decisions'){
    const visible=workflowData.proposals.filter(p=>!p.hidden),bulk=node('div',undefined,'actions');
    const pending=new Map(visible.filter(p=>p.status==='pending').map(p=>[p.id,p]));
    for(const [id,revision] of selectedProposals){
      if(!pending.has(id) || pending.get(id).revision!==revision)selectedProposals.delete(id);
    }
    const chosen=()=>[...selectedProposals.keys()].map(id=>pending.get(id));
    function updateSelection(){
      const selection=JSON.stringify([...selectedProposals]);
      for(const button of bulk.children){
        button.disabled=busy || !selectedProposals.size;
        button.dataset.confirmAction='bulk/'+button.dataset.operation+'/'+selection;
      }
    }
    for(const [title,verb,operation] of [['선택 승인','승인','approve'],['선택 거절','거절','reject']]){
      const button=confirmationButton(title,'bulk/'+operation,'선택한 결정을 '+verb+'할까요?',
        ()=>chosen().map(p=>p.title).join(' / '),
        ()=>workflowDo({action:'bulk',operation,items:chosen().map(p=>({id:p.id,revision:p.revision}))}));
      button.dataset.operation=operation;
      bulk.append(button);
    }
    updateSelection();
    root.append(bulk);
    if(!visible.length)root.append(node('p','확인할 결정이 없습니다.','hint'));
    for(const p of visible){const card=node('section',undefined,'box');card.append(node('h2',p.title),node('p',p.body,'body'),node('small',p.status));if(p.preview)card.append(node('p',[p.preview.action,p.preview.calendarName,p.preview.event?.title,p.preview.event?.at].filter(Boolean).join(' / '),'hint'));
      if(p.status==='pending'){const check=node('input');check.type='checkbox';check.checked=selectedProposals.has(p.id);check.addEventListener('change',()=>{if(check.checked)selectedProposals.set(p.id,p.revision);else selectedProposals.delete(p.id);updateSelection();});card.append(label(p.title+' 선택',check));const buttons=node('div',undefined,'actions');for(const [title,act]of [['승인','approve'],['거절','reject'],['숨기기','hide']])buttons.append(action(title,()=>workflowDo({action:act,id:p.id,revision:p.revision})));buttons.append(action('한 시간 뒤 확인',()=>workflowDo({action:'snooze',id:p.id,revision:p.revision,minutes:60})));card.append(buttons)}if(p.result)card.append(node('p',p.result,'body'));root.append(card)}
    const events=node('section',undefined,'box');
    events.append(node('h2','최근 알림'),node('p','받은 알림은 7일 후 자동으로 삭제됩니다.','hint'));
    for(const n of workflowData.notifications.slice(0,40)){
      const line=node('article',undefined,'mobile-notification-card'),buttons=node('div',undefined,'mobile-notification-actions');
      line.dataset.notificationKind=n.kind;
      const complete=n.kind==='done',error=n.kind==='error',title=session(n.sessionId)?.title||n.title;
      const headline=complete?`‘${title}’ 대화의 답변이 완료됐습니다.`:error?`‘${title}’ 대화의 작업을 확인해 주세요.`:n.title;
      line.append(node('small',complete?'답변 완료':error?'확인 필요':pushLabels[n.kind]||(n.kind==='approval'?'권한 승인 요청':'업무 알림')),node('strong',headline,'mobile-notification-title'),node('p',notificationPreview(n.body),'mobile-notification-summary'));
      if(!n.readAt)buttons.append(action('확인한 알림',()=>workflowDo({action:'read',ids:[n.id]})));
      if(n.sessionId&&session(n.sessionId))buttons.append(action('알림 대화 열기',()=>go('chat',n.sessionId),'mobile-notification-action'));
      line.append(buttons);events.append(line);
    }root.append(events);
  }else if(workflowTab==='messages'){
    const form=node('form'),target=select(data.sessions.map(s=>[s.id,s.title]),data.sessions[0]?.id),text=bindDraft(node('textarea'),'workflow/send','');text.required=true;const title=bindDraft(node('input'),'workflow/title','');
    form.append(label('대상 대화',target),label('요청 제목',title),label('보낼 내용',text));const mode=select([['send','기존 대화에 메시지'],['request','업무 요청 제안']],'send');form.append(label('연결 방식',mode));const submit=node('button','업무 연결 보내기','main-action');submit.type='submit';submit.disabled=busy||!data.sessions.length;form.append(submit);form.addEventListener('submit',e=>{e.preventDefault();void workflowDo(mode.value==='send'?{action:'send',targetId:target.value,text:text.value}:{action:'request',targetId:target.value,title:title.value||'업무 요청',text:text.value})});root.append(form);
    for(const d of workflowData.deliveries.slice(0,30)){const card=node('section',undefined,'box');card.append(node('p',d.text,'body'),node('small',d.status));if(['failed','held'].includes(d.status))card.append(action('메시지 다시 전달',()=>workflowDo({action:'retryDelivery',id:d.id})));root.append(card)}
  }else if(workflowTab==='reminders'){
    const form=node('form'),text=bindDraft(node('textarea'),'reminder/text',''),at=bindDraft(node('input'),'reminder/at','');
    text.required=at.required=true;at.type='datetime-local';at.dataset.timeParts='';
    form.append(label('예약 알림 내용',text),label('알림 시간',at),reminderRepeat());
    const submit=node('button','예약 알림 추가','main-action');submit.type='submit';form.append(submit);
    form.addEventListener('submit',e=>{e.preventDefault();void workflowDo({action:'reminderAdd',text:text.value,when:new Date(at.value).toISOString(),repeatDays:Number(form.elements.repeatDays.value)})});root.append(form);
    for(const r of workflowData.reminders.filter(r=>!r.cancelled)){const card=node('section',undefined,'box');card.append(node('p',r.text),node('small',date(r.nextAt)),confirmationButton('예약 취소','reminder/'+r.id,'예약 알림을 취소할까요?',r.text,()=>workflowDo({action:'reminderCancel',id:r.id})));root.append(card)}
  }else if(workflowTab==='reports'){
    root.append(action('AI 업무 보고 생성',()=>workflowDo({action:'reportNow'})),action('결정 추천 생성',()=>workflowDo({action:'recommend'})),action('프로젝트 현황 수집',()=>workflowDo({action:'collect'})));
    for(const report of workflowData.reports.slice(0,20)){const card=node('section',undefined,'box');card.append(node('h2',date(report.at)+' / '+(report.status||'보고')),node('p',report.body||report.error||'AI가 보고서를 작성하고 있습니다.','body'));if(report.sessionId&&session(report.sessionId))card.append(action('보고 대화 열기',()=>go('chat',report.sessionId)));root.append(card)}
  }else{
    assistantPreferences(root);
  }
}
function settingsSwitch(name, input) {
  const row=node('label',name,'mobile-settings-switch');
  input.type='checkbox';
  input.setAttribute('role','switch');
  input.setAttribute('aria-label',name);
  const control=node('span',undefined,'mobile-switch-control');
  const track=node('span',undefined,'mobile-switch-track');
  track.setAttribute('aria-hidden','true');
  control.append(input,track);
  row.append(control);
  return row;
}
function settingsPage(root){
  root.append(node('h1','설정 / 사용량'),settingsGuides());
  root.append(mobileUpdateSection({
    data, call, onError:clearPrivateState,
    refresh:()=>{if (route === 'settings' && data && !gate) render();},
    canReload:()=>route === 'settings' && !gate && !busy,
    hasDrafts:()=>Boolean(preferenceWrites.size || editingTeam || [...drafts.values()].some(Boolean) ||
      [...attachedDrafts.values()].some(items=>items.length) ||
      [...questionDrafts.values()].some(fields=>[...fields.values()].some(answer=>answer.text || answer.selection))),
  }));
  const device=node('section',undefined,'settings-block');
  device.append(node('h2','기기 연결'));
  root.append(device);
  const remember=node('input');remember.type='checkbox';remember.checked=rememberDevice;remember.addEventListener('change',()=>{try{rememberDevice=remember.checked;if(rememberDevice){localStorage.setItem(rememberFlag,'1');localStorage.setItem(rememberedKeyStorage,key)}else{localStorage.removeItem(rememberFlag);localStorage.removeItem(rememberedKeyStorage)}showNotice(rememberDevice?'이 기기에 연결을 보관했습니다.':'탭을 닫으면 연결 정보를 보관하지 않습니다.')}catch{rememberDevice=false;remember.checked=false;showNotice('이 브라우저에서 연결을 보관할 수 없습니다.', 'error')}});device.append(settingsSwitch('이 기기에서 연결 유지',remember),node('p','개인 기기에서만 켜세요. 알림으로 새 창을 열 때도 연결하며 데스크톱의 연결 종료로 언제든 취소할 수 있습니다.','hint'));
  const account=node('section',undefined,'settings-block settings-account-models');
  const accountLine=node('div',undefined,'settings-account-line');
  const identities=node('table',undefined,'settings-account-identities');
  identities.setAttribute('aria-label','계정 연결 상태');
  const plan=/^ChatGPT\s*\(([^()]+)\)$/.exec(data.connection.accountLabel||'')?.[1];
  const chatGptStatus=data.connection.authenticated?(plan||'연결됨'):'연결 필요';
  let claudeStatus='꺼짐';
  if(data.settings.claudeEnabled){
    if(!mobileSettings)claudeStatus='연결 확인 중';
    else if(mobileSettings.claudeConnected)claudeStatus='API 연결됨';
    else claudeStatus=mobileSettings.claudeConfigured?'연결 확인 필요':'연결 필요';
  }
  const accounts=node('tbody');
  for(const [name,status] of [['ChatGPT',chatGptStatus],['Claude',claudeStatus]]){
    const row=node('tr'), heading=node('th',name);
    heading.scope='row';
    row.append(heading,node('td',status));
    accounts.append(row);
  }
  identities.append(accounts);
  const refresh=addActionIcon(action('새로고침',()=>loadExtras(),'mobile-account-refresh'),'refresh');
  refresh.setAttribute('aria-label','설정과 사용량 새로고침');
  accountLine.append(identities,refresh);
  account.append(node('h2','계정과 모델'),accountLine);
  root.append(account);
  if(!mobileSettings){account.append(loadingRegion('계정 설정','settings'));return}
  const {model:defaultModel,effort:defaultEffort,aiFollowups,provider:configuredProvider,claudeModel,claudeEffort}=mobileSettings;
  const preferences=optimisticPreferences('account',{...mobileSettings.chatDefaults,model:defaultModel,effort:defaultEffort,aiFollowups,provider:configuredProvider,claudeModel,claudeEffort});
  const save=async ({model,effort,aiFollowups,provider,claudeModel,claudeEffort,...chatDefaults})=>{
    const input={};
    for(const [key,value] of Object.entries({model,effort,aiFollowups,provider,claudeModel,claudeEffort}))
      if(value!==undefined)input[key]=value;
    if(Object.keys(chatDefaults).length)input.chatDefaults=chatDefaults;
    const saved=await call('saveMobileSettings',input);
    return ()=>{
      mobileSettings={...mobileSettings,...saved};
      if(data?.settings)for(const [key,value]of Object.entries(saved)) {
        if(['model','effort','aiFollowups','provider','claudeModel','claudeEffort'].includes(key))data.settings[key]=value;
      }
    };
  };
  const multi=Boolean(data.settings.claudeEnabled&&mobileSettings.claudeEnabled);
  const form=node('form'),service=select(providerOptions,multi&&preferences.provider==='claude'?'claude':'codex'),model=select([],''),effort=select([],''),answer=select([['short','짧게'],['normal','보통'],['detailed','자세히']],preferences.answerLength||'normal');
  const modelField=label('기본 ChatGPT 모델',model);
  let models;
  const modelKey=()=>service.value==='claude'?'claudeModel':'model';
  const effortKey=()=>service.value==='claude'?'claudeEffort':'effort';
  function refreshEfforts(preferred){
    const selected=models.find(m=>m.id===model.value)||(!model.value?models.find(m=>m.isDefault):undefined),available=reasoningEffortOptions(selected);
    const choices=available.length?available.map(row=>[row.reasoningEffort,effortDisplayName(row.reasoningEffort)]):[['','모델 기본값']];
    if(service.value==='claude'&&available.length)choices.unshift(['','모델 기본값']);
    effort.replaceChildren(...choices.map(([value,title])=>{const option=node('option',title);option.value=value;return option}));
    const values=choices.map(([value])=>value);
    effort.value=[preferred,selected?.defaultReasoningEffort,values[0]].find(value=>values.includes(value));
    effort.disabled=!available.length;
  }
  function refreshProvider(){
    const claude=service.value==='claude',label=claude?'기본 Claude 모델':'기본 ChatGPT 모델';
    models=(claude?mobileSettings.claudeModels:mobileSettings.models)||[];
    model.replaceChildren(...select([['','계정 기본 모델'],...models.map(m=>[m.id,modelDisplayName(m)])],'').children);
    model.value=models.some(row=>row.id===preferences[modelKey()])?preferences[modelKey()]:'';
    model.disabled=!models.length;
    modelField.firstChild.textContent=label;
    model.setAttribute('aria-label',label);
    model.dataset.field='setting/'+label;
    refreshEfforts(preferences[effortKey()]);
  }
  refreshProvider();
  if(multi){
    form.append(label('기본 AI 서비스',service));
    service.addEventListener('change',()=>{
      refreshProvider();queuePreferenceWrite('account',{provider:service.value},save);
    });
  }
  model.addEventListener('change',()=>{
    refreshEfforts(effort.value);
    preferences[modelKey()]=model.value;
    const change={[modelKey()]:model.value};
    if(effort.value||service.value==='claude')change[effortKey()]=preferences[effortKey()]=effort.value;
    queuePreferenceWrite('account',change,save);
  });
  effort.addEventListener('change',()=>{
    preferences[effortKey()]=effort.value;
    queuePreferenceWrite('account',{[effortKey()]:effort.value},save);
  });
  const tests=node('input'),ask=node('input'),compact=node('input');
  tests.checked=preferences.testing!==false;ask.checked=preferences.askNext===true;compact.checked=preferences.autoCompact!==false;
  form.append(modelField,label('추론 수준',effort),label('답변 길이',answer),settingsSwitch('작업 후 검증',tests),settingsSwitch('필요한 다음 질문',ask),settingsSwitch('문맥 자동 압축',compact));
  if(typeof mobileSettings.aiFollowups==='boolean'){
    const followups=node('input');followups.checked=preferences.aiFollowups===true;
    const hint=node('p','켜면 현재 대화의 일부를 연결한 ChatGPT 계정에 보내 명령 초안을 만듭니다. 계정 사용량이나 크레딧이 차감될 수 있습니다.','hint');
    hint.id='mobile-model-followups-description';
    followups.setAttribute('aria-describedby',hint.id);
    form.append(settingsSwitch('모델로 다음 작업 추천',followups),hint);
    followups.addEventListener('change',()=>queuePreferenceWrite('account',{aiFollowups:followups.checked},save));
  }
  for(const control of form.elements)control.dataset.field='setting/'+control.getAttribute('aria-label');
  for(const [control,key] of [[answer,'answerLength'],[tests,'testing'],[ask,'askNext'],[compact,'autoCompact']]){
    control.addEventListener('change',()=>queuePreferenceWrite('account',{[key]:control.type==='checkbox'?control.checked:control.value},save));
  }
  account.append(form);
  const usage = node('section', undefined, 'box');
  usage.append(node('h2', '계정 사용량'));
  if (usageData) {
    usage.append(node('p', '남은 크레딧 / ' + creditBalance(usageData.credits)));
    if (Number.isSafeInteger(usageData.resetCredits))
      usage.append(node('p', '사용 한도 재설정 / ' + usageData.resetCredits.toLocaleString('ko-KR') + '회'));
  } else {
    usage.append(node('p', '현재 사용량을 읽지 못했습니다.', 'hint'));
  }
  for (const bucket of usageData?.buckets || []) {
    usage.append(node('strong', [bucket.name, bucket.plan].filter(Boolean).join(' / ')));
    for (const window of bucket.windows) {
      const progress = node('progress');
      progress.max = 100;
      progress.value = window.usedPercent;
      progress.setAttribute('aria-label', bucket.name + ' 사용량');
      const period = window.minutes ? Math.round(window.minutes / 60) + '시간' : '사용 구간';
      usage.append(node('p', period + ' / ' + Math.round(window.usedPercent) + '% 사용', 'hint'), progress);
      if (window.resetsAt) usage.append(node('small', '초기화 ' + date(window.resetsAt)));
    }
    if (usageData.buckets.length > 1 && bucket.credits)
      usage.append(node('p', '이 한도의 크레딧 / ' + creditBalance(bucket.credits), 'hint'));
  }
  root.append(usage);
  pushSettings(root);
}
function pushSettings(root){
  const box=node('section',undefined,'box');box.append(node('h2','이 기기 알림'),node('p','완료 / 결정 / 예약 알림을 받습니다. 작업 내용과 연결 키는 알림에 넣지 않습니다.','hint'));
  if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window)){box.append(node('p','이 브라우저는 웹 알림을 지원하지 않습니다. 아이폰에서는 홈 화면에 추가한 뒤 여세요.','hint'));root.append(box);return}
  const localId=sessionStorage.getItem('flowrium.mobile.pushId'),device=pushData?.devices.find(d=>d.id===localId);
  if(!device){const name=bindDraft(node('input'),'push/label','내 휴대폰');name.maxLength=80;box.append(label('알림 기기 이름',name));const subscribe=action('이 기기에서 알림 켜기',()=>{
    const permission=Notification.requestPermission();void run(async()=>{
      if(await permission!=='granted')throw Error('브라우저에서 알림을 허용해 주세요.');
      const prepared=await call('webPushAction',{action:'prepare'}),registration=await navigator.serviceWorker.ready;
      let existing=await registration.pushManager.getSubscription();if(existing)await existing.unsubscribe();
      const bytes=Uint8Array.from(atob(prepared.publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
      const subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
      try{const result=await call('webPushAction',{action:'subscribe',subscription:subscription.toJSON(),label:name.value,kinds:Object.keys(pushLabels)});sessionStorage.setItem('flowrium.mobile.pushId',result.id)}catch(e){await subscription.unsubscribe();throw e}
      await loadExtras();showNotice('이 기기의 알림을 등록했습니다.');
    });});subscribe.disabled=busy||pushData?.available===false;box.append(subscribe);
  }else{
    const section='push/'+device.id,selected=optimisticPreferences(section,device),chosen=new Set(selected.kinds);
    const save=async changes=>{
      const current=pushData?.devices.find(d=>d.id===device.id)??device;
      await call('webPushAction',{action:'preferences',id:device.id,kinds:current.kinds,...changes});
      return ()=>{
        if(pushData)pushData={...pushData,devices:pushData.devices.map(d=>d.id===device.id?{...d,...changes}:d)};
      };
    };
    box.append(node('p',device.label));
    for(const [kind,title]of Object.entries(pushLabels)){
      const check=node('input');check.dataset.field=section+'/'+kind;check.checked=chosen.has(kind);
      check.addEventListener('change',()=>{
        if(check.checked)chosen.add(kind);else chosen.delete(kind);
        queuePreferenceWrite(section,{kinds:[...chosen]},save);
      });
      box.append(settingsSwitch(title,check));
    }
    const showTitle=node('input');showTitle.dataset.field=section+'/title';showTitle.checked=selected.showConversationTitle===true;
    showTitle.addEventListener('change',()=>queuePreferenceWrite(section,{showConversationTitle:showTitle.checked},save));
    box.append(settingsSwitch('이 기기 알림에 대화 이름 표시',showTitle));
    box.append(action('이 기기에 시험 알림 보내기',()=>run(async()=>{const result=await call('webPushAction',{action:'test',id:device.id});showNotice(result.sent?'시험 알림을 발송했습니다.':'시험 알림 발송을 확인하지 못했습니다.',result.sent?'info':'error');await loadExtras()})),confirmationButton('이 기기 알림 해제',section,'이 기기 알림을 해제할까요?','이 기기로 보내는 작업 알림이 중지됩니다.',()=>run(async()=>{await call('webPushAction',{action:'unsubscribe',id:device.id});clearTimeout(preferenceWrites.get(section)?.timer);preferenceWrites.delete(section);const registration=await navigator.serviceWorker.ready;await(await registration.pushManager.getSubscription())?.unsubscribe();sessionStorage.removeItem('flowrium.mobile.pushId');await loadExtras();showNotice('기기 알림을 해제했습니다.')})));
    if(device.lastError)box.append(node('p',device.lastError,'hint'));
  }
  box.append(node('p','연결을 종료하거나 계정을 바꾸면 알림도 중지됩니다. 새 연결 주소에서는 기기를 다시 등록하세요.','hint'));root.append(box);
}

let renderedChatId, historyScrollTop=window.scrollY;
function nearHistoryStart(){
  const first=content.querySelector('.mobile-timeline');
  const header=content.querySelector('.mobile-chat-heading');
  if(!first||!header)return false;
  const top=first.getBoundingClientRect().top;
  return top>=header.getBoundingClientRect().bottom-96 && top<innerHeight;
}
window.addEventListener('scroll',()=>{
  const top=Math.max(0,window.scrollY);
  const approachingStart=top<historyScrollTop;
  historyScrollTop=top;
  if(approachingStart && route==='chat' && !historyError && historyPage?.before && nearHistoryStart())void loadMessages(true);
},{passive:true});
function visibleMessageAnchor(){
  if(route!=='chat'||renderedChatId!==selectedSession||gate)return;
  const messages=content.querySelectorAll('[data-message-id]');
  const headerBottom=content.querySelector('.mobile-chat-heading')?.getBoundingClientRect().bottom || 0;
  let lo=0,hi=messages.length;
  while(lo<hi){
    const middle=Math.floor((lo+hi)/2);
    if(messages[middle].getBoundingClientRect().bottom<=headerBottom)lo=middle+1;
    else hi=middle;
  }
  const first=messages[lo],top=first?.getBoundingClientRect().top;
  const dockTop=content.querySelector('.mobile-chat-dock')?.getBoundingClientRect().top ?? innerHeight;
  if(first && top<Math.min(innerHeight,dockTop))return {id:first.dataset.messageId,top};
}
let mobileEditor, mobileDraftEditor, mobileDraftSurface, composingField, compositionContext, composerHistory, chatRenderEvents, pendingComposerRender=false;
// Keep the editable element in the document while an incoming update refreshes the chat.
function replaceAround(retained,staged) {
  let before=true;
  const previous=[],next=[];
  for(const child of staged.parentNode.childNodes){
    if(child===staged)before=false;
    else (before?previous:next).push(child);
  }
  for(const child of [...retained.parentNode.childNodes])if(child!==retained)child.remove();
  retained.before(...previous);retained.after(...next);
}
function render() {
  const composingCurrent=composingField?.isConnected&&compositionContext?.route===route&&compositionContext?.session===selectedSession&&compositionContext?.epoch===accessEpoch;
  const resizingCurrent=route==='chat'&&activeComposerGrip?.grip.isConnected&&activeComposerGrip.sessionId===selectedSession&&activeComposerGrip.epoch===accessEpoch;
  if ((composingCurrent||resizingCurrent) && !gate && data && key) {
    pendingComposerRender=true;return;
  }
  const calendar = document.querySelector('.flow-date-picker[open]');
  if (calendar) {
    if (!gate && key) return;
    calendar.close();
  }
  chatRenderEvents?.abort();chatRenderEvents=new AbortController();
  composingField=undefined;compositionContext=undefined;pendingComposerRender=false;
  photoObserver?.disconnect();
  const galleryPositions=new Map([...content.querySelectorAll('[data-gallery]')].map(strip=>[strip.dataset.gallery,strip.scrollLeft]));
  const active = document.activeElement,
    composerActive=mobileEditor?.view===active,
    progressFocus=active?.dataset?.workGroup,
    field = active?.dataset?.field,
    chatControl=route==='chat' && renderedChatId===selectedSession && active?.dataset?.chatControl,
    settingsGuide = route === 'settings' && active?.dataset?.settingsGuide,
    confirmAction = active?.dataset?.confirmAction,
    followEnd=route==='chat' && renderedChatId===selectedSession && !historyLoadingOlder && !historyError &&
      document.scrollingElement.scrollHeight-innerHeight-window.scrollY<24,
    anchor=followEnd?undefined:visibleMessageAnchor();
  const fieldTop=field && renderedChatId===selectedSession && route==='chat' ? active.getBoundingClientRect().top : undefined;
  const fieldOffset=active?.scrollTop;
  const composerSelection=composerActive?mobileEditor.selection():undefined;
  const start =
      field && "selectionStart" in active ? active.selectionStart : null,
    end = field && "selectionEnd" in active ? active.selectionEnd : null;
  const root = document.createDocumentFragment();
  let chatLayout;
  content.dataset.view = gate || !data ? 'connection' : route;
  navigation.hidden = !data || !!gate;
  if(conversationHome) {
    conversationHome.hidden=navigation.hidden;
    conversationHome.setAttribute('aria-pressed',String(route==='conversations'));
  }
  for (const btn of navigation.querySelectorAll("button")) {
    const current =
      (["project", "new", "chat", "status"].includes(route) ? "projects" : route) ===
      btn.dataset.view;
    if (current) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
  const connecting = !data && !gate && Boolean(key || handoff);
  content.setAttribute('aria-busy', String(connecting));
  if (connecting) {
    connection.textContent = '연결 중';
    root.append(loadingRegion(...connectionScreen()));
  } else if (!data || gate) {
    const title =
      gate === "locked"
        ? "작업 공간이 잠겼습니다"
        : !key
          ? "휴대폰 연결이 필요합니다"
          : gate === "offline"
            ? "데스크톱에 연결할 수 없습니다"
            : "데스크톱 연결 중";
    const hint =
      gate === "locked"
        ? "데스크톱 Flowrium에서 잠금을 해제하면 이 화면이 다시 열립니다."
        : !key
          ? "컴퓨터 Flowrium의 휴대폰 설정에 표시된 QR 코드를 스캔하세요."
          : "데스크톱의 모바일 연결과 네트워크를 확인하세요.";
    connection.textContent =
      gate === "locked" ? "잠김" : !key ? "연결 필요" : gate === "offline" ? "연결 재시도 중" : "연결 중";
    root.append(node("h1", title), node("p", hint, "hint"));
    if (key) root.append(action("다시 확인", () => poll()));
    if (gate!=="locked" && !handoff && (!key || gate==="offline"))
      root.append(emphasizeAction(action("QR 코드로 연결", () => openPairingScanner(connectScannedQR), 'main-action'),'qr'));
  } else if (route === "projects") projects(root);
  else if (route === 'conversations') conversationListPage(root);
  else if (route === "status") statusPage(root);
  else if (route === "running") {
    root.append(node("h1", "실행 중인 업무"));
    const list = data.sessions.filter((s) => running(s.id));
    if (list.length) root.append(sessionList(list));
    if (!list.length)
      root.append(node("p", "실행 중인 업무가 없습니다.", "hint"));
  } else if (route === "approvals") {
    root.append(node("h1", "승인함"));
    approvals(data.approvals, root);
  } else if (route === "assistant") assistantPage(root);
  else if (route === "settings") settingsPage(root);
  else if (route === "project") projectPage(root);
  else if (route === "new") newWork(root);
  else if (route === "chat") chatLayout=chat(root);
  if(chatLayout?.mounted){
    const {form,container}=mobileDraftSurface;
    replaceAround(container,chatLayout.editorSlot);
    replaceAround(form,chatLayout.layoutForm);
    replaceAround(form.parentNode,chatLayout.dock);
  }else content.replaceChildren(root);
  for(const strip of content.querySelectorAll('[data-gallery]'))strip.scrollLeft=galleryPositions.get(strip.dataset.gallery)||0;
  if(chatLayout){
    if(!mobileEditor){
      if(composerHistory?.id!==selectedSession)composerHistory={id:selectedSession};
      mobileEditor=attachComposerMarkdown(mobileDraftSurface.input,mobileDraftSurface.editor,composerHistory);
    }
  }else{
    mobileEditor?.dispose();mobileEditor=undefined;
    composerHistory=undefined;mobileDraftEditor?.dispose();mobileDraftEditor=undefined;mobileDraftSurface=undefined;
  }
  reconcileConfirmation(Boolean(gate) || !data);
  if ((settingsGuide || confirmAction) && !gate && !document.querySelector('dialog[open]')) {
    const selector = confirmAction ? '[data-confirm-action="' + CSS.escape(confirmAction) + '"]' : '[data-settings-guide="' + CSS.escape(settingsGuide) + '"]';
    content.querySelector(selector)?.focus({preventScroll:true});
  }
  renderedChatId=data && !gate && route==='chat' ? selectedSession : undefined;
  const restored=anchor && content.querySelector('[data-message-id="'+CSS.escape(anchor.id)+'"]');
  if(followEnd && renderedChatId){
    window.scrollTo({top:document.scrollingElement.scrollHeight,behavior:'instant'});
    historyScrollTop=window.scrollY;
  }else if(restored){
    window.scrollBy(0,restored.getBoundingClientRect().top-anchor.top);
    historyScrollTop=window.scrollY;
  }
  if(progressFocus)content.querySelector('[data-work-group="'+CSS.escape(progressFocus)+'"]')?.focus({preventScroll:true});
  if(chatControl)content.querySelector('[data-chat-control="'+CSS.escape(chatControl)+'"]')?.focus({preventScroll:true});
  if (field) {
    const next = composerActive && mobileEditor?.view.dataset.field===field ? mobileEditor.view
      : [...content.querySelectorAll("[data-field]")].find(
      (el) => el.dataset.field === field,
    );
    if (next) {
      if(document.activeElement!==next){
        next.focus({ preventScroll: true });
        if(composerSelection && next===mobileEditor?.view)
          mobileEditor.setSelectionRange(composerSelection.start,composerSelection.end);
        else if (start !== null && typeof next.setSelectionRange === "function")
          next.setSelectionRange(start, end);
      }
      if(fieldOffset)next.scrollTop=fieldOffset;
      if(!followEnd && !restored && fieldTop!==undefined && fieldTop>=0 && fieldTop<innerHeight)
        window.scrollBy(0,next.getBoundingClientRect().top-fieldTop);
    }
  }
}
document.addEventListener('flowrium-install-state', () => { if (route === 'settings') render(); });
document.querySelector("#home").addEventListener("click", () => go("projects"));
conversationHome?.addEventListener('click',()=>{if(route!=='conversations')go('conversations');});
for (const btn of navigation.querySelectorAll("button"))
  btn.addEventListener("click", () => go(btn.dataset.view));
document.addEventListener("visibilitychange", () => {
  renderQuestionArrival();
  if (!document.hidden) void poll();
});
if (handoff || key) connectingLoad=beginLoading(connectionScreen()[0],
  handoff ? '기기 연결을 확인하는 중' : '데스크톱에 작업 공간을 요청하는 중',handoff ? 3 : 2);
render();
async function redeemHandoff(value,signal) {
  const response=await fetch('/api/mobile/handoff',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({handoff:value}),credentials:'omit',referrerPolicy:'no-referrer',signal});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'연결 QR 코드가 만료됐습니다.');
  return result.key;
}
async function connectScannedQR(code,signal) {
  const deadline=AbortSignal.any?.([signal,AbortSignal.timeout(18000)])||signal;
  const nextKey=code.kind==='handoff'?await redeemHandoff(code.secret,deadline):code.secret;
  if(typeof nextKey!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(nextKey))throw Error('휴대폰 연결 QR 코드를 확인해 주세요.');
  const response=await fetch('/api/mobile/state',{headers:{Authorization:'Bearer '+nextKey},credentials:'omit',referrerPolicy:'no-referrer',signal:deadline});
  const locked=response.status===403&&response.headers.get('content-type')?.startsWith('application/json')&&
    (await response.json().catch(()=>null))?.locked===true;
  if(!response.bodyUsed)await response.body?.cancel().catch(()=>{});
  if(!response.ok&&!locked)throw Error('오래됐거나 사용할 수 없는 QR 코드입니다. 컴퓨터에서 코드를 다시 띄워 주세요.');
  if(signal.aborted)return;
  try{sessionStorage.setItem(keyStorage,nextKey);}catch{}
  if(isHomeScreenApp()||rememberDevice){
    try{localStorage.setItem(rememberedKeyStorage,nextKey);localStorage.setItem(rememberFlag,'1');rememberDevice=true;}
    catch{showNotice('현재 연결을 사용할 수 있습니다. 이 기기에서 연결을 저장할 공간을 확인해 주세요.','error');}
  }
  key=nextKey;
  gate=null;
  if(!data) {
    connectingLoad=beginLoading(connectionScreen()[0],'기기 연결을 확인하는 중',3);
    connectingLoad.advance('데스크톱에 작업 공간을 요청하는 중');
  }
  render();
  void poll();
}
async function initialize(){
  if(handoff){
    try{
      key=await redeemHandoff(handoff,AbortSignal.timeout(18000));
      try{sessionStorage.setItem(keyStorage,key);if(rememberDevice)localStorage.setItem(rememberedKeyStorage,key)}catch{}
      connectingLoad?.advance('데스크톱에 작업 공간을 요청하는 중');
    }catch(e){key=null;connectingLoad?.discard();connectingLoad=undefined;showNotice(e.message, "error")}finally{handoff=null;render();}
  }
  if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js',{scope:'/'}).catch(()=>{});
  void poll();
}
void initialize();
if('serviceWorker' in navigator)navigator.serviceWorker.addEventListener('message',event=>{if(event.data?.type==='flowrium:notification'){go('assistant');void poll();}});
setInterval(() => void poll(), 2000);
