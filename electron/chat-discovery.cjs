const fs = require('node:fs/promises');
const os = require('node:os');
const { samePath, relativePath } = require('./path-boundary.cjs');
const path = require('node:path');
const { UUID, createJSON, readJSON, projectDirectory, copySession } = require('./project-store.cjs');
const { isSubagent, readThread, stable } = require('./codex-transfer-data.cjs');
const { importedSession } = require('./codex-transfer-record.cjs');
const { materialize } = require('./codex-transfer-attachments.cjs');

function known(runtime, id) {
  return runtime.store.visibleSessions().some(session=>[session.threadId,session.sourceThreadId,
    session.codexLink?.sourceThreadId,session.desktopThread?.threadId].includes(id));
}

async function link(runtime, project, row, context, earliest, accountOnly) {
  const {store,controller} = runtime;
  const {path:folder,codexNameLink:binding}=project;
  const current = () => {
    runtime.guard(context.owner,context.revision,context.epoch);
    if (!store.state.projects.includes(project) || controller.trashRuntime.isBusy())
      throw Error('연결할 프로젝트나 대화의 상태가 바뀌었습니다.');
    if(accountOnly&&(!samePath(project.path,folder)||project.codexNameLink?.owner!==binding.owner||project.codexNameLink?.id!==binding.id))
      throw Error('연결할 Codex 프로젝트가 바뀌었습니다.');
  };
  const guard = () => {
    current();
    if(known(runtime,row.id))throw Error('이미 연결한 대화입니다.');
  };
  guard();
  if (runtime.isBusy()) return false;
  if(accountOnly){
    const result=await runtime.client.request('thread/list',{
      cwd:project.path,includedThreadIds:[row.id],limit:1,archived:false,useStateDbOnly:true,currentAccountOnly:true,
    });
    guard();
    if(!result.data?.some(candidate=>candidate.id===row.id && candidate.createdAt===row.createdAt &&
      typeof candidate.cwd==='string' && samePath(candidate.cwd,project.path)))return false;
  }
  const thread=await readThread(runtime.client,row.id,project.path);
  guard();
  if(!Number.isSafeInteger(thread.createdAt)||thread.createdAt<earliest)return false;
  if(thread.projectId && thread.projectId!==(row.projectId||project.codexNameLink?.id))return false;
  if(row.projectId && !thread.projectId)return false;
  const data=await runtime.snapshot(row.id,project.path,false,context,thread);
  guard();
  if (runtime.isBusy()||runtime.options.foregroundBusy?.()||!data.messages.some(message=>message.role==='user')) return false;
  const finish = runtime.beginRefresh();
  runtime.busy = true;
  try {
    const archivePath=await runtime.archive(project,data,context);
    const media=await materialize(store,project,data,guard,{resolveHistoryBase:id=>runtime.historyThread(id,data,context)});
    data.messages=media.messages;
    const session=importedSession({project,data,targetId:row.id,mode:'linked',ownerHash:context.owner,deviceHash:await runtime.device(),archivePath});
    if ((await controller.trashRuntime.excludedThreadIds()).has(row.id)) return false;
    guard();
    store.state.sessions.unshift(session);
    try {await store.save({beforePublish:current});}
    catch(error){store.state.sessions=store.state.sessions.filter(item=>item!==session);throw error;}
    runtime.guard(context.owner,context.revision,context.epoch);
    controller.emitEvent({type:'session',sessionId:session.id,session:copySession(session)});
    return true;
  } finally {runtime.busy=false;finish();}
}

