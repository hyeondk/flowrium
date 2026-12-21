const { samePath: sameFilesystemPath } = require('./path-boundary.cjs');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {pages,samePath}=require('./history.cjs');
const {projectDirectory,createJSON,readJSON,UUID}=require('./project-store.cjs');
const D=require('./codex-transfer-data.cjs');
const {mergeMessages,assertNoClaudeSourceIdCollision,isLocalClaude}=require('./codex-transfer-merge.cjs');
const {materialize}=require('./codex-transfer-attachments.cjs');
const {readArchive,saveSharedArchive}=require('./codex-transfer-archive.cjs');
const clone=v=>structuredClone(v),now=()=>new Date().toISOString();
const roots=['cli','vscode','appServer','unknown'];
const catalogTimeoutMs=45_000;
const {importedSession,checkImportSize:importSize}=require('./codex-transfer-record.cjs');
class CodexTransfer {
 constructor(store,controller,options={}){this.store=store;this.controller=controller;this.client=options.readClient||(controller.client instanceof require('./codex.cjs').CodexClient?new (require('./codex.cjs').CodexClient)({...controller.client.options,maxProtocolLineBytes:128*1024*1024}):controller.client);this.ownsClient=this.client!==controller.client;this.options=options;this.base=path.dirname(store.file);this.directory=path.join(this.base,'codex-transfers');this.plans=new Map();this.busy=false;this.closed=false;controller.codexTransfer=this;
  for(const name of ['action','preview','apply','refresh','receipts','readOriginal']){
   const operation=this[name].bind(this),exclusive=['preview','apply','refresh'].includes(name);
   this[name]=async(...args)=>{
    const context=this.context();
    this.guard(context.owner,context.revision,context.epoch);
    while(name==='refresh' && this.refreshDone) await this.refreshDone;
    this.guard(context.owner,context.revision,context.epoch);
    if(exclusive && this.isBusy())throw Error('대화 연결을 처리 중입니다. 끝난 뒤 다시 확인해 주세요.');
    const completion=exclusive?Promise.withResolvers():null;
    if(exclusive){this.operation=true;this.operationDone=completion.promise;}
    const finish=name==='refresh' ? this.beginRefresh() : undefined;
    try{
     const result=await operation(...args);
     this.guard(context.owner,context.revision,context.epoch);
     return result;
    }finally{if(exclusive){this.operation=false;this.operationDone=null;completion.resolve();}finish?.();}
   };
  }
 }
 beginRefresh(){
  const done=Promise.withResolvers();
  this.refreshDone=done.promise;
  return ()=>{this.refreshDone=null;done.resolve();};
 }
 async waitForRefresh(){
  const context=this.context();
  while(this.refreshDone)await this.refreshDone;
  this.guard(context.owner,context.revision,context.epoch);
 }
 revision(){return this.options.accountRevision?.()??0;}
 owner(){return D.hash(String(this.options.accountOwner?.()??this.revision()));}
 context(){return{owner:this.owner(),revision:this.revision(),epoch:this.options.stateEpoch?.()??0};}
 guard(owner,revision,epoch=this.options.stateEpoch?.()??0){if(epoch!==(this.options.stateEpoch?.()??0)||this.closed||this.options.canRun?.()===false||owner!==this.owner()||revision!==this.revision())throw Error('계정이나 잠금 상태가 바뀌었습니다. 다시 확인해 주세요.');}
 async ready(allowRuns=false){if(this.busy||!allowRuns&&this.options.isBusy?.())throw Error('진행 중인 작업을 마친 뒤 대화를 연결해 주세요.');const {owner,revision,epoch}=this.context();this.guard(owner,revision,epoch);await this.client.start(this.store.state.settings.codexPath);const account=await this.client.request('account/read',{refreshToken:false});if(await this.controller.accountObserved?.(account.account))throw Error('연결 계정이 바뀌었습니다. 다시 대화를 선택해 주세요.');if(account.account?.type!=='chatgpt')throw Error('ChatGPT 계정으로 로그인한 뒤 대화를 연결해 주세요.');this.guard(owner,revision,epoch);return{owner,revision,epoch};}
 async recover(context){this.guard(context.owner,context.revision,context.epoch);if(!this.ownsClient)throw Error('대용량 원문은 전용 읽기 연결에서 다시 확인해 주세요.');this.client.close();await this.client.start(this.store.state.settings.codexPath);const account=await this.client.request('account/read',{refreshToken:false});if(await this.controller.accountObserved?.(account.account)||account.account?.type!=='chatgpt')throw Error('연결 계정이 바뀌었습니다. 다시 확인해 주세요.');this.guard(context.owner,context.revision,context.epoch);}
 snapshot(threadId,folder,forcedActive,context,thread,options={}){
  const check=()=>this.guard(context.owner,context.revision,context.epoch);
  const client={request:async(method,params)=>{check();const result=await this.client.request(method,params);check();return result;}};
  return D.snapshot(client,threadId,folder,forcedActive,{...options,thread,recover:()=>this.recover(context)});
 }
 async device(){if(this.deviceHash)return this.deviceHash;const file=path.join(this.base,'codex-device.json');let value;try{value=await readJSON(file);}catch(error){if(error.code!=='ENOENT')throw error;value={version:1,id:randomUUID()};await fs.mkdir(this.base,{recursive:true});try{await createJSON(file,value);}catch(e){if(e.code!=='EEXIST')throw e;value=await readJSON(file);}}if(value.version!==1||!UUID.test(value.id))throw Error('이 기기의 대화 연결 정보를 확인해 주세요.');return this.deviceHash=D.hash(value.id);}
 async action(input){if(!input||typeof input!=='object'||Array.isArray(input))throw Error('대화 연결 요청을 확인해 주세요.');
  if(input.action==='status')return{busy:this.isBusy(),progress:this.progress&&{...this.progress},plans:this.plans.size,linked:this.store.state.sessions.filter(s=>s.codexLink?.mode==='linked').length,copies:this.store.state.sessions.filter(s=>s.codexLink?.mode==='copy').length};
  if(input.action==='receipts')return this.receipts();
  if(input.action==='readOriginal')return this.readOriginal(input.receiptId,input.threadId);
  if(input.action==='preview')return this.preview(input);
  if(input.action==='apply')return this.apply(input);
  if(input.action==='sync'&&!input.force&&this.options.foregroundBusy?.())return {sync:'deferred'};
  if(input.action==='sync')return require('./chat-sync.cjs').sync(this,input.sessionId,input.force===true);
  if(input.action==='openDesktop')return require('./chat-sync.cjs').openDesktop(this,input.sessionId);
  if(input.action==='refresh')return this.refresh(input.sessionId,{externalFinished:input.externalFinished===true,background:input.background===true});
  throw Error('지원하는 대화 연결 작업을 선택해 주세요.');
 }
 async discoverProjects(client,check){
  const found=new Map(), folders=new Map(), temporary=await fs.realpath(os.tmpdir());
  const pathKey=folder=>process.platform==='darwin'?folder.normalize('NFC'):process.platform==='win32'?folder.toLowerCase():folder;
  const localNames=new Map(this.store.state.projects.filter(p=>p.path).map(p=>[pathKey(p.path),p.name]));
  const within=(root,folder)=>{
   const relative=path.relative(root,folder);
   return relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);
  };
  const find=async(source,name)=>{
   check();
   if(!folders.has(source))folders.set(source,D.canonical(source).catch(()=>undefined));
   const folder=await folders.get(source);
   check();
   if(!folder||within(this.base,folder)||!this.options.allowTemporaryProjects&&within(temporary,folder)||
     folder.split(path.sep).some(part=>['.flowrium','.flowrium-tmp'].includes(part.toLowerCase())))return;
   const key=pathKey(folder),existing=found.get(key);
   if(existing)return existing;
   const safeName=typeof name==='string'&&name.trim()&&name.length<=300?name:path.basename(folder)||folder;
   const project={key:folder,name:localNames.get(key)||safeName,path:folder,threads:new Map()};
   found.set(key,project);
   this.progress.projects=found.size;
   return project;
  };
  let registered=[];
  try{registered=await pages(client,'project/list',{limit:100,sortKey:'position',sortDirection:'asc'});}
  catch(error){if(error.rpcCode!==-32601&&!/experimentalApi|experimental api|not supported/i.test(error.rpcMessage||''))throw error;}
  for(const project of registered){
   if(!Array.isArray(project?.roots))continue;
   for(const root of project.roots)await find(root?.path,project.roots.length===1?project.name:undefined);
  }
  for(const archived of [false,true]){
   const threads=await this.listThreads(client,archived);
   for(const thread of threads){
    if(/^flowrium(?:_|$)/i.test(thread.originator||''))continue;
    let threadId;
    try{threadId=D.id(thread.id);}catch{continue;}
    const project=await find(thread.cwd);
    if(project&&!project.threads.has(threadId)){
     project.threads.set(threadId,thread.details);
     this.progress.threads++;
    }
   }
  }
  return [...found.values()];
 }
 listThreads(client,archived,cwd){
  return pages(client,'thread/list',{...(cwd&&{cwd}),archived,limit:100,sortKey:'updated_at',sortDirection:'desc',sourceKinds:roots,modelProviders:['openai'],useStateDbOnly:true},thread=>{
   if(!thread||thread.ephemeral||D.isSubagent(thread)||typeof thread.cwd!=='string'||thread.cwd.length>20000)return [];
   return [{id:thread.id,cwd:thread.cwd,originator:String(thread.originator||'').slice(0,30),details:this.describeThread(thread)}];
  });
 }
 describeThread(thread){
  return {
   title:String(thread.name||thread.preview||'제목 없는 대화').slice(0,300),
   createdAt:D.at(thread.createdAt),updatedAt:D.at(thread.updatedAt),active:D.active(thread),
  };
 }
 async projects(input,client,check){
  if(input.projects===undefined)return this.discoverProjects(client,check);
  const values=input.projects;
  if(!Array.isArray(values)||!values.length||values.length>200)throw Error('연결할 프로젝트를 1개에서 200개까지 선택해 주세요.');
  const out=[],seen=new Set();
  for(const value of values){
   check();
   if(!value||typeof value.name!=='string'||!value.name.trim()||value.name.length>300)throw Error('프로젝트 이름을 확인해 주세요.');
   const folder=await D.canonical(value.path),key=typeof value.key==='string'&&value.key.length<=300?value.key:folder;
   if(seen.has(key)||out.some(project=>sameFilesystemPath(project.path,folder)))throw Error('같은 프로젝트 폴더가 중복되었습니다.');
   seen.add(key);
   const threads=new Map();
   if(value.threadIds!==undefined){
    if(!Array.isArray(value.threadIds)||value.threadIds.length>10000)throw Error('프로젝트의 대화 목록을 확인해 주세요.');
    for(const threadId of new Set(value.threadIds.map(D.id))){
     try{threads.set(threadId,this.describeThread(await D.readThread(client,threadId,folder)));}
     catch(error){
      check();
      threads.set(threadId,{title:'읽지 못한 대화',createdAt:now(),updatedAt:now(),active:false,error:String(error.message)});
     }
    }
   }else{
    for(const archived of [false,true])for(const thread of await this.listThreads(client,archived,folder)){
     if(samePath(thread.cwd,folder))threads.set(D.id(thread.id),thread.details);
    }
   }
   out.push({key,name:value.name,path:folder,threads});
  }
  return out;
 }
 async preview(input){
  this.progress={phase:'discover',projects:0,threads:0};
  let timer;
  try{
   const context=await this.ready(true),deadline=Date.now()+catalogTimeoutMs;
   const timeoutError=()=>Error('Codex 프로젝트와 대화 목록을 받아오는 데 시간이 걸리고 있습니다. 잠시 뒤 다시 찾아 주세요.');
   const check=()=>{
    this.guard(context.owner,context.revision,context.epoch);
    if(Date.now()>=deadline)throw timeoutError();
   };
   const client={request:async(method,params)=>{
    check();
    const result=await this.client.request(method,params,Math.max(1,deadline-Date.now()));
    check();
    return result;
   }};
   const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(timeoutError()),catalogTimeoutMs);});
   const catalog=await Promise.race([this.projects(input,client,check),timeout]);
   const forced=new Set((input.activeThreadIds||[]).map(D.id));
   const imported=new Set(this.store.state.sessions.flatMap(s=>[s.codexLink?.sourceThreadId,s.threadId,s.sourceThreadId]));
   const projects=[],entries=[],choices=new Map();
   for(const {threads,...project} of catalog){
    projects.push({...project,threads:threads.size});
    for(const [threadId,details] of threads){
     const active=details.active||forced.has(threadId);
     entries.push({...details,threadId,projectKey:project.key,projectName:project.name,active,imported:imported.has(threadId)});
     if(!details.error)choices.set(threadId,{project,active});
    }
   }
   check();
   const warnings=['원래 대화와 연결하면 두 앱의 새 메시지가 같은 대화에 기록됩니다. 원본의 과거 메시지는 유지됩니다.',
    '원래 앱 전용 도구는 Flowrium에서 실행할 수 없을 수 있습니다. 해당 도구가 필요한 작업은 원래 앱에서 이어가 주세요.'];
   if(input.projects===undefined)warnings.push('이 기기에 저장된 프로젝트 대화 목록입니다. 본인 계정의 대화를 확인하여 선택해 주세요.');
   const plan={id:randomUUID(),createdAt:now(),projects,entries,warnings};
   this.plans.set(plan.id,{...context,at:Date.now(),plan,projects,choices});
   while(this.plans.size>3)this.plans.delete(this.plans.keys().next().value);
   return clone(plan);
  }finally{clearTimeout(timer);this.progress=undefined;}
  }
 getPlan(id){const plan=this.plans.get(id);if(!plan||Date.now()-plan.at>3600000)throw Error('연결 미리보기 시간이 지났습니다. 다시 확인해 주세요.');this.guard(plan.owner,plan.revision,plan.epoch);return plan;}
 async historyThread(threadId,data,context){this.guard(context.owner,context.revision,context.epoch);const account=await this.client.request('account/read',{refreshToken:false});if(await this.controller.accountObserved?.(account.account))throw Error('연결 계정이 바뀌었습니다. 다시 대화를 선택해 주세요.');this.guard(context.owner,context.revision,context.epoch);const response=await this.client.request('thread/read',{threadId:D.id(threadId),includeTurns:false}),thread=response.thread;if(!thread||![threadId,data.thread.id].includes(thread.id)||!samePath(thread.cwd,data.thread.cwd)||thread.ephemeral||D.isSubagent(thread))throw Error('선택한 대화의 기반 기록인지 확인하지 못했습니다.');this.guard(context.owner,context.revision,context.epoch);return thread;}
 async archive(project,data,context=this.context()){
  const check=()=>this.guard(context.owner,context.revision,context.epoch);
  const root=path.join(project.path,'.flowrium'),base=path.join(root,'codex-source'),dir=path.join(base,D.hash(data.thread.id));
  for(const folder of [root,base,dir]){check();await projectDirectory(folder);}
  const file=await saveSharedArchive(dir,data.data,check);
  return path.relative(project.path,file).split(path.sep).join('/');
 }
 async readArchive(file){return readArchive(file);}
 async apply(input){const context=await this.ready(),plan=this.getPlan(input.planId);const mode=input.mode||'linked';if(input.retryAttachments!==undefined&&typeof input.retryAttachments!=='boolean')throw Error('첨부 다시 확인 형식을 확인해 주세요.');if(!['linked','copy'].includes(mode))throw Error('대화 연결 방식을 확인해 주세요.');
  if(input.threadIds!==undefined&&!Array.isArray(input.threadIds))throw Error('연결할 대화 목록을 확인해 주세요.');
  const ids=input.threadIds===undefined?(input.projectKeys===undefined?plan.plan.entries.map(e=>e.threadId):[]):[...new Set(input.threadIds.map(D.id))];
  if(ids.some(id=>!plan.choices.has(id)))throw Error('읽을 수 있는 대화를 선택해 주세요.');
  const available=new Set(plan.projects.map(project=>project.key));
  if(input.projectKeys!==undefined&&(!Array.isArray(input.projectKeys)||input.projectKeys.some(key=>!available.has(key))))throw Error('연결할 프로젝트 목록을 확인해 주세요.');
  const selected=new Set([...(input.projectKeys||[]),...ids.map(id=>plan.choices.get(id).project.key)]);
  if(!selected.size)throw Error('프로젝트 또는 읽을 수 있는 대화를 선택해 주세요.');
  this.busy=true;this.progress={phase:'apply',completed:0,total:ids.length};
  const receipt={id:randomUUID(),at:now(),ownerHash:context.owner,mode,projects:0,imported:0,updated:0,skipped:0,failed:0,entries:[],warnings:[],attachments:{copied:0,recovered:0,missing:0}};const receiptRoot=path.join(this.directory,receipt.id);try{
  await projectDirectory(this.directory);await projectDirectory(receiptRoot);await createJSON(path.join(receiptRoot,'receipt.json'),{...receipt,status:'applying'});const deviceHash=await this.device();
  const projects=new Map();for(const p of plan.projects){if(!selected.has(p.key))continue;this.guard(context.owner,context.revision,context.epoch);const project=await this.store.addProject(p.path);const live=this.store.project(project.id);if(live.name!==p.name){live.name=p.name;await this.store.save();}projects.set(p.key,live);receipt.projects++;}
  for(const threadId of ids){let result;try{this.guard(context.owner,context.revision,context.epoch);const choice=plan.choices.get(threadId),project=projects.get(choice.project.key);let existing=this.store.state.sessions.find(s=>s.projectId===project.id&&(s.codexLink?.sourceThreadId===threadId&&s.codexLink.mode===mode||mode==='linked'&&(s.threadId===threadId||!s.codexLink&&s.sourceThreadId===threadId)));
    if(existing&&(this.controller.runs.has(existing.id)||this.controller.editingSessions.has(existing.id)||existing.compacting))throw Error('Flowrium에서 실행 중인 대화입니다. 작업을 마친 뒤 다시 연결해 주세요.');
    const data=await this.snapshot(threadId,project.path,choice.active,context);this.guard(context.owner,context.revision,context.epoch);
    if(existing?.codexLink&&(mode==='copy'||existing.codexLink.snapshotHash===data.contentHash&&!input.retryAttachments)){receipt.skipped++;receipt.entries.push({threadId,sessionId:existing.id,projectId:project.id,status:'skipped'});continue;}
    if(existing)assertNoClaudeSourceIdCollision(existing.messages,data.messages);
    let targetId=threadId;
    if(mode==='copy'){if(data.active&&!data.lastCompleteTurnId)throw Error('아직 완료된 작업이 없어 독립 사본을 만들 수 없습니다. 원래 작업이 끝난 뒤 다시 복사해 주세요.');const fork=await this.client.request('thread/fork',{threadId,excludeTurns:true,cwd:project.path,...(data.active?{lastTurnId:data.lastCompleteTurnId}:{})});targetId=D.id(fork.thread?.id);if(targetId===threadId)throw Error('독립 사본 식별자가 원본과 같습니다.');this.guard(context.owner,context.revision,context.epoch);}
    const unchanged=existing?.codexLink?.snapshotHash===data.contentHash,archivePath=unchanged?existing.codexLink.archivePath:await this.archive(project,data,context);const media=await materialize(this.store,project,data,()=>this.guard(context.owner,context.revision,context.epoch),{resolveHistoryBase:id=>this.historyThread(id,data,context)});receipt.attachments.copied+=media.copied;receipt.attachments.recovered+=media.recovered;receipt.attachments.missing+=media.missing;data.messages=media.messages;data.warnings.push(...media.warnings);if(unchanged&&input.retryAttachments&&!media.copied){receipt.skipped++;receipt.entries.push({threadId,sessionId:existing.id,projectId:project.id,status:'skipped'});receipt.warnings.push(...data.warnings);continue;}const old=existing&&clone(existing);const record=importedSession({project,data,existing,targetId,mode,ownerHash:context.owner,deviceHash,archivePath});const session=existing?Object.assign(existing,record):record;this.guard(context.owner,context.revision,context.epoch);if(!existing)this.store.state.sessions.unshift(session);
    try{await this.store.save();this.guard(context.owner,context.revision,context.epoch);}catch(error){if(old)Object.assign(session,old);else this.store.state.sessions=this.store.state.sessions.filter(s=>s!==session);await this.store.save().catch(()=>{});throw error;}
    this.controller.loadedThreads.delete(targetId);this.controller.emitEvent?.({type:'session',sessionId:session.id,session:clone(session)});const status=existing?'updated':'imported';receipt[status]++;result={threadId,sessionId:session.id,projectId:project.id,status};receipt.entries.push(result);receipt.warnings.push(...data.warnings);await this.writeReceipt(receiptRoot,receipt);
   }catch(error){receipt.failed++;receipt.entries.push({threadId,status:'failed',error:String(error.message)});await this.writeReceipt(receiptRoot,receipt);if(this.closed||this.options.canRun?.()===false||context.owner!==this.owner()||context.revision!==this.revision()||context.epoch!==(this.options.stateEpoch?.()??0))break;}
   finally{this.progress.completed++;}}
  await this.writeReceipt(receiptRoot,receipt);return clone(receipt);
 }finally{this.busy=false;this.progress=undefined;}}
 async writeReceipt(root,receipt){const file=path.join(root,'receipt.json'),tmp=path.join(root,randomUUID()+'.tmp');try{await fs.writeFile(tmp,JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600});await fs.rename(tmp,file);}finally{await fs.rm(tmp,{force:true});}}
 async receipts(){try{const out=[];for(const id of await fs.readdir(this.directory)){if(!UUID.test(id))continue;const record=await readJSON(path.join(this.directory,id,'receipt.json'));if(record.ownerHash===this.owner()){const {ownerHash,...safe}=record;out.push(safe);}}return out.sort((a,b)=>b.at.localeCompare(a.at));}catch(error){if(error.code==='ENOENT')return[];throw error;}}
 async readOriginal(receiptId,threadId){if(!UUID.test(receiptId))throw Error('연결 결과를 선택해 주세요.');D.id(threadId);const r=await readJSON(path.join(this.directory,receiptId,'receipt.json'));if(r.ownerHash!==this.owner())throw Error('현재 계정의 연결 결과를 선택해 주세요.');const entry=r.entries.find(e=>e.threadId===threadId&&e.sessionId);if(!entry)throw Error('보관한 대화 원문을 찾을 수 없습니다.');const session=this.store.session(entry.sessionId);require('./codex-transfer-link.cjs').validateLink(session.codexLink);const project=this.store.project(session.projectId);const file=path.join(project.path,...session.codexLink.archivePath.split('/'));const data=await this.readArchive(file);if(D.hash(data)!==path.basename(file,'.json'))throw Error('보관한 원문의 검증값이 다릅니다.');if(data.length>8*1024*1024)throw Error('큰 원문은 프로젝트의 codex-source 폴더에서 확인해 주세요.');return{text:data.toString('utf8'),sha256:D.hash(data)};}
 async resolveLinkedThread(session,project,context){
  const sourceId=D.id(session.codexLink.sourceThreadId);
  if(session.threadId && session.threadId!==sourceId)throw Error('대화 연결이 원본과 일치하지 않습니다. 프로젝트 대화 연결에서 원본을 다시 선택해 주세요.');
  if(session.threadId)return;
  // Portable project revisions retain the link, but omit this installation's thread binding.
  await D.readThread(this.client,sourceId,project.path);
  this.guard(context.owner,context.revision,context.epoch);
  if(this.store.session(session.id)!==session)throw Error('대화가 변경되었습니다. 다시 확인해 주세요.');
  session.threadId=sourceId;
  try{await this.store.save();}catch(error){delete session.threadId;throw error;}
  this.guard(context.owner,context.revision,context.epoch);
  this.controller.emitEvent?.({type:'session',sessionId:session.id,session:clone(session)});
 }
 async refresh(sessionId,options={}){
  const context=await this.ready(true),session=this.store.session(D.id(sessionId));
  const result=()=>options.skipResult?undefined:clone(session);
  if(!session.codexLink)throw Error('연결한 Codex 대화를 선택해 주세요.');
  require('./codex-transfer-link.cjs').validateLink(session.codexLink);
  const {nativeSyncBlocked,restoreNativeMessages}=require('./chat-sync.cjs');
  const checkIdle=()=>{
   if(nativeSyncBlocked(this,session))throw Object.assign(Error('실행 중인 대화는 끝난 뒤 갱신해 주세요.'),{code:'NATIVE_SYNC_DEFERRED'});
  };
  checkIdle();
  if(session.codexLink.mode!=='linked')return result();
  if(session.codexLink.ownerHash!==context.owner||session.codexLink.deviceHash!==await this.device())
   throw Error('이 대화는 원래 계정과 기기에서 다시 연결해 주세요.');
  checkIdle();
  this.busy=true;
  try{
   const project=this.store.project(session.projectId);
   await this.resolveLinkedThread(session,project,context);
   let thread;
   if(options.background){
    if(session.codexLink.activeAtImport)return result();
    thread=await D.readThread(this.client,session.threadId,project.path);
    this.guard(context.owner,context.revision,context.epoch);
    if(D.active(thread)||D.at(thread.updatedAt)===session.codexLink.sourceUpdatedAt)return result();
   }
   const data=await this.snapshot(session.threadId,project.path,false,context,thread);
   this.guard(context.owner,context.revision,context.epoch);
   if(data.active){
    if(options.background)return result();
    throw Object.assign(Error('다른 앱에서 이 대화가 실행 중입니다. 해당 작업을 마친 뒤 다시 확인해 주세요.'),{code:'THREAD_ACTIVE'});
   }
   if(session.codexLink.activeAtImport&&!options.externalFinished){
    if(options.background)return result();
    throw Error('가져올 때 원래 앱에서 실행 중이었습니다. 작업이 끝난 뒤 연결 새로고침을 눌러 주세요.');
   }
   if(data.contentHash===session.codexLink.snapshotHash&&!session.codexLink.activeAtImport)return result();
   checkIdle();
   assertNoClaudeSourceIdCollision(session.messages,data.messages);
   const archivePath=data.contentHash===session.codexLink.snapshotHash?session.codexLink.archivePath:await this.archive(project,data,context);
   const media=await materialize(this.store,project,data,()=>this.guard(context.owner,context.revision,context.epoch),{resolveHistoryBase:id=>this.historyThread(id,data,context)});
   this.guard(context.owner,context.revision,context.epoch);
   checkIdle();
   const oldMessages=session.messages,oldTitle=session.title,oldDate=session.updatedAt,oldLink=session.codexLink;
   const localClaude=new Map(oldMessages.filter(isLocalClaude).map(message=>[message.id,message]));
   const nextMessages=mergeMessages(oldMessages,media.messages).map(message=>localClaude.get(message.id)||message);
   const title=String(session.pendingThreadName||data.thread.name||data.thread.preview||oldTitle).slice(0,300);
   const sourceUpdatedAt=D.at(data.thread.updatedAt);
   const appliedDate=Date.parse(sourceUpdatedAt)>Date.parse(oldDate)?sourceUpdatedAt:oldDate;
   const link={...oldLink,activeAtImport:false,sourceUpdatedAt,snapshotHash:data.contentHash,archivePath,sourceMessageIds:data.messages.map(m=>m.id)};
   Object.assign(session,{messages:nextMessages,title,updatedAt:appliedDate,codexLink:link});
   try{
    importSize(session);
    await this.store.save();
   }catch(error){
    session.messages=restoreNativeMessages(oldMessages,session.messages);
    if(session.title===title)session.title=oldTitle;
    if(session.updatedAt===appliedDate)session.updatedAt=oldDate;
    if(session.codexLink===link)session.codexLink=oldLink;
    throw error;
   }
   this.guard(context.owner,context.revision,context.epoch);
   this.controller.loadedThreads.delete(session.threadId);
   this.controller.emitEvent?.({type:'session',sessionId:session.id,session:clone(session)});
   return result();
  }finally{this.busy=false;}
 }
 bindNative(session,threadId,cwd){require('./chat-sync.cjs').bindNative(this,session,threadId,cwd);}
 async beforeSend(sessionId,options={}){
  const session=this.store.session(sessionId);
  if(session.codexLink?.mode!=='linked')return;
  const {probe,nativeSyncBlocked}=require('./chat-sync.cjs');
  const checkIdle=()=>{if(nativeSyncBlocked(this,session))throw Error('실행 중인 대화는 끝난 뒤 이어가 주세요.');};
  checkIdle();
  if(session.threadId && session.threadId===session.codexLink.sourceThreadId) {
   await this.waitForRefresh();
   const context=await this.ready(true);
   const cwd=this.store.project(session.projectId).path;
   if(session.codexLink.ownerHash!==context.owner||session.codexLink.deviceHash!==await this.device()||session.threadId!==session.codexLink.sourceThreadId)throw Error('연결 계정이나 원본 대화가 바뀌었습니다.');
   const latest=await probe(this,session,context,cwd);
   this.guard(context.owner,context.revision,context.epoch);
   checkIdle();
   if(latest.active)throw Object.assign(Error('다른 앱에서 이 대화의 작업이 진행 중입니다.'),{code:'THREAD_ACTIVE'});
   if(options.waitingForWriter && latest.stamp && !session.codexLink.activeAtImport && session.codexLink.sourceUpdatedAt===D.at(latest.thread.updatedAt))return;
  }
  await this.refresh(sessionId,{externalFinished:true,skipResult:true});
 }
 liveTurn(session){return require('./chat-sync.cjs').liveTurn(this,session);}
 liveView(session){return require('./chat-sync.cjs').liveView(this,session);}
 contextUsage(session){return require('./chat-sync.cjs').contextUsage(this,session);}
 isBusy(){return this.busy||!!this.operation;}
 async shutdown(){this.closed=true;await require('./chat-sync-monitor.cjs').stop(this);while(this.busy||this.operation)await new Promise(resolve=>setTimeout(resolve,20));if(this.ownsClient)this.client.close();}
}
function registerCodexTransfer(register,store,controller,options={}){const runtime=new CodexTransfer(store,controller,options);register('codexTransferAction',input=>runtime.action(input));require('./chat-sync-monitor.cjs').start(runtime);return runtime;}
module.exports={registerCodexTransfer,CodexTransfer};
