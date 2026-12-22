const D = require('./codex-transfer-data.cjs');
const { isDeepStrictEqual } = require('node:util');
const { samePath } = require('./path-boundary.cjs');
const { copySession, UUID } = require('./project-store.cjs');
const {withLiveTurn}=require('./mobile/live-turn.js');
const {matchExchanges,retainLocalOrder,codexMergeCandidates,isLocalClaude}=require('./codex-transfer-merge.cjs');
const {readCodexRolloutContext}=require('./codex-rollout-context.cjs');
const {allowsParallel}=require('./ai-provider.cjs');

function bindNative(runtime, session, threadId, cwd) {
  if (!threadId || session.codexLink) return;
  if (session.desktopThread?.threadId === threadId && session.desktopThread.ownerHash !== runtime.owner()) {
    throw Error('이 대화에 연결한 계정으로 로그인해 주세요.');
  }
  session.desktopThread = { threadId, cwd, ownerHash: runtime.owner() };
}

function hasNativeRun(runtime, session) {
  const runs=runtime.controller.runs;
  return allowsParallel(session,runtime.store?.state?.settings||{}) && typeof runs.forProvider==='function'
    ? Boolean(runs.forProvider(session.id,'codex')) : runs.has(session.id);
}

function nativeSyncBlocked(runtime, session) {
  return hasNativeRun(runtime,session) || runtime.controller.editingSessions.has(session.id) || session.compacting;
}

function deferred(runtime, session) {
  return runtime.isBusy() || nativeSyncBlocked(runtime,session);
}

function restoreNativeMessages(previous,current) {
  const local=current.filter(isLocalClaude);
  const before=previous.filter(isLocalClaude);
  if (before.length===local.length && before.every((row,index)=>row===local[index])) return previous;
  return retainLocalOrder(previous.filter(row=>!isLocalClaude(row)),current,local);
}

async function connection(runtime, session, context) {
  if (!session.threadId || session.codexLink?.mode === 'copy') throw Error('같은 대화로 연결한 뒤 다시 확인해 주세요.');
  const link = session.codexLink;
  if (link) {
    require('./codex-transfer-link.cjs').validateLink(link);
    if (link.ownerHash !== context.owner || link.sourceThreadId !== session.threadId || link.deviceHash !== await runtime.device()) {
      throw Error('이 대화를 연결한 계정과 기기를 확인해 주세요.');
    }
    return runtime.store.project(session.projectId).path;
  }
  if (session.desktopThread?.ownerHash !== context.owner || session.desktopThread.threadId !== session.threadId) {
    throw Error('이 기기에서 대화를 한 번 이어 쓴 뒤 확인해 주세요.');
  }
  return session.desktopThread.cwd;
}

function guardSession(runtime, session, id, context) {
  runtime.guard(context.owner, context.revision, context.epoch);
  if (runtime.store.session(session.id) !== session || session.threadId !== id) throw Error('대화가 변경되었습니다. 다시 확인해 주세요.');
}

function contextUsage(runtime,session) {
  const sample=runtime.contextSamples?.get(session);
  if(!sample||sample.threadId!==session.threadId)return session.context;
  try{runtime.guard(sample.owner,sample.revision,sample.epoch);}catch{return session.context;}
  return !session.context||sample.usage.updatedAt>=session.context.updatedAt?sample.usage:session.context;
}

async function mirrorContextUsage(runtime,session,thread,cwd,context) {
  const usage=await readCodexRolloutContext({threadId:thread.id,rolloutPath:thread.path,cwd,codexHome:runtime.options.codexHome});
  guardSession(runtime,session,thread.id,context);
  if(!usage||deferred(runtime,session))return;
  const previous=contextUsage(runtime,session);
  if(previous&&previous.updatedAt>=usage.updatedAt)return;
  runtime.contextSamples??=new WeakMap();
  runtime.contextSamples.set(session,{...context,threadId:thread.id,usage});
  runtime.controller.emitEvent({type:'contextUsage',sessionId:session.id,contextUsage:usage});
}

const unfinished = status => status === 'inProgress' || status === 'in_progress';
const recentProgress = 2 * 60_000;

