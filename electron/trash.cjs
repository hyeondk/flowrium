const fs=require('node:fs/promises'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {projectDirectory,readJSON,createJSON,UUID,validateSession}=require('./project-store.cjs');
const {pages,samePath}=require('./history.cjs');
const D=require('./codex-transfer-data.cjs');
const {samePath:sameFilesystemPath}=require('./path-boundary.cjs');
const clone=value=>structuredClone(value),stamp=()=>new Date().toISOString(),hash=value=>createHash('sha256').update(value).digest('hex');
const MAX_BYTES=128*1024*1024,MAX_PURGE_BYTES=512*1024*1024;
class TrashRuntime{
 constructor(store,controller,options={}){this.store=store;this.controller=controller;this.options=options;this.directory=path.join(path.dirname(store.file),'trash-v1');this.plans=new Map();this.busy=false;controller.trashRuntime=this;this.sync=new (require("./trash-sync.cjs").TrashSync)(this);}
 context(){return{owner:hash(String(this.options.accountOwner?.()??this.options.accountRevision?.()??0)),revision:this.options.accountRevision?.()??0,epoch:this.options.stateEpoch?.()??0};}
 guard(context){const current=this.context();if(this.options.canRun?.()===false||context.owner!==current.owner||context.revision!==current.revision||context.epoch!==current.epoch)throw Error('계정이나 잠금 상태가 바뀌었습니다. 다시 확인해 주세요.');}
 isBusy(){return this.busy;}
 excludedThreadIds(){return this.sync.excluded();}
 syncNative(...args){return this.sync.sync(...args);}
 async folder(owner){await projectDirectory(this.directory);const directory=path.join(this.directory,owner);await projectDirectory(directory);return directory;}
 async write(entry,create=false){const file=path.join(await this.folder(entry.owner),entry.id+'.json');if(create)return createJSON(file,entry,{maxBytes:MAX_BYTES});const previous=await readJSON(file,{maxBytes:MAX_BYTES});if(previous.id!==entry.id||previous.owner!==entry.owner)throw Error('휴지통 기록이 바뀌었습니다. 원본을 보존했습니다.');const temporary=file+'.'+randomUUID()+'.tmp';try{await fs.writeFile(temporary,JSON.stringify(entry),{flag:'wx',mode:0o600});await fs.rename(temporary,file);}finally{await fs.rm(temporary,{force:true});}}
 async read(id,context){if(!UUID.test(id||''))throw Error('휴지통 항목을 선택해 주세요.');const value=await readJSON(path.join(await this.folder(context.owner),id+'.json'),{maxBytes:MAX_BYTES});if(value.version!==1||value.id!==id||value.owner!==context.owner||!['project','session'].includes(value.kind)||!value.project||!UUID.test(value.project.id)||typeof value.project.path!=='string'||!path.isAbsolute(value.project.path)||typeof value.title!=='string'||value.title.length>300||typeof value.project.name!=='string'||!Number.isFinite(Date.parse(value.deletedAt))||!['prepared','deleted','restored'].includes(value.status)||!value.native||!['keep','archive','delete'].includes(value.native.mode)||!['kept','completed','failed','partial'].includes(value.native.status)||!['roots','descendants','completed','archivedIds'].every(key=>Array.isArray(value.native[key])))throw Error('휴지통 기록을 확인해 주세요. 원본을 보존했습니다.');if(value.kind==='session')validateSession(value.session,value.project.id);const permitted=new Set([...value.native.roots,...value.native.descendants].map(row=>row.id));if(value.native.archivedIds.some(threadId=>typeof threadId!=='string'||!permitted.has(threadId)))throw Error('휴지통의 원래 대화 목록을 확인해 주세요.');return value;}
 view(entry){return{id:entry.id,kind:entry.kind,title:entry.title,projectName:entry.project.name,deletedAt:entry.deletedAt,native:entry.native.mode,nativeStatus:entry.native.status,notice:entry.notice,...(entry.restoredAt&&{restoredAt:entry.restoredAt})};}
 target(kind,id){if(!['session','project'].includes(kind)||!UUID.test(id||''))throw Error('삭제할 프로젝트 또는 대화를 선택해 주세요.');if(kind==='project'){const project=this.store.state.projects.find(p=>p.id===id);if(!project)throw Error('연결한 프로젝트를 선택해 주세요.');return{kind,id,title:project.name,project,sessions:this.store.state.sessions.filter(s=>s.projectId===id)};}const session=this.store.session(id);return{kind,id,title:session.title,project:this.store.project(session.projectId),sessions:[session]};}
 idle(target){if(this.controller.codexTransfer?.isBusy()||this.controller.history?.pending.has(target.project.id))throw Error('대화 연결 작업을 마친 뒤 삭제해 주세요.');for(const session of target.sessions){if(this.controller.runs.has(session.id)||this.controller.editingSessions.has(session.id)||session.compacting||this.controller.messageQueue?.busy.has(session.id))throw Error('실행 중인 대화는 삭제할 수 없습니다. 먼저 작업을 중지해 주세요.');if(this.store.peekSession(session.id)&&this.controller.messageQueue?.pending(session.id))throw Error('대기 지시를 취소하거나 완료한 뒤 대화를 삭제해 주세요.');}if(this.options.isProjectBusy?.(target.project.id))throw Error('프로젝트에서 실행 중인 작업을 마친 뒤 삭제해 주세요.');}
 fingerprint(target){return hash(JSON.stringify({project:target.project,sessions:target.sessions.map(s=>({id:s.id,title:s.title,updatedAt:s.updatedAt,threadId:s.threadId,codexLink:s.codexLink,desktopThread:s.desktopThread,queuedMessages:s.queuedMessages,messages:s.messages.length}))}));}
 async nativeImpact(target,context){
  const sessions=target.sessions.filter(s=>s.codexLink?.mode==='linked'||!s.codexLink&&s.desktopThread);
  if(!sessions.length)return{available:false,reason:'원래 Codex와 직접 연결된 대화가 없습니다.',roots:[],descendants:[],notice:'ChatGPT 웹 대화의 동기 삭제는 지원하지 않습니다.'};
  const transfer=this.controller.codexTransfer;if(!transfer)throw Error('Codex 대화 연결 기능을 먼저 준비해 주세요.');
  const connected=await transfer.ready(true),device=await transfer.device();this.guard(context);
  const client=transfer.client,roots=[],descendants=new Map(),rootIds=new Set(sessions.map(s=>s.threadId)),missing=[],folders=new Map();
  for(const session of sessions){
   const link=session.codexLink;
   const authorized=link?link.ownerHash===connected.owner&&link.deviceHash===device&&link.sourceThreadId===session.threadId
    :session.desktopThread.ownerHash===connected.owner&&session.desktopThread.threadId===session.threadId;
   if(!session.threadId||!authorized)throw Error('원래 계정과 기기에서 연결한 대화만 원본을 처리할 수 있습니다.');
   const cwd=link?target.project.path:session.desktopThread.cwd;
   if(typeof cwd!=='string'||!path.isAbsolute(cwd))throw Error('연결한 작업 폴더를 확인해 주세요.');
   folders.set(session.threadId,cwd);
  }
  const archivedRoots=new Set();
  for(const cwd of new Set(folders.values())){
   for(const row of await pages(client,'thread/list',{cwd,archived:true,limit:100,modelProviders:[],useStateDbOnly:true})){
    if(rootIds.has(row.id))archivedRoots.add(row.id);
   }
   this.guard(context);
  }
  for(const session of sessions){
   const cwd=folders.get(session.threadId);
   let thread;
   try{thread=await D.readThread(client,session.threadId,cwd);}
   catch(error){
    if(!await this.absentThread(client,session.threadId,error,context))throw error;
    missing.push({id:session.threadId,title:session.title});continue;
   }
   this.guard(context);roots.push({id:thread.id,title:thread.name||thread.preview||session.title,archived:archivedRoots.has(thread.id),active:D.active(thread)});
   for(const archived of [false,true])for(const row of await pages(client,'thread/list',{ancestorThreadId:thread.id,archived,limit:100,modelProviders:[],useStateDbOnly:true})){
    if(!row||typeof row.id!=='string'||!row.parentThreadId||row.ephemeral)throw Error('함께 처리되는 하위 대화 목록을 확인하지 못했습니다. 원본은 보존됩니다.');
    descendants.set(row.id,{id:row.id,title:row.name||row.preview||'하위 작업 대화',parentId:row.parentThreadId,archived,active:D.active(row)});if(descendants.size>5000)throw Error('하위 대화가 많아 한 번에 처리할 수 없습니다. 원래 Codex에서 확인해 주세요.');
   }
  }
  for(const item of descendants.values()){let parent=item.parentId;const visited=new Set([item.id]);while(!rootIds.has(parent)){if(visited.has(parent)||!descendants.has(parent))throw Error('하위 대화의 연결 관계를 확인하지 못했습니다.');visited.add(parent);parent=descendants.get(parent).parentId;}}
  const affected=new Set([...rootIds,...descendants.keys()]),selected=new Set(target.sessions.map(s=>s.id));
  if(this.store.visibleSessions().some(s=>!selected.has(s.id)&&(affected.has(s.threadId)||s.codexLink?.mode==='linked'&&affected.has(s.codexLink.sourceThreadId))))throw Error('다른 Flowrium 항목도 같은 원본과 연결되어 있습니다. 해당 연결을 먼저 정리해 주세요.');
  if([...roots,...descendants.values()].some(item=>item.active))throw Error('원래 Codex 또는 하위 작업 대화가 실행 중입니다. 작업을 마친 뒤 다시 확인해 주세요.');
  this.guard(context);return{available:roots.length>0,missing,ownerHash:connected.owner,deviceHash:device,...(!roots.length&&{reason:'현재 계정의 일반 목록과 보관 목록에서 원본을 찾지 못했습니다. 이 기기의 항목은 휴지통으로 옮길 수 있습니다.'}),roots:[...new Map(roots.map(r=>[r.id,r])).values()],descendants:[...descendants.values()],notice:'원래 Codex 대화와 그 대화에서 자동 생성된 하위 작업 대화에 함께 적용됩니다. 영구 삭제한 원본은 복원할 수 없습니다. 별도로 만든 분기는 이 목록에 없으면 대상이 아닙니다.',client};
 }
 async absentThread(client,id,error,context){
  const {catalog,missingThread}=require('./trash-sync.cjs');if(!missingThread(error,id))return false;
  for(const archived of [false,true]){
   const rows=await catalog(client,'thread/list',{archived,sourceKinds:['cli','vscode','exec','appServer','unknown'],useStateDbOnly:true,modelProviders:[]},()=>this.guard(context));
   if(rows.has(id))return false;
  }
  this.guard(context);return true;
 }
 signature(impact){return hash(JSON.stringify([...impact.roots,...impact.descendants,...(impact.missing||[]).map(r=>({...r,missing:true}))].map(r=>({missing:r.missing,id:r.id,parentId:r.parentId,archived:r.archived,active:r.active})).sort((a,b)=>a.id.localeCompare(b.id))));}
 localKey(entry){return entry.kind+':'+entry.project.id+':'+(entry.kind==='session'?entry.session.id:entry.project.id);}
 async trashDirectory(context){this.guard(context);const directory=await this.folder(context.owner),stat=await fs.lstat(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||!sameFilesystemPath(await fs.realpath(directory),directory))throw Error('휴지통 저장 위치가 바뀌었습니다. 자료를 보존했습니다.');this.guard(context);return{directory,dev:stat.dev,ino:stat.ino};}
 async purgeSnapshot(id,context){const directory=await this.trashDirectory(context),file=path.join(directory.directory,id+'.json');if(!UUID.test(id||''))throw Error('휴지통 항목을 선택해 주세요.');const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_BYTES)throw Error('휴지통 기록이 일반 파일이 아니거나 읽기 한도를 넘었습니다. 자료를 보존했습니다.');const handle=await fs.open(file,require('node:fs').constants.O_RDONLY|(require('node:fs').constants.O_NOFOLLOW||0));let bytes;try{const before=await handle.stat();if(before.dev!==stat.dev||before.ino!==stat.ino||before.size!==stat.size)throw Error('휴지통 기록이 변경됐습니다. 다시 확인해 주세요.');bytes=await handle.readFile();const after=await handle.stat();if(after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||after.mtimeMs!==before.mtimeMs)throw Error('휴지통 기록이 변경됐습니다. 다시 확인해 주세요.');}finally{await handle.close();}const entry=await this.read(id,context);if(hash(JSON.stringify(entry))!==hash(JSON.stringify(JSON.parse(bytes.toString('utf8')))))throw Error('휴지통 기록이 변경됐습니다. 다시 확인해 주세요.');this.guard(context);return{entry,file,directory,sha256:hash(bytes),bytes:bytes.length};}
 async purgeRecords(context){const folder=await this.trashDirectory(context),names=(await fs.readdir(folder.directory)).filter(name=>/^[a-f0-9-]{36}\.json$/i.test(name)).sort();if(names.length>2000)throw Error('휴지통 기록이 한 번의 안전 확인 범위를 넘었습니다. 삭제하지 않고 자료를 보존했습니다.');const rows=[];let bytes=0;for(const name of names){const row=await this.purgeSnapshot(name.slice(0,-5),context);bytes+=row.bytes;if(bytes>MAX_PURGE_BYTES)throw Error('휴지통 확인 자료가 512MB를 넘었습니다. 원본을 보존했으며 항목을 나누어 확인해 주세요.');rows.push(row);}return rows;}
 purgeVisible(entry){const present=entry.kind==='session'?this.store.peekSession(entry.session.id):this.store.state.projects.find(p=>p.id===entry.project.id);return entry.status==='deleted'||entry.status==='prepared'&&!present;}
 purgeIdle(entry){const ids=new Set(entry.kind==='session'?[entry.session.id]:(Array.isArray(entry.bindings)?entry.bindings.map(binding=>binding.id):[])),current=this.store.visibleSessions().filter(session=>ids.has(session.id)||session.projectId===entry.project.id);for(const id of ids)if(this.controller.runs.has(id)||this.controller.editingSessions.has(id)||this.controller.messageQueue?.busy.has(id))throw Error('실행 중인 대화는 영구 삭제할 수 없습니다. 먼저 작업을 중지해 주세요.');this.idle({project:entry.project,sessions:current});}
 purgeReferences(records,selected){const chosen=new Set(selected.map(row=>row.entry.id)),attachments=new Set(),archives=new Set(),othersAttachments=new Set(),othersArchives=new Set();
  const collect=(session,projectId,files,originals)=>{for(const message of session.messages||[])for(const file of message.attachments||[])files.add(projectId+':'+file.id);if(session.codexLink?.archivePath)originals.add(projectId+':'+session.codexLink.archivePath);};
  for(const row of records)if(row.entry.kind==='session')collect(row.entry.session,row.entry.project.id,chosen.has(row.entry.id)?attachments:othersAttachments,chosen.has(row.entry.id)?archives:othersArchives);
  const live=this.store.visibleSessions();for(const session of live)collect(session,session.projectId,othersAttachments,othersArchives);
  const keys=new Set(selected.map(row=>this.localKey(row.entry))),activeCopies=live.filter(session=>keys.has('session:'+session.projectId+':'+session.id)).length+this.store.state.projects.filter(project=>keys.has('project:'+project.id+':'+project.id)).length;
  const revision=hash(JSON.stringify(live.map(session=>({id:session.id,projectId:session.projectId,title:session.title,updatedAt:session.updatedAt,codexLink:session.codexLink,attachments:(session.messages||[]).flatMap(message=>message.attachments||[])})).sort((a,b)=>a.id.localeCompare(b.id))));
  return{attachmentReferences:attachments.size,sharedAttachmentReferences:[...attachments].filter(id=>othersAttachments.has(id)).length,originalArchives:archives.size,sharedOriginalArchives:[...archives].filter(id=>othersArchives.has(id)).length,activeCopies,retainedProjectFolders:new Set(selected.map(row=>row.entry.project.id)).size,projectConnections:new Set(selected.filter(row=>row.entry.kind==='project').map(row=>row.entry.project.id)).size,revision};
 }
 purgeFingerprint(records,references){return hash(JSON.stringify({records:records.map(row=>({id:row.entry.id,sha256:row.sha256})),references}));}
 async purgeNative(entry,context){
  if(entry.kind!=='session'||entry.native.mode!=='archive'||entry.native.status!=='completed'||!entry.native.archivedIds.includes(entry.session.threadId)||this.present('session',entry.session.id))return;
  const target={kind:'session',id:entry.session.id,project:entry.project,title:entry.title,sessions:[entry.session]};
  const impact=await this.nativeImpact(target,context);
  if(impact.roots.length!==1||!impact.roots[0].archived)return;
  return impact;
 }
 async purgePreview(input){const context=this.context();this.guard(context);await this.store.syncConversationOwner();if(!['selected','all'].includes(input.scope))throw Error('휴지통 정리 범위를 선택해 주세요.');if(input.scope==='selected'&&(!Array.isArray(input.ids)||!input.ids.length||input.ids.length>500||new Set(input.ids).size!==input.ids.length||input.ids.some(id=>!UUID.test(id||''))))throw Error('영구 삭제할 휴지통 항목을 선택해 주세요.');if(input.scope==='all'&&input.ids!==undefined)throw Error('휴지통 비우기 범위를 다시 확인해 주세요.');const records=await this.purgeRecords(context),visible=records.filter(row=>this.purgeVisible(row.entry)),requested=input.scope==='all'?visible:input.ids.map(id=>{const row=visible.find(row=>row.entry.id===id);if(!row)throw Error('휴지통 목록이 바뀌었습니다. 현재 목록에서 다시 선택해 주세요.');return row;}),keys=new Set(requested.map(row=>this.localKey(row.entry))),selected=records.filter(row=>input.scope==='all'||requested.includes(row)||row.entry.status!=='deleted'&&keys.has(this.localKey(row.entry)));
  for(const row of selected)this.purgeIdle(row.entry);const references=this.purgeReferences(records,selected),token=randomUUID(),confirmation=input.scope==='all'?'휴지통 비우기':requested.length===1?requested[0].entry.title:'영구 삭제',result={token,scope:input.scope,entries:requested.map(row=>this.view(row.entry)),records:selected.length,historicalRecords:selected.filter(row=>row.entry.status==='restored').length,unfinishedRecords:selected.filter(row=>!requested.includes(row)&&row.entry.status==='prepared').length,bytes:selected.reduce((sum,row)=>sum+row.bytes,0),confirmation,references,notice:'이 기기의 선택한 휴지통 기록과 복원 사본을 영구 삭제합니다. 이 휴지통에서 되돌릴 수 없습니다. 프로젝트 작업 폴더 / 첨부 원본 / 보관 원문 / 원래 Codex와 ChatGPT 대화는 삭제하지 않습니다.'};const nativeSignatures={},codexTargets=[];
  for(const {entry} of requested){
   try{const impact=await this.purgeNative(entry,context);if(impact){nativeSignatures[entry.id]=this.signature(impact);codexTargets.push(...impact.roots,...impact.descendants);}}
   catch{this.guard(context);}
  }
  result.codexTargets=[...new Map(codexTargets.map(row=>[row.id,row])).values()];
  this.guard(context);this.plans.set(token,{type:'purge',nativeSignatures,context,expires:Date.now()+5*60000,scope:input.scope,ids:requested.map(row=>row.entry.id),selectedIds:selected.map(row=>row.entry.id),fingerprint:this.purgeFingerprint(records,references),confirmation});return result;
 }
 async purge(input){const plan=this.plans.get(input.token);if(!plan||plan.type!=='purge'||plan.expires<Date.now())throw Error('영구 삭제 확인이 만료됐습니다. 범위와 영향을 다시 확인해 주세요.');this.guard(plan.context);if(input.acknowledged!==true||input.confirmText!==plan.confirmation)throw Error('복원할 수 없음을 확인하고 지정 문구를 정확히 입력해 주세요.');await this.store.syncConversationOwner();const records=await this.purgeRecords(plan.context),selected=records.filter(row=>plan.selectedIds.includes(row.entry.id));if(selected.length!==plan.selectedIds.length||this.purgeFingerprint(records,this.purgeReferences(records,selected))!==plan.fingerprint)throw Error('휴지통이나 자료 참조가 변경됐습니다. 삭제 영향을 다시 확인해 주세요.');for(const row of selected)this.purgeIdle(row.entry);this.plans.delete(input.token);const deletedIds=[],failed=[];
  for(const row of selected){try{this.guard(plan.context);this.purgeIdle(row.entry);const actual=await this.purgeSnapshot(row.entry.id,plan.context);if(actual.sha256!==row.sha256||actual.directory.dev!==row.directory.dev||actual.directory.ino!==row.directory.ino)throw Error('휴지통 기록이 변경돼 보존했습니다.');this.guard(plan.context);if(input.deleteCodexOriginals&&plan.nativeSignatures[row.entry.id]){
      const impact=await this.purgeNative(row.entry,plan.context);
      if(!impact||this.signature(impact)!==plan.nativeSignatures[row.entry.id])throw Error('원래 대화의 보관 상태나 하위 대화가 바뀌었습니다. 범위를 다시 확인해 주세요.');
      this.guard(plan.context);await impact.client.request('thread/delete',{threadId:impact.roots[0].id});this.guard(plan.context);
    }
    await this.sync.retainBeforePurge(row.entry,plan.context);this.guard(plan.context);await fs.unlink(actual.file);deletedIds.push(row.entry.id);}catch(error){try{this.guard(plan.context);}catch{throw Error('계정이나 잠금 상태가 바뀌어 정리를 중지했습니다. 이미 처리한 '+deletedIds.length+'개 기록은 복원할 수 없습니다. 현재 계정에서 다시 확인해 주세요.');}failed.push({id:row.entry.id,title:row.entry.title,message:error.code==='EACCES'||error.code==='EPERM'?'파일 권한으로 삭제하지 못했습니다. 기록을 보존했습니다.':String(error.message)});}}
  this.guard(plan.context);return{deletedIds,failed,notice:failed.length?'휴지통 기록 '+deletedIds.length+'개를 영구 삭제하고 '+failed.length+'개는 처리하지 못했습니다. 남은 항목을 다시 확인해 주세요.':'휴지통 기록 '+deletedIds.length+'개를 영구 삭제했습니다. '+(input.deleteCodexOriginals&&Object.keys(plan.nativeSignatures).length?'선택에 포함된 보관 원본을 Codex에서도 영구 삭제했습니다.':'원래 대화와 프로젝트 파일은 보존했습니다.')};
 }
 present(kind,id){return kind==='session'?this.store.peekSession(id):this.store.state.projects.find(project=>project.id===id);}
 async previousRemoval(kind,id,context){
  if(!['project','session'].includes(kind)||!UUID.test(id||'')||this.present(kind,id))return;
  const records=await this.purgeRecords(context);
  return records.map(row=>row.entry).filter(entry=>entry.kind===kind&&(kind==='session'?entry.session.id:entry.project.id)===id&&this.purgeVisible(entry)).sort((a,b)=>b.deletedAt.localeCompare(a.deletedAt))[0];
 }
 async preview(input){const context=this.context();this.guard(context);await this.store.syncConversationOwner();for(const [id,plan] of this.plans)if(plan.expires<Date.now())this.plans.delete(id);const removed=await this.previousRemoval(input.kind,input.id,context);
  if(removed){
   const token=randomUUID(),notice='이 항목은 이미 휴지통으로 이동했습니다. 목록을 갱신하면 반영됩니다.';
   this.guard(context);this.plans.set(token,{context,expires:Date.now()+5*60000,receipt:removed.id,kind:input.kind,id:input.id});
   return {token,id:input.id,kind:input.kind,title:removed.title,projectName:removed.project.name,conversations:0,alreadyRemoved:true,notice,native:{available:false,roots:[],descendants:[],notice}};
  }
  const target=this.target(input.kind,input.id);this.idle(target);let native;try{native=await this.nativeImpact(target,context);}catch(error){this.guard(context);native={available:false,reason:String(error.message),roots:[],descendants:[],notice:'원본은 변경하지 않습니다. Flowrium 항목만 휴지통으로 옮길 수 있습니다.'};}this.guard(context);
  const transfer=this.controller.codexTransfer;
  let projectLink;
  if(target.kind==='project'&&transfer){
   let auth;try{auth=await transfer.ready(true);}catch{this.guard(context);projectLink=await this.sync.knownProject(target,context,transfer);}
   if(auth?.owner===context.owner){try{projectLink=await this.sync.project(target,transfer,context);}catch{this.guard(context);}}
  }
  let deferredArchive=false;
  if(target.kind==='session'&&!native.available&&!native.missing?.length&&transfer){
   const device=await transfer.device();const source=require('./trash-sync.cjs').binding(target.sessions[0],target.project,context.owner,device);
   if(source){
    // Only offer deferred remote mutation when the account could not connect. A
    // failed impact check on a reachable but active/ambiguous thread must stand.
    try{await transfer.ready(true);}catch{this.guard(context);deferredArchive=true;}
   }
  }
  const token=randomUUID(),{client,ownerHash,deviceHash,...safe}=native;const result={token,kind:target.kind,id:target.id,title:target.title,projectName:target.project.name,conversations:target.sessions.length,native:safe,deferredArchive,projectLink:projectLink?.name,notice:target.kind==='project'?'Flowrium의 프로젝트 연결과 목록만 휴지통으로 옮깁니다. 작업 폴더와 원래 앱의 프로젝트는 보존됩니다.':'Flowrium 대화 항목을 휴지통으로 옮깁니다. 첨부와 프로젝트 파일은 보존되며 휴지통에서 복원할 수 있습니다.'};this.plans.set(token,{context,expires:Date.now()+5*60000,kind:target.kind,id:target.id,fingerprint:this.fingerprint(target),native:safe,projectLink,deferredArchive});return result;}
 async list(){const context=this.context();this.guard(context);await this.store.syncConversationOwner();const directory=await this.folder(context.owner),result=[];for(const file of await fs.readdir(directory)){if(!/^[a-f0-9-]{36}\.json$/i.test(file))continue;const entry=await this.read(file.slice(0,-5),context),present=entry.kind==='session'?this.store.peekSession(entry.session.id):this.store.state.projects.find(p=>p.id===entry.project.id);if(entry.status==='deleted'||entry.status==='prepared'&&!present)result.push(this.view(entry));}this.guard(context);return result.sort((a,b)=>b.deletedAt.localeCompare(a.deletedAt));}
 async delete(input){
  const plan=this.plans.get(input.token);if(!plan||plan.expires<Date.now())throw Error('삭제 확인이 만료됐습니다. 대상과 영향을 다시 확인해 주세요.');this.guard(plan.context);
  if(plan.receipt){
   const entry=await this.read(plan.receipt,plan.context);this.guard(plan.context);
   if(input.native!==(plan.mode||'keep')||input.native==='delete'&&input.confirmTitle!==entry.title||this.present(plan.kind,plan.id)||!this.purgeVisible(entry))throw Error('항목 상태가 바뀌었습니다. 목록을 다시 확인해 주세요.');
   return {entry:this.view(entry),notice:plan.mode?entry.notice:'이미 휴지통에 있는 항목입니다. 목록을 갱신했습니다.'};
  }
  if(!['keep','archive','delete'].includes(input.native))throw Error('원래 대화의 처리 방법을 선택해 주세요.');const target=this.target(plan.kind,plan.id);this.idle(target);if(plan.fingerprint!==this.fingerprint(target))throw Error('확인 후 항목이 바뀌었습니다. 변경된 내용을 다시 확인해 주세요.');
  const pending=input.native==='archive'&&plan.deferredArchive;let impact;if(input.native!=='keep'&&!pending){if(!plan.native.available)throw Error('이 항목은 원래 Codex 대화를 처리할 수 없습니다.');if(input.native==='delete'&&input.confirmTitle!==target.title)throw Error(plan.kind==='session'?'대화 이름이 바뀌었습니다. 삭제 창을 다시 열어 확인해 주세요.':'영구 삭제하려면 대상 이름을 정확히 입력해 주세요.');impact=await this.nativeImpact(target,plan.context);if(this.signature(impact)!==this.signature(plan.native))throw Error('하위 대화나 보관 상태가 바뀌었습니다. 전체 영향을 다시 확인해 주세요.');}
  let projectRef;
  if(input.removeProjectRegistration){
   const transfer=this.controller.codexTransfer;if(!plan.projectLink||!transfer)throw Error('Codex 프로젝트 등록 정보를 다시 확인해 주세요.');
   let ready,actual;try{ready=await transfer.ready(true);}catch{this.guard(plan.context);actual=await this.sync.knownProject(target,plan.context,transfer);}
   if(ready?.owner===plan.context.owner)actual=await this.sync.project(target,transfer,plan.context);this.guard(plan.context);
   if(actual?.id!==plan.projectLink.id||actual.device!==plan.projectLink.device)throw Error('Codex 프로젝트 등록이 변경됐습니다.');
   projectRef=actual;
  }
  this.guard(plan.context);this.idle(target);
  const repository=this.store.repositories.get(target.project.id),entry={version:1,id:randomUUID(),owner:plan.context.owner,kind:target.kind,title:target.title,project:clone(target.project),deletedAt:stamp(),status:'prepared',...(target.kind==='project'&&{projectPosition:this.store.state.projects.indexOf(target.project)}),...(projectRef&&{syncProject:projectRef}),...(projectRef?{syncPending:'projectRemoval'}:input.native==='archive'&&target.kind==='session'?{syncPending:'archive'}:{}),native:{mode:input.native,status:input.native==='keep'?'kept':'failed',roots:impact?.roots||[],descendants:impact?.descendants||[],ownerHash:impact?.ownerHash,deviceHash:impact?.deviceHash,missing:impact?.missing?.map(row=>row.id)||[],attempted:[],completed:[],archivedIds:[]},...(target.kind==='session'?{session:clone(target.sessions[0])}:{bindings:target.sessions.filter(s=>s.threadId).map(s=>({id:s.id,threadId:s.threadId,...(s.requestReaderThreadId===s.threadId&&{requestReader:true}),...(s.codexLink?.mode==='linked'&&{linkOwner:s.codexLink.ownerHash,linkDevice:s.codexLink.deviceHash}),...(s.desktopThread&&{desktopThread:clone(s.desktopThread)}),revision:repository?.heads.get(s.id)}))})};
  // 먼저 복원 자료를 보존한다. 프로젝트 원본 폴더에는 삭제 명령을 보내지 않는다.
  await this.write(entry,true);this.guard(plan.context);
  try{if(target.kind==='session')await this.store.deleteSession(target.id);else await this.store.disconnectProject(target.id);}
  catch(error){entry.status='restored';entry.notice='삭제가 반영되지 않아 기존 항목을 유지했습니다.';await this.write(entry);throw error;}
  entry.status='deleted';await this.write(entry);
  if(impact){
   for(const root of impact.roots){try{this.guard(plan.context);entry.native.attempted.push(root.id);await this.write(entry);this.guard(plan.context);try{await impact.client.request(input.native==='archive'?'thread/archive':'thread/delete',{threadId:root.id});}catch(error){
     if(input.native!=='delete'||impact.descendants.length||!await this.absentThread(impact.client,root.id,error,plan.context))throw error;
     entry.native.missing.push(root.id);this.controller.loadedThreads.delete(root.id);await this.write(entry);continue;
    }entry.native.completed.push(root.id);this.controller.loadedThreads.delete(root.id);
    if(input.native==='archive'){if(!root.archived)entry.native.archivedIds.push(root.id);const before=new Map(impact.descendants.map(d=>[d.id,d])),archived=await pages(impact.client,'thread/list',{ancestorThreadId:root.id,archived:true,limit:100,modelProviders:[],useStateDbOnly:true});for(const row of archived)if(before.has(row.id)&&!before.get(row.id).archived)entry.native.archivedIds.push(row.id);const nowArchived=new Set(archived.map(row=>row.id));if(impact.descendants.some(row=>row.parentId===root.id&&!row.archived&&!nowArchived.has(row.id)))entry.notice='원래 Codex 대화는 보관했지만 일부 하위 대화의 보관을 확인하지 못했습니다. 원래 앱에서 해당 목록을 확인해 주세요.';}
    await this.write(entry);
   }catch(error){entry.notice='Flowrium 항목은 휴지통으로 옮겼지만 원래 Codex 처리에서 오류가 발생했습니다. '+String(error.message);break;}}
   entry.native.status=impact.roots.every(root=>entry.native.completed.includes(root.id)||entry.native.missing.includes(root.id))&&!entry.notice?'completed':entry.native.completed.length?'partial':'failed';
  }
  if(!projectRef&&entry.native.status==='completed')delete entry.syncPending;
  if(projectRef&&!projectRef.offline){try{await this.sync.removeProject(entry,plan.context,this.controller.codexTransfer);delete entry.syncPending;entry.notice='두 앱의 프로젝트 목록에서 제거했습니다. 작업 폴더와 파일은 그대로 있습니다.';}catch(error){entry.notice='Flowrium 프로젝트 연결을 해제했습니다. Codex 등록 해제는 확인이 필요합니다. '+error.message;}}
  if(projectRef?.offline)entry.notice='프로젝트를 휴지통으로 옮겼습니다. 재연결 시 같은 폴더의 기존 Codex 등록도 해제합니다.';
  if(pending)entry.notice='휴지통으로 옮겼습니다. 다시 연결되면 같은 계정의 Codex 대화도 보관합니다.';
  if(!entry.notice&&entry.native.missing.length)entry.notice='Flowrium 항목을 휴지통으로 옮겼습니다. 원래 대화 '+entry.native.completed.length+'개를 처리했고 '+entry.native.missing.length+'개는 Codex 목록에 없습니다.';
  entry.notice||=input.native==='delete'?'Flowrium 항목을 휴지통으로 옮기고 원래 Codex 대화를 영구 삭제했습니다. 복원하면 Flowrium의 독립 사본만 복원됩니다.':input.native==='archive'?'Flowrium 항목을 휴지통으로 옮기고 원래 Codex 대화를 보관했습니다. 복원하면 이번에 보관한 대화도 다시 표시합니다.':'휴지통으로 옮겼습니다. 원래 대화와 작업 폴더는 보존했습니다.';
  await this.write(entry);this.guard(plan.context);plan.receipt=entry.id;plan.mode=input.native;return{entry:this.view(entry),notice:entry.notice};
 }
 detached(session,entry){const value=clone(session),deleted=new Set(entry.native.missing||[]);if(entry.native.mode==='delete')for(const id of [...entry.native.completed,...entry.native.attempted||[]])deleted.add(id);if(deleted.has(value.threadId)||value.codexLink?.mode==='linked'&&deleted.has(value.codexLink.sourceThreadId)){delete value.threadId;delete value.desktopThread;delete value.requestReaderThreadId;if(value.codexLink)value.codexLink.mode='copy';}return value;}
 async restore(input,options={}){const context=this.context();this.guard(context);await this.store.syncConversationOwner();const entry=await this.read(input.id,context);this.guard(context);if(entry.status==='restored')throw Error('이미 복원한 항목입니다. 기존 자료를 보존했습니다.');
  if(!options.fromCodex&&entry.kind==='session'&&entry.native.mode!=='delete'&&entry.session.threadId){
   const transfer=this.controller.codexTransfer;
   if(transfer)try{
    const auth=await transfer.ready(true),device=await transfer.device(),source=require('./trash-sync.cjs').binding(entry.session,entry.project,auth.owner,device);
    if(source&&auth.owner===context.owner)try{await D.readThread(transfer.client,source.id,source.cwd);}
    catch(error){if(await this.absentThread(transfer.client,source.id,error,context)){entry.native.missing=[source.id];entry.native.archivedIds=[];entry.native.mode='delete';}}
   }catch{this.guard(context);}
  }
  let restored;if(entry.kind==='session'){if(this.store.peekSession(entry.session.id))throw Error('같은 대화가 이미 있습니다. 기존 대화를 보존했습니다.');this.store.project(entry.project.id);restored=await this.store.restoreSession(this.detached(entry.session,entry));}
  else{if(this.store.state.projects.some(p=>p.id===entry.project.id||samePath(p.path,entry.project.path)))throw Error('같은 프로젝트가 이미 연결되어 있습니다. 기존 자료를 보존했습니다.');const metadata=await readJSON(path.join(entry.project.path,'.flowrium','project.json'));if(metadata.id!==entry.project.id)throw Error('프로젝트 식별자가 바뀌었습니다. 현재 자료를 보존했습니다.');restored=await this.store.addProject(entry.project.path,{restoreIndex:entry.projectPosition});this.store.project(restored.id).name=entry.project.name;const repository=this.store.repositories.get(restored.id);for(const binding of entry.bindings||[]){const session=this.store.state.sessions.find(s=>s.id===binding.id);if(session&&repository?.heads.get(binding.id)===binding.revision){session.threadId=binding.threadId;if(binding.requestReader===true||repository.saved.get(binding.id)?.requestReaderThreadId===binding.threadId)session.requestReaderThreadId=binding.threadId;if(binding.desktopThread?.threadId===binding.threadId&&binding.desktopThread.ownerHash===context.owner)session.desktopThread=clone(binding.desktopThread);}}for(const session of this.store.state.sessions.filter(s=>s.projectId===restored.id)){const detached=this.detached(session,entry);if(!detached.threadId){delete session.threadId;delete session.desktopThread;delete session.requestReaderThreadId;}Object.assign(session,detached);for(const queued of session.queuedMessages||[])if(['queued','sending'].includes(queued.status))queued.status='cancelled';}await this.store.save();}
  let retryUnarchive=false,retryProject=false;let notice='휴지통 항목을 복원했습니다. 대기 지시는 자동 실행하지 않습니다.';
  if(!options.fromCodex&&entry.native.mode==='archive'&&entry.native.archivedIds.length){try{const transfer=this.controller.codexTransfer;if(!transfer)throw Error('Codex 연결을 확인해 주세요.');const connected=await transfer.ready(true);if(connected.owner!==entry.native.ownerHash||await transfer.device()!==entry.native.deviceHash)throw Error('원래 계정과 기기에서 보관을 해제해 주세요.');for(const threadId of [...new Set(entry.native.archivedIds)]){this.guard(context);await transfer.client.request('thread/unarchive',{threadId});}}catch(error){retryUnarchive=entry.kind==='session';notice+=' Codex 연결 후 원본 보관 해제를 다시 확인합니다. '+String(error.message);}}
  if(entry.native.mode==='delete'&&entry.native.completed.length)notice+=' 영구 삭제한 원래 Codex 대화는 돌아오지 않으며 독립 사본으로 복원했습니다.';
  else if(entry.native.mode==='delete'&&entry.native.missing?.length)notice+=' Codex 목록에 없던 원본은 독립 사본으로 복원했습니다.';
  else if(entry.native.mode==='delete'&&entry.native.attempted?.length)notice+=' 원본 영구 삭제 요청의 결과가 확인되지 않아 안전하게 독립 사본으로 복원했습니다. 원래 Codex의 상태는 직접 확인해 주세요.';
  if(entry.syncProject?.deleted&&!options.fromCodex){try{await this.sync.restoreProject(entry,context,this.controller.codexTransfer);}catch(e){retryProject=true;notice+=' 재연결 후 Codex 프로젝트 등록을 다시 확인합니다. '+e.message;}}
  if(retryProject)entry.syncPending='projectRestore';else if(retryUnarchive)entry.syncPending='unarchive';else delete entry.syncPending;
  entry.status='restored';entry.restoredAt=stamp();entry.notice=notice;await this.write(entry);this.guard(context);return{entry:this.view(entry),notice,...(entry.kind==='session'?{restoredSessionId:restored.id}:{restoredProjectId:restored.id})};
 }
 async receiveRemoval(target,context,device,threadId,missing,projectRef){
  const session=target.sessions[0],native={mode:threadId?(missing?'delete':'archive'):'keep',status:threadId?'completed':'kept',ownerHash:context.owner,deviceHash:device,roots:threadId?[{id:threadId,title:target.title,archived:!missing,active:false}]:[],descendants:[],completed:[],attempted:[],archivedIds:threadId&&!missing?[threadId]:[],missing:threadId&&missing?[threadId]:[]};
  const entry={id:randomUUID(),version:1,kind:target.kind,title:target.title,owner:context.owner,deletedAt:stamp(),status:'prepared',native,project:clone(target.project),...(target.kind==='project'&&{projectPosition:this.store.state.projects.indexOf(target.project)}),...(projectRef?{syncProject:projectRef,bindings:target.sessions.filter(s=>s.threadId).map(s=>({id:s.id,threadId:s.threadId,...(s.requestReaderThreadId===s.threadId&&{requestReader:true}),desktopThread:s.desktopThread,linkOwner:s.codexLink?.ownerHash,linkDevice:s.codexLink?.deviceHash,revision:this.store.repositories.get(target.id)?.heads.get(s.id)}))}:{session:clone(session)}),notice:projectRef?'Codex에서 프로젝트 등록을 해제해 Flowrium 휴지통으로 옮겼습니다. 프로젝트 파일은 보존됩니다.':missing?'Codex에서 삭제된 대화입니다. 휴지통의 대화 내용은 독립 사본으로 복원할 수 있습니다.':'Codex에서 보관한 대화입니다. 어느 쪽에서든 복원하면 다시 표시됩니다.'};
  await this.write(entry,true);this.guard(context);this.idle(target);
  if(this.present(target.kind,target.id)!==(threadId?session:target.project))throw Error('항목이 바뀌었습니다. 다시 확인해 주세요.');
  if(threadId){await this.store.deleteSession(session.id);this.controller.loadedThreads.delete(threadId);}else await this.store.disconnectProject(target.id);
  entry.status='deleted';await this.write(entry);this.guard(context);return entry;
 }
 async finishPendingArchive(entry,context,transfer){
  const target={kind:'session',id:entry.session.id,title:entry.title,project:entry.project,sessions:[entry.session]};
  this.idle(target);const impact=await this.nativeImpact(target,context);this.guard(context);
  if(!impact.available||impact.roots.length!==1)return;
  const approved=new Set(entry.native.descendants.map(row=>row.id));
  if(impact.descendants.some(row=>!approved.has(row.id)))return;
  const root=impact.roots[0];if(!root.archived)await transfer.client.request('thread/archive',{threadId:root.id});
  this.guard(context);
  Object.assign(entry.native,{status:'completed',ownerHash:context.owner,deviceHash:impact.deviceHash,roots:impact.roots,archivedIds:[root.id],completed:[root.id]});
  delete entry.syncPending;entry.notice='다시 연결되어 Codex 대화 보관도 완료했습니다.';await this.write(entry);
 }
 async deleteLocalSession(id){const plan=await this.preview({kind:'session',id});return this.action({action:'delete',token:plan.token,native:plan.native.available||plan.deferredArchive?'archive':'keep'});}
 async action(input){if(!input||typeof input!=='object'||Array.isArray(input))throw Error('휴지통 요청을 확인해 주세요.');if(this.busy)throw Error('삭제 또는 복원을 마친 뒤 다시 확인해 주세요.');if(input.action==='preview')return this.preview(input);if(input.action==='purgePreview')return this.purgePreview(input);if(input.action==='list')return this.list();if(!['delete','restore','purge'].includes(input.action))throw Error('지원하는 휴지통 작업을 선택해 주세요.');this.busy=true;try{return await this[input.action](input);}finally{this.busy=false;}}
}
function registerTrash(register,store,controller,options={}){const runtime=new TrashRuntime(store,controller,options);register('trashAction',input=>runtime.action(input));return runtime;}
module.exports={TrashRuntime,registerTrash};