async function discoveryState(runtime, context, key) {
  const since = Math.floor(Date.now()/1000);
  const device = await runtime.device();
  const directory = path.join(runtime.base, 'codex-discovery');
  await projectDirectory(directory);
  const file = path.join(directory, context.owner + '-' + context.revision + '-' + device + '.json');
  try { await createJSON(file, {since}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const saved = await readJSON(file);
  const registeredSince = Number.isSafeInteger(saved.since) && saved.since > 0 ? Math.min(since, saved.since) : since;
  runtime.guard(context.owner,context.revision,context.epoch);
  return {key, since, registeredSince, cursor:null, retry:new Map(), projectRetry:new Map()};
}

async function ensureDiscovery(runtime, context) {
  const key=JSON.stringify([context.owner,context.revision,context.epoch]);
  if (runtime.discovery?.key!==key) {
    // Older local history does not carry a verified account identity. It can
    // still be explicitly linked in Settings. Never adopt another account's history.
    runtime.discovery=await discoveryState(runtime,context,key);
  }
  return runtime.discovery;
}

function within(root, location) {
  const relative=relativePath(root,location);
  return relative!== '..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
}

async function automaticDirectory(root, runtime, localId) {
  if(typeof root!=='string'||!path.isAbsolute(root)||root.length>4096||root.includes('\0'))return;
  const folder=await fs.realpath(root);
  if(!samePath(folder,root)||samePath(folder,path.parse(folder).root)||samePath(folder,os.homedir())||
     within(runtime.base,folder)||folder.slice(path.parse(folder).root.length).split(path.sep).some(part=>part.startsWith('.')))return;
  const temporary=within(await fs.realpath(os.tmpdir()),folder);
  if(temporary&&!runtime.options.allowTemporaryProjects)return;
  const protectedRoots=process.platform==='win32'
    ? [process.env.SystemRoot,process.env.ProgramFiles,process.env.ProgramData,process.env.APPDATA,process.env.LOCALAPPDATA]
    : ['/System','/Applications','/Library','/etc','/private/etc','/usr'];
  if(!temporary&&protectedRoots.some(location=>location&&within(location,folder)))return;
  if(!(await fs.stat(folder)).isDirectory())return;
  const existing=await readJSON(path.join(folder,'.flowrium','project.json'),{maxBytes:4096}).catch(error=>{
    if(error.code!=='ENOENT')throw error;
  });
  if(existing && existing.id!==localId)return;
  return folder;
}

async function discoverDesktopProjects(source, onAdd) {
  if(source?.status!=='supported')return;
  const {runtime,context}=source, {store,controller}=runtime, trash=controller.trashRuntime;
  if(!trash||runtime.isBusy()||trash.isBusy()||runtime.options.canRegisterProject?.()===false)return;
  if(!source.remote.length)return;
  const state=await ensureDiscovery(runtime,context), now=Date.now();
  for(const [id,until] of state.projectRetry)if(until<=now)state.projectRetry.delete(id);
  const candidates=[];
  for(const row of source.remote){
    const root=row?.roots?.length===1 && row.roots[0]?.path;
    const name=typeof row?.name==='string' ? row.name.trim() : '';
    if(typeof root==='string'&&name&&name.length<=140&&typeof row.id==='string'&&row.id&&row.id.length<=300&&
       !/[\0\r\n]/u.test(row.id)&&Number.isSafeInteger(row.createdAt)&&row.createdAt>=state.registeredSince&&
       !state.projectRetry.has(row.id)&&!store.state.projects.some(project=>samePath(project.path,root))&&
       !source.remote.some(other=>other!==row&&other.roots?.some(candidate=>typeof candidate?.path==='string'&&samePath(candidate.path,root))))
      candidates.push({row,root,name});
  }
  if(!candidates.length)return;
  const excluded=await trash.sync.excludedProjectRoots(context,await runtime.device());
  let additions=0;
  for(const {row,root,name} of candidates) {
    if(additions>=4||runtime.isBusy()||trash.isBusy()||runtime.options.foregroundBusy?.())break;
    source.guard();
    if(excluded.some(folder=>samePath(folder,root)))continue;

    const localId=stable('flowrium:codex-project:'+context.owner+':'+row.id);
    try {
      const folder=await automaticDirectory(root,runtime,localId);
      source.guard();
      if(!folder){state.projectRetry.set(row.id,now+30_000);continue;}
      if(runtime.isBusy()||trash.isBusy()||runtime.options.foregroundBusy?.())break;
      const check=()=>{
        source.guard();
        if(trash.isBusy())throw Error('프로젝트를 삭제하거나 복원하는 중입니다.');
      };
      const complete=runtime.beginRefresh();
      runtime.busy=true;
      try {
        const project=await store.addProject(folder,{codexRegistration:{localId,link:{owner:context.owner,id:row.id,name}},check});
        source.guard();
        if(project.codexNameLink?.id===row.id){
          additions++;
          source.matches.set(project.id,row);
          onAdd(project);
        }
      } finally {
        runtime.busy=false;
        complete();
      }
    } catch(error) {
      source.guard();
      state.projectRetry.set(row.id,now+30_000);
      if(!['ENOENT','EACCES','EPERM'].includes(error.code))throw error;
    }
  }
}

async function discoverProjectThreads(rows,context,runtime,page={}) {
  const {store,controller}=runtime;
  if (!controller.trashRuntime || runtime.isBusy() || controller.trashRuntime.isBusy()) return;
  const state=await ensureDiscovery(runtime,context), now=Date.now();
  for (const [id,until] of state.retry) if (until<=now) state.retry.delete(id);
  let batch=rows;
  if (page.nextCursor && state.cursor && page.params) {
    const next=await runtime.client.request('thread/list',{...page.params,cursor:state.cursor});
    if (!Array.isArray(next.data)) throw Error('Codex 대화 목록을 읽지 못했습니다.');
    batch=rows.concat(next.data);
    state.cursor=next.nextCursor && next.nextCursor!==state.cursor && next.data.some(r=>r.updatedAt>=state.registeredSince)?next.nextCursor:null;
  } else state.cursor=page.nextCursor || null;
  const excluded=await controller.trashRuntime.excludedThreadIds();
  let count=0;
  for (const row of batch) {
    if (count>=4) break;
    if (!row || !UUID.test(row.id) || !Number.isSafeInteger(row.createdAt) || row.createdAt<state.registeredSince || typeof row.cwd!=='string' || !row.cwd ||
        row.ephemeral || isSubagent(row) || /^flowrium(?:_|$)/i.test(row.originator || '') ||
        excluded.has(row.id) || state.retry.has(row.id) || known(runtime,row.id)) continue;
    const matching=store.state.projects.filter(p=>samePath(p.path,row.cwd));
    if (matching.length!==1) continue;
    const binding=matching[0].codexNameLink;
    if (binding && (binding.owner!==context.owner || row.projectId && row.projectId!==binding.id)) continue;
    const accountOnly=row.createdAt<state.since && (!binding || binding.id!==row.projectId);
    let earliest=state.registeredSince;
    if (accountOnly) {
      // Codex Desktop can group a thread by its folder without saving projectId.
      // Accept older path-only rows only from a currently verified registration
      // and only after both account discovery and the project's own creation.
      const registered=page.projectMatches?.get(matching[0].id);
      if(row.projectId || !binding || registered?.id!==binding.id ||
          !Number.isSafeInteger(registered.createdAt) || row.createdAt<registered.createdAt)continue;
      earliest=Math.max(earliest,registered.createdAt);
    }
    count++;
    try {if (!(await link(runtime,matching[0],row,context,earliest,accountOnly))) state.retry.set(row.id,now+(accountOnly?30_000:4000));}
    catch(error) {
      runtime.guard(context.owner,context.revision,context.epoch);
      state.retry.set(row.id,now+30_000);
      if (!(controller.trashRuntime.isBusy() || known(runtime,row.id))) throw error;
    }
  }
}
module.exports={discoverDesktopProjects,discoverProjectThreads};