async function probe(runtime, session, context, cwd, thread = undefined) {
  thread ??= await D.readThread(runtime.client, session.threadId, cwd);
  let newest;
  try {
    const page = await runtime.client.request('thread/turns/list', { threadId: thread.id, sortDirection: 'desc', limit: 1, itemsView: 'notLoaded' });
    if (!Array.isArray(page.data)) throw Error('최근 작업 기록을 확인하지 못했습니다.');
    newest = page.data[0];
  } catch (error) {
    if (error.rpcCode !== -32601 && !/(?:does not support|unsupported).*(?:pagination|method)/i.test(error.rpcMessage || '')) throw error;
    // 이전 서버는 메타데이터에 최근 작업의 종료 여부가 없으므로 전체 기록에서 확인합니다.
    return { thread, active: D.active(thread) };
  }
  guardSession(runtime, session, thread.id, context);
  // A separate official server reconstructs a live writer's unfinished turn as
  // interrupted with no completion time. It can still acquire a real final
  // status later. Never persist these intermediate frames as final history.
  const provisional=thread.status?.type==='notLoaded' && newest?.status==='interrupted' && newest.completedAt==null && newest.error==null;
  return { thread, newest, provisional, active: D.active(thread) || unfinished(newest?.status), stamp: JSON.stringify([thread.updatedAt, newest?.id, newest?.status, newest?.completedAt]) };
}

function mergeNative(local, incoming) {
  const candidates=codexMergeCandidates(local,incoming);
  const localById=new Map(candidates.map(m=>[m.id,m]));
  const byTurn=Map.groupBy(incoming,m=>m.turnId), localByTurn=new Map(), matches=new Map();
  let lastTurn;
  for(const message of candidates){
    if(message.role==='user' && message.turnId)lastTurn=message.turnId;
    const turn=message.turnId || (message.role==='assistant' && lastTurn);
    if(!turn)continue;
    const group=localByTurn.get(turn)||[];group.push(message);localByTurn.set(turn,group);
  }
  for(const [turn,saved] of localByTurn){
    const source=byTurn.get(turn)||[];
    matchExchanges(saved,source,matches);
  }
  const result=[];
  for(const item of incoming){
    const old=localById.get(item.id);
    const merged=matches.has(item.id)?matches.get(item.id):old?{...old,...item,...(require('./chat-long-request.cjs').retainsRequest(old,item)&&{text:old.text}),createdAt:old.createdAt}:item;
    if(merged)result.push(merged);
  }
  const preserved=new Set(result.map(m=>m.id));
  return retainLocalOrder(result,local,local.filter(message=>!preserved.has(message.id)));
}

async function refreshNative(runtime, session, cwd, context, thread) {
  const id = session.threadId;
  if (deferred(runtime, session)) return { sync: 'deferred' };
  const snapshot = await runtime.snapshot(id, cwd, false, context, thread,{archive:false});
  guardSession(runtime, session, id, context);
  if (snapshot.active) return { sync: 'active' };
  if (deferred(runtime,session)) return { sync: 'deferred' };
  const finishRefresh=runtime.beginRefresh();
  runtime.busy=true;
  try {
    let incoming=snapshot.messages;
    const candidates=codexMergeCandidates(session.messages,incoming);
    const remoteIds=new Set(snapshot.messages.map(m=>m.id));
    const ownedTurns=new Set(candidates.filter(m=>m.role==='user'&&!remoteIds.has(m.id)).map(m=>m.turnId));
    const externalUsers=new Set(snapshot.messages.filter(m=>m.role==='user'&&!ownedTurns.has(m.turnId)).map(m=>m.id));
    const attachments=snapshot.attachments.filter(a=>externalUsers.has(D.stable('codex-message:'+id+':'+a.key+':0')));
    if(attachments.length){
      const project=runtime.store.project(session.projectId);
      const media=await require('./codex-transfer-attachments.cjs').materialize(runtime.store,project,{...snapshot,attachments},
        ()=>guardSession(runtime,session,id,context),{resolveHistoryBase:key=>runtime.historyThread(key,snapshot,context)});
      incoming=media.messages;
    }
    guardSession(runtime, session, id, context);
    if(nativeSyncBlocked(runtime,session))return {sync:'deferred'};
    const merged=mergeNative(session.messages,incoming);
    if(isDeepStrictEqual(merged,session.messages))return {sync:'current'};
    const oldMessages = session.messages, oldDate = session.updatedAt;
    session.messages = merged;
    const appliedDate = [oldDate, D.at(snapshot.thread.updatedAt)].sort().at(-1);
    session.updatedAt = appliedDate;
    try { await runtime.store.save(); } catch (error) {
      session.messages = restoreNativeMessages(oldMessages,session.messages);
      if (session.updatedAt===appliedDate) session.updatedAt=oldDate;
      throw error;
    }
    guardSession(runtime, session, id, context);
    runtime.controller.emitEvent({ type: 'session', sessionId: session.id, session: copySession(session) });
    return { sync: 'current' };
  } finally { runtime.busy = false; finishRefresh(); }
}

function sync(runtime,sessionId,force=false,background=false){
  runtime.syncingSessions??=new Map();
  const running=runtime.syncingSessions.get(sessionId);
  if(running)return force?running.then(()=>sync(runtime,sessionId,true)):running;
  const job=syncSession(runtime,sessionId,force,background).finally(()=>runtime.syncingSessions.delete(sessionId));
  runtime.syncingSessions.set(sessionId,job);
  return job;
}

// During another application's turn only mirror items that the official
// reader has already published. Never resume the writer or start a turn.
async function mirrorActiveTurn(runtime,session,latest,cwd,context){
  const turn=latest.newest;
  if(!turn?.id || !(unfinished(turn.status)||latest.provisional) || deferred(runtime,session))return;
  const id=session.threadId;
  const part=await D.snapshot(runtime.client,id,cwd,false,{
    thread:latest.thread,turns:[turn],liveProgress:true,recover:()=>runtime.recover(context)
  });
  guardSession(runtime,session,id,context);
  if(deferred(runtime,session))return;
  runtime.liveTurns??=new WeakMap();
  const previous=liveTurn(runtime,session);
  const sameTurn=previous?.turnId===turn.id;
  const saved=sameTurn?previous.rows:session.messages.filter(m=>!isLocalClaude(m)&&m.turnId===turn.id);
  const merged=mergeNative(saved,part.messages);
  const existing=new Map(saved.map(m=>[m.id,m]));
  for(let i=0;i<merged.length;i++){
    const before=existing.get(merged[i].id);
    if(before&&before.text.length>merged[i].text.length&&before.text.startsWith(merged[i].text))merged[i]=before;
  }
  const changed=!isDeepStrictEqual(merged,saved);
  const now=Date.now();
  // The detached reader reports interruption before the original writer has
  // published its completion. Keep working while the source has recent activity.
  const recorded=part.messages.reduce((time,row)=>Math.max(time,Date.parse(row.createdAt)||0),Date.parse(D.at(turn.startedAt,''))||0);
  const lastProgressAt=Math.max(sameTurn?previous.lastProgressAt:0,latest.active||(sameTurn&&changed)?now:Math.min(now,recorded));
  const running=latest.active||latest.provisional&&now-lastProgressAt<recentProgress;
  const answerWriting=running&&part.answerWriting;
  if(sameTurn&&previous.running===running&&previous.answerWriting===answerWriting&&!changed){
    previous.lastProgressAt=lastProgressAt;
    return;
  }
  const preview={...context,threadId:id,turnId:turn.id,rows:merged,running,answerWriting,lastProgressAt,version:(previous?.version||0)+1};
  runtime.liveTurns.set(session,preview);
  runtime.controller.emitEvent({type:'externalTurn',sessionId:session.id,turnId:turn.id,turnMessages:merged,status:preview.running?'running':'pending',answerWriting});
}

function liveTurn(runtime,session){
  const preview=runtime.liveTurns?.get(session);
  if(!preview||preview.threadId!==session.threadId||hasNativeRun(runtime,session))return;
  try{runtime.guard(preview.owner,preview.revision,preview.epoch);}catch{return;}
  return preview;
}
function liveView(runtime,session){
  const preview=liveTurn(runtime,session);
  if(!preview)return session;
  const local=session.messages.filter(isLocalClaude);
  const native=withLiveTurn(session.messages.filter(m=>!isLocalClaude(m)),preview.turnId,preview.rows);
  return {...session,messages:retainLocalOrder(native,session.messages,local)};
}
function finishPreview(runtime,session){
  const preview=runtime.liveTurns?.get(session);
  if(!preview)return;
  runtime.liveTurns.delete(session);
  const rows=session.messages.filter(m=>!isLocalClaude(m)&&m.turnId===preview.turnId);
  runtime.controller.emitEvent({type:'externalTurn',sessionId:session.id,turnId:preview.turnId,turnMessages:rows,status:'idle'});

}

// On startup an imported conversation already has a complete previous
// snapshot. Check its last turn to catch updates sharing the same timestamp.
async function importedTailUnchanged(runtime,session,latest,cwd,context){
  const link=session.codexLink,turn=latest.newest;
  if(link?.mode!=='linked'||link.activeAtImport||!turn||link.sourceUpdatedAt!==D.at(latest.thread.updatedAt)||
     latest.thread.name&&latest.thread.name!==session.title)return false;
  const saved=session.messages.filter(m=>!isLocalClaude(m)&&m.turnId===turn.id);
  if(!saved.length || session.messages.findLast(m=>!isLocalClaude(m)&&m.turnId)?.turnId!==turn.id)return false;
  const part=await D.snapshot(runtime.client,session.threadId,cwd,false,{
    thread:latest.thread,turns:[turn],recover:()=>runtime.recover(context)
  });
  guardSession(runtime,session,latest.thread.id,context);
  // Attachment bytes and records are reconciled by the complete refresh.
  return !part.attachments.length && isDeepStrictEqual(mergeNative(saved,part.messages),saved);
}

async function syncSession(runtime, sessionId, force, background) {
  const session = runtime.store.session(D.id(sessionId));
  if (runtime.isBusy()) return { sync: 'deferred' };
  if (!session.threadId && session.codexLink?.mode==='linked') {
    if (deferred(runtime,session)) return {sync:'deferred'};
    try { await runtime.refresh(session.id,{background:true,skipResult:true}); }
    catch(error) { if(error.code==='NATIVE_SYNC_DEFERRED')return {sync:'deferred'};throw error; }
  }
  if (!session.threadId && deferred(runtime,session)) return {sync:'deferred'};
  const id = session.threadId;
  const context = await runtime.ready(true);
  const cwd = await connection(runtime, session, context);
  guardSession(runtime, session, id, context);
  const previousTitle=session.title;
  const thread=await D.readThread(runtime.client,id,cwd);
  await applyRemoteTitles(runtime,context,[{session,threadId:id,previousTitle,name:thread.name}]);
  if (deferred(runtime,session)) return {sync:'deferred'};
  const latest = await probe(runtime, session, context, cwd, thread);
  guardSession(runtime, session, id, context);
  await mirrorContextUsage(runtime,session,latest.thread,cwd,context);
  if (latest.active||latest.provisional) {
    await mirrorActiveTurn(runtime,session,latest,cwd,context);
    return {sync:latest.active?'active':'deferred'};
  }
  if (deferred(runtime, session)) return { sync: 'deferred' };
  runtime.syncStamps ??= new WeakMap();
  const stamp=latest.stamp&&JSON.stringify([context.owner,id,latest.stamp]);
  if (!force && stamp && !runtime.liveTurns?.has(session) && !session.codexLink?.activeAtImport && runtime.syncStamps.get(session)===stamp) return {sync:'current'};
  if(background && !force && stamp && !runtime.liveTurns?.has(session) && !runtime.syncStamps.has(session) && await importedTailUnchanged(runtime,session,latest,cwd,context)){
    runtime.syncStamps.set(session,stamp);
    return {sync:'current'};
  }
  if (session.codexLink) {
    try { await runtime.refresh(session.id, { externalFinished: true, skipResult:true }); }
    catch (error) {
      if (error.code === 'THREAD_ACTIVE') return { sync: 'active' };
      if (error.code === 'NATIVE_SYNC_DEFERRED') return { sync: 'deferred' };
      throw error;
    }
  } else {
    const result = await refreshNative(runtime, session, cwd, context, latest.thread);
    if (result.sync !== 'current') return result;
  }
  finishPreview(runtime,session);
  if(stamp)runtime.syncStamps.set(session,stamp);
  return { sync: 'current' };
}

async function openDesktop(runtime, sessionId) {
  const context = await runtime.ready(true), session = runtime.store.session(D.id(sessionId)), id = session.threadId;
  if (!UUID.test(id) || deferred(runtime, session) || runtime.controller.runs.has(session.id)) throw Error('작업이 끝난 로컬 대화를 선택해 주세요.');
  const cwd = await connection(runtime, session, context);
  await D.readThread(runtime.client, id, cwd);
  guardSession(runtime, session, id, context);
  if (deferred(runtime, session) || runtime.controller.runs.has(session.id)) throw Error('현재 작업을 마친 뒤 데스크톱에서 이어가세요.');
  if (!runtime.options.openDesktopThread) throw Error('데스크톱 앱 연결을 사용할 수 없습니다.');
  await runtime.options.openDesktopThread('codex://threads/' + id);
  return { opened: true };
}

// Read title metadata for the sidebar too. Only an attached session in the
// current account and on this device may receive a title from the catalog.
async function listingTitles(runtime, context) {
  const sessions = (runtime.store.visibleSessions?.() || runtime.store.state.sessions).filter(session =>
    session.threadId && !session.pendingThreadName && !titleWrites.has(session) &&
    (session.codexLink?.mode === 'linked' && session.codexLink.ownerHash === context.owner ||
     !session.codexLink && session.desktopThread?.ownerHash === context.owner));
  if (!sessions.length) return {};
  const hosts = new Map();
  for (const session of sessions) {
    const threadId=session.threadId,previousTitle=session.title;
    try { hosts.set(threadId,{session,threadId,previousTitle,cwd:await connection(runtime,session,context)}); }
    catch { /* A portable copy from another device has no shared local thread. */ }
  }
  const titles = [];
  for (const archived of [false,true]) {
    if (!hosts.size) break;
    let cursor;
    const cursors = new Set();
    do {
      const result = await runtime.client.request('thread/list',{archived,limit:100,sortKey:'updated_at',
        sortDirection:'desc',sourceKinds:['appServer','cli','vscode','unknown'],useStateDbOnly:true,...(cursor?{cursor}:{})});
      runtime.guard(context.owner,context.revision,context.epoch);
      if (!Array.isArray(result.data)) throw Error('Codex 대화 목록을 확인할 수 없습니다.');
      for (const row of result.data) {
        const target = hosts.get(row.id);
        if (!target || typeof row.cwd !== 'string' || !samePath(row.cwd,target.cwd)) continue;
        hosts.delete(row.id);
        titles.push({...target,name:row.name});
      }
      cursor = result.nextCursor;
      if (cursor && cursors.has(cursor)) throw Error('Codex 대화 목록의 다음 페이지를 확인할 수 없습니다.');
      if (cursor) cursors.add(cursor);
    } while (cursor && hosts.size);
  }
  await applyRemoteTitles(runtime,context,titles);
  return Object.fromEntries(sessions.map(session=>[session.id,session.title]));
}

async function receiveCatalogTitles(runtime, context, rows) {
  const byId=new Map(rows.map(row=>[row.id,row]));
  const titles=[];
  for(const session of runtime.store.visibleSessions()){
    const threadId=session.threadId, previousTitle=session.title, row=byId.get(threadId);
    if(typeof row?.name!=='string' || row.name.trim().slice(0,300)===previousTitle ||
      session.pendingThreadName || titleWrites.has(session))continue;
    let cwd;
    try { cwd=await connection(runtime,session,context); }
    catch { continue; }
    if(typeof row.cwd==='string' && samePath(row.cwd,cwd))
      titles.push({session,threadId,previousTitle,name:row.name});
  }
  return applyRemoteTitles(runtime,context,titles);
}

async function applyRemoteTitles(runtime,context,titles) {
  if(runtime.isBusy())return;
  runtime.guard(context.owner,context.revision,context.epoch);
  const changed=[];
  for(const {session,threadId,previousTitle,name:remoteName} of titles){
    const name=typeof remoteName==='string'?remoteName.trim().slice(0,300):'';
    if (!name || session.title===name || session.title!==previousTitle || session.pendingThreadName || titleWrites.has(session)) continue;
    if (runtime.store.peekSession(session.id)!==session || session.threadId!==threadId) continue;
    changed.push({session,previous:previousTitle,name});
    session.title = name;
  }
  if (changed.length) {
    try { await runtime.store.save(); }
    catch(error){for(const {session,previous,name} of changed)if(session.title===name)session.title=previous;throw error;}
    runtime.guard(context.owner,context.revision,context.epoch);
    for(const {session,name} of changed){
      if(runtime.store.peekSession(session.id)===session&&session.title===name)runtime.controller.emitEvent?.({type:'sessionTitle',sessionId:session.id,title:name});
    }
  }
}

// Native startup titles and explicit edits must arrive at Codex in the same order.
const titleWrites = new WeakMap();
function writeTitle(session, action) {
  const previous = titleWrites.get(session);
  const next = (previous || Promise.resolve()).catch(() => {}).then(action);
  titleWrites.set(session, next);
  return next.finally(() => { if (titleWrites.get(session) === next) titleWrites.delete(session); });
}

function flushInitialTitle(session, client, threadId, allowed) {
  return writeTitle(session, async () => {
    const name = session.pendingThreadName;
    if (!name || session.desktopThread?.threadId !== threadId || !allowed()) return;
    await client.request('thread/name/set', {threadId, name});
    if (session.pendingThreadName === name && allowed()) delete session.pendingThreadName;
  });
}

function rename(controller, session, name) {
  return writeTitle(session, async () => {
    if (controller.store.session(session.id) !== session || controller.editingSessions.has(session.id))
      throw Error('대화 편집을 마친 뒤 이름을 다시 저장해 주세요.');
    const runtime = controller.codexTransfer;
    const shared = session.codexLink?.mode !== 'copy';
    const run = controller.runs?.get(session.id);
    const starting = !session.codexLink && run?.creatingThread && !run.turnId;
    if (starting && (run.ownerRevision !== (controller.options?.queueOwner?.() ?? 'local') ||
        session.desktopThread && session.desktopThread.ownerHash !== runtime?.owner()))
      throw Error('이 대화를 시작한 계정으로 로그인해 주세요.');
    const linked = shared && !starting && Boolean(session.codexLink || session.desktopThread);
    if (linked) {
      if (!runtime) throw Error('Codex 연결을 확인한 뒤 대화 이름을 다시 저장해 주세요.');
      const context = await runtime.ready(true);
      if (!session.threadId && session.codexLink?.mode === 'linked') {
        const link = session.codexLink;
        require('./codex-transfer-link.cjs').validateLink(link);
        if (link.ownerHash !== context.owner || link.deviceHash !== await runtime.device())
          throw Error('이 대화를 연결한 계정과 기기를 확인해 주세요.');
        await runtime.resolveLinkedThread(session, runtime.store.project(session.projectId), context);
      }
      const id = session.threadId;
      const cwd = await connection(runtime, session, context);
      await D.readThread(runtime.client, id, cwd);
      guardSession(runtime, session, id, context);
      await runtime.client.request('thread/name/set', {threadId:id, name});
      guardSession(runtime, session, id, context);
    }
    const previous = session.title, pending = session.pendingThreadName;
    session.title = name;
    if (shared && !linked) session.pendingThreadName = name;
    else delete session.pendingThreadName;
    try {
      await controller.store.save();
    } catch (error) {
      if (session.title === name) {
        session.title = previous;
        if (pending !== undefined) session.pendingThreadName = pending;
        else delete session.pendingThreadName;
      }
      throw error;
    }
    controller.emitEvent?.({type:'session',sessionId:session.id,session:copySession(session)});
    return copySession(runtime?.liveView?.(session)||session);
  });
}

module.exports = { liveTurn, liveView, contextUsage, probe, bindNative, sync, openDesktop, mergeNative, listingTitles, receiveCatalogTitles, rename, flushInitialTitle, nativeSyncBlocked, restoreNativeMessages };
