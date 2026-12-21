// 실제 번들 app-server로 일반 / 통합 대화, 제한 프로필, 첨부, 분기, 되감기를 검증한다.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),http=require('node:http'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const {CodexClient,resolveCodex}=require('../electron/codex.cjs'),{Controller}=require('../electron/controller.cjs'),{Store}=require('../electron/store.cjs');
const {addAttachments}=require('../electron/chat-attachments.cjs'),{registerConversationTools,threadTurns}=require('../electron/conversation-tools.cjs'),{registerConversationScopes,scopeThreadParams}=require('../electron/conversation-scopes.cjs');
const {createHash}=require('node:crypto');
const {createLargeRequest}=require('./large-request-fixture.cjs');
const {readRequestSource}=require('../electron/chat-long-request.cjs');
const {itemPages,snapshot}=require('../electron/codex-transfer-data.cjs');
const {CodexTransfer}=require('../electron/codex-transfer.cjs');
const monitor=require('../electron/chat-sync-monitor.cjs');
const digest=value=>createHash('sha256').update(value).digest('hex');
const readerName='flowrium_read_current_request';
const externalRequest='Codex에서 같은 일반 대화에 추가한 요청';
const modelProbe='모델 오류와 같은 일반 대화의 복구 확인';
function longRequest(scope){
 const start=scope==='general'?'일반 대화의 머리 조건':'통합 대화의 머리 조건';
 return start+'가'.repeat(11999-start.length)+'🧭'+('한글과 그림 🚦로 확인하는 문장입니다. ').repeat(1100)+'끝 조건 '+scope;
}
function toolPage(output){
 let value=typeof output==='string'?JSON.parse(output):output;
 if(Array.isArray(value)){
  assert.equal(value.length,1);
  value=JSON.parse(value[0].text);
 }
 return value;
}
function modelReadsRequest(body,itemId,probe){
 const tools=body.tools.flatMap(t=>t.tools||[t]).map(t=>t.name);
 assert(tools.includes(readerName));
 if(probe.scope==='general'){
  assert(!tools.includes('flowrium_hub_snapshot'));
  assert(!JSON.stringify(body.input).includes('실제 프로젝트 업무'));
 }
 const scope=(body.tools||[]).find(t=>t.type==='namespace'&&t.tools?.some(v=>v.name===readerName));
 const prefix='read_'+probe.scope+'_';
 const receipt=body.input.findLast(v=>v.type==='function_call_output'&&typeof v.call_id==='string'&&v.call_id.startsWith(prefix));
 const requested=(index)=>probe.probes?probe.probes[index].page:index+1;
 if(receipt){
  const page=toolPage(receipt.output);
  assert.equal(page.page,requested(probe.parts.length));
  assert.equal(receipt.call_id,prefix+page.page);
  assert.equal(page.pages,probe.total);
  assert(page.text.length>0&&page.text.length<=12000);
  assert(!/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(page.text));
  if(probe.probes){
   assert.equal(page.sha256,probe.sha256);
   const {marker,offset}=probe.probes[probe.parts.length];
   const position=page.text.indexOf(marker);
   assert(position>=0,'선택한 부분에 지정한 표식이 있어야 합니다.');
   const start=offset-position;
   assert.equal(start,(page.page-1)*probe.pageSize);
   assert.equal(page.text,probe.text.slice(start,start+probe.pageSize),'도구가 선택한 쪽을 끝까지 전달해야 합니다.');
   probe.markers.push(page.text.slice(position,position+marker.length));
  }
  probe.parts.push(page.text);
 }
 if(probe.parts.length<(probe.probes?.length??probe.total)){
  const page=requested(probe.parts.length);
  return {id:itemId,type:'function_call',call_id:prefix+page,name:readerName,...(scope&&{namespace:scope.name}),arguments:JSON.stringify({page})};
 }
 if(!probe.probes)assert.equal(digest(probe.parts.join('')),digest(probe.text),'모델에 전달된 모든 부분이 원문과 일치해야 합니다.');
 const answer=probe.probes?probe.markers.join(' / '):probe.answer;
 return {id:itemId,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:answer,annotations:[]}]};
}
function done(c,id,expected='completed'){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{c.off('event',handler);reject(Error('대화 완료 대기 시간 초과'));},20000);function handler(e){if(e.type==='done'&&e.sessionId===id){clearTimeout(timer);c.off('event',handler);if(e.status===expected)resolve(e);else reject(Error(e.text));}}c.on('event',handler);});}
async function until(check, message){
 const deadline=Date.now()+20000;
 while(Date.now()<deadline){
  const value=await check();
  if(value)return value;
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 throw Error(message);
}
async function main(){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'flowrium-native-hub-')),folder=path.join(temp,'project'),profile=path.join(temp,'codex');
 let server,controller,client,desktop,runtime,failure;const bodies=[];let delegated=0,projectId,patchAttempted=false,longProbe,holdPeerReply;
 try{
  await fs.mkdir(folder);await fs.mkdir(profile);await fs.writeFile(path.join(folder,'protected.txt'),'원본 보존');
  server=http.createServer(async(req,res)=>{try{
   if(req.method!=='POST'||!req.url.startsWith('/v1/responses')){res.writeHead(404).end();return;}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());bodies.push(body);
   const number=bodies.length,id='resp_hub_'+number,itemId='item_'+number,names=(body.tools||[]).flatMap(t=>t.tools?t.tools.map(v=>v.name):[t.name||t.type]);
   const userContent=body.input.findLast(item=>item.role==='user')?.content;
   const desktopRequest=userContent?.some(item=>item.text===externalRequest);
   if(body.model==='gpt-5.4'&&userContent?.some(item=>item.text?.includes(modelProbe))){
    const events=[{type:'response.created',response:{id,status:'in_progress'}},{type:'response.failed',response:{id,status:'failed',error:{code:'model_not_found',message:'Unavailable'}}}];
    res.writeHead(200,{'Content-Type':'text/event-stream'}).end(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
    return;
   }
   if(!desktopRequest)for(const name of ['exec_command','write_stdin','shell','spawn_agent','web_search','flowrium_chat_send','flowrium_memory_save','read_file','list_dir','view_image'])assert(!names.includes(name),'제한 대화의 외부 실행 도구: '+name);
   if(desktopRequest&&holdPeerReply){
    holdPeerReply.started=true;
    await holdPeerReply.release.promise;
   }
   const namespace=(body.tools||[]).find(t=>t.type==='namespace'&&t.tools?.some(v=>v.name==='flowrium_hub_snapshot'));
   const integrated=names.includes('flowrium_hub_snapshot'),outputs=body.input.filter(v=>v.type==='function_call_output');let item;
   if(longProbe)item=modelReadsRequest(body,itemId,longProbe);
   else if(JSON.stringify(body.input).includes('차단시도')&&!patchAttempted){patchAttempted=true;item={id:itemId,type:'custom_tool_call',call_id:'blocked-patch',name:'apply_patch',input:'*** Begin Patch\n*** Update File: '+path.join(folder,'protected.txt')+'\n@@\n-원본 보존\n+변경 시도\n*** End Patch'};}
   else if(integrated&&outputs.length<2){const name=outputs.length?'flowrium_hub_delegate':'flowrium_hub_snapshot';item={id:itemId,type:'function_call',call_id:'hub_call_'+outputs.length,name,...(namespace?{namespace:namespace.name}:{}),arguments:JSON.stringify(outputs.length?{projectId,title:'승인할 업무',text:'테스트 프로젝트 수정 요청'}:{query:''})};}
   else item={id:itemId,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'범위 검증 응답 '+number,annotations:[]}]};
   const events=[{type:'response.created',response:{id,status:'in_progress'}},{type:'response.output_item.added',output_index:0,item:{...item,...(item.type==='function_call'?{arguments:''}:{content:[]})}},{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:20,output_tokens:10,total_tokens:30}}}];
   res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});res.end(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
  }catch(e){failure=e;console.error(e.message);res.writeHead(500).end();}});
  await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
  const base='http://127.0.0.1:'+server.address().port+'/v1';
  await fs.writeFile(path.join(profile,'config.toml'),['cli_auth_credentials_store = "file"','model = "gpt-5.5"','[model_providers.flowrium_test]','name = "Flowrium local test"','base_url = '+JSON.stringify(base),'wire_api = "responses"','env_key = "FLOWRIUM_OFFLINE_KEY"','supports_websockets = false','[analytics]','enabled = false',''].join('\n'));
  const descriptor=await resolveCodex();assert(descriptor);
  client=new CodexClient({descriptor,spawn:(cmd,args,options)=>spawn(cmd,[...args,'-c','model_provider="flowrium_test"'],{...options,env:{...options.env,CODEX_HOME:profile,FLOWRIUM_OFFLINE_KEY:'synthetic-local-only',OPENAI_BASE_URL:base}})});
  const nativeRequest=client.request.bind(client);
  // 인증 자체는 별도 검사한다. 합성 계정 응답으로 Controller를 통과시키고 모든 대화 RPC는 실제 app-server에 보낸다.
  client.request=(method,params,...rest)=>method==='account/read'?Promise.resolve({account:{type:'chatgpt',planType:'test'}}):nativeRequest(method,params,...rest);
  const store=new Store(path.join(temp,'app'));await store.load();const project=await require('./project-trust-fixture.cjs').addTrustedFixtureProject(store,folder);projectId=project.id;await store.createSession(project.id,{title:'실제 프로젝트 업무'});await store.saveSettings({model:'gpt-5.5'});
  controller=new Controller(store,{client,canRun:()=>true,queueOwner:()=>0,applicationTools:()=>{throw Error('제한 대화에서 프로젝트 도구를 가져오면 안 됩니다.');}});
  desktop=new CodexClient(client.options);
  runtime=new CodexTransfer(store,controller,{readClient:client,codexHome:profile,accountOwner:()=>0,canRun:()=>true});
  controller.on('event',event=>{if(event.type==='error')console.error(event.text);});
  const handlers=new Map(),register=(name,fn)=>handlers.set(name,fn);registerConversationScopes(register,store,controller,{accountRevision:()=>0,workflowAction:async input=>{assert.equal(input.action,'request');assert.equal(input.projectId,project.id);delegated++;return{id:'test-proposal',status:'pending'};}});registerConversationTools(register,controller);
  const general=await handlers.get('createHubConversation')({scope:'general'}),hub=await handlers.get('createHubConversation')({scope:'integrated'}),edit=handlers.get('editConversation');
  await edit(general.id,{action:'preferences',preferences:{sandbox:'danger-full-access',approval:'on-request',networkAccess:true}});
  const attachments=await addAttachments(store,general.projectId,[{name:'근거.txt',type:'text/plain',bytes:Buffer.from('명시적 첨부 근거 ABC')},{name:'화면.png',type:'image/png',bytes:require('./chat-fixtures.cjs').png}]);
  async function send(id,text,extra={}){const completed=done(controller,id);await Promise.all([completed,controller.send({sessionId:id,text,mode:'build',...extra})]);if(failure)throw failure;}
  await send(general.id,'일반첫요청',{attachments:attachments.map(a=>a.id)});assert(JSON.stringify(bodies[0]).includes('명시적 첨부 근거 ABC'));assert(/data:image\/[a-z]+;base64,/.test(JSON.stringify(bodies[0])));
  assert(!JSON.stringify(bodies[0]).includes('실제 프로젝트 업무'),'일반 대화에 프로젝트 내용이 없어야 합니다.');
  assert.equal(bodies.at(-1).model,'gpt-5.5');
  await edit(general.id,{action:'model',model:'gpt-5.4'});
  await send(general.id,'두번째제외대상');assert.equal(bodies.at(-1).model,'gpt-5.4');const original=store.session(general.id).threadId,users=store.session(general.id).messages.filter(m=>m.role==='user');
  const fork=await edit(general.id,{action:'branch',messageId:users[0].id});assert.equal(fork.scope,'general');assert.equal(fork.projectId,general.projectId);assert.notEqual(fork.threadId,original);await send(fork.id,'분기후요청');assert(!JSON.stringify(bodies.at(-1)).includes('두번째제외대상'));
  const rewind=await edit(general.id,{action:'rewind',messageId:users[1].id});assert.equal(rewind.restoredDraft.text,'두번째제외대상');await send(general.id,'되감기후요청');assert(!JSON.stringify(bodies.at(-1)).includes('두번째제외대상'));
  const privateClient=await controller.conversationClient(store.session(general.id));assert.equal((await threadTurns(privateClient,original)).length,2,'원본 실행 기록을 보존해야 합니다.');
  await send(hub.id,'모든 프로젝트 현황을 보고 업무를 제안해 줘');assert.equal(bodies.at(-1).model,'gpt-5.5');assert.equal(delegated,1);assert.equal(store.state.sessions.length,1,'승인 전에 프로젝트 업무 대화를 만들지 않습니다.');
  const integrated=bodies.filter(b=>JSON.stringify(b).includes('flowrium_hub_snapshot'));assert(integrated.some(b=>JSON.stringify(b.input).includes('실제 프로젝트 업무')));assert(integrated.some(b=>b.input.some(i=>i.type==='function_call_output'&&JSON.stringify(i.output).includes('결정함'))));
  await desktop.start();
  for(const session of [general,hub]){
   const stored=store.session(session.id),threadId=stored.threadId;
   await edit(session.id,{action:'rename',title:'Flowrium에서 저장한 '+stored.scope+' 제목'});
   assert.equal((await desktop.request('thread/read',{threadId,includeTurns:false})).thread.name,stored.title);
   const incoming='원본에서 저장한 '+stored.scope+' 제목';
   await desktop.request('thread/name/set',{threadId,name:incoming});
   await runtime.action({action:'sync',sessionId:session.id});
   assert.equal(stored.title,incoming);
  }
  console.log('일반·통합 대화에서 독립된 실제 서버와 제목이 양방향 반영됨');
  const shared=await handlers.get('createHubConversation')({scope:'general'});
  await send(shared.id,'채팅 테스트');
  const sharedSession=store.session(shared.id),sharedThreadId=sharedSession.threadId;
  const scopeParams=await scopeThreadParams(controller,sharedSession);
  const list=await desktop.request('thread/list',{limit:100,useStateDbOnly:true,modelProviders:[]});
  assert(list.data.some(row=>row.id===sharedThreadId),'새 일반 대화는 다른 Codex 서버의 기본 목록에서 보여야 합니다.');
  const firstReply='범위 검증 응답 '+bodies.length;
  const messages=value=>value.messages.filter(message=>message.role!=='system').map(message=>message.text);
  assert.deepEqual(messages(await snapshot(desktop,sharedThreadId,scopeParams.cwd)),['채팅 테스트',firstReply]);
  await require('../electron/codex-transfer-client.cjs').resumeClosingThread(desktop,{...scopeParams,threadId:sharedThreadId,model:'gpt-5.5',excludeTurns:true},()=>{});
  await controller.connect();
  monitor.start(runtime);
  const peerReply={started:false,release:Promise.withResolvers()};
  const queuedWhileActive='다른 앱 작업 중에 보낸 시험 지시';
  const queuedWhileIdle='Flowrium에서 같은 일반 대화에 이어서 보낸 요청';
  const saveGate=Promise.withResolvers();
  const save=store.save.bind(store);
  let finished;
  try{
   holdPeerReply=peerReply;
   const externalReply='범위 검증 응답 '+(bodies.length+1);
   await desktop.request('turn/start',{threadId:sharedThreadId,cwd:scopeParams.cwd,permissions:scopeParams.permissions,input:[{type:'text',text:externalRequest}]});
   await until(()=>peerReply.started,'원본에서 실행한 일반 대화 요청이 서버에 도달하지 않았습니다.');
   const active=await controller.send({sessionId:shared.id,text:queuedWhileActive,mode:'build'});
   assert(active.queued&&active.waitingForWriter);
   assert.equal(active.nativeQueueAvailable,undefined);
   assert(!messages(sharedSession).includes(queuedWhileActive));
   await controller.cancelQueuedMessage(shared.id,active.queueId);
   let savingExternalReply=false;
   store.save=async()=>{
    if(!savingExternalReply && runtime.refreshDone && messages(sharedSession).includes(externalReply)){
     savingExternalReply=true;
     await saveGate.promise;
    }
    return save();
   };
   peerReply.release.resolve();
   holdPeerReply=undefined;
   await until(()=>savingExternalReply,'원본의 일반 대화 답변을 자동으로 반영해 저장하지 않았습니다.');
   await until(async()=>!(await snapshot(desktop,sharedThreadId,scopeParams.cwd)).active,'원본 앱 작업이 종료되지 않았습니다.');
   assert.deepEqual(messages(sharedSession),['채팅 테스트',firstReply,externalRequest,externalReply]);
   const sending=controller.send({sessionId:shared.id,text:queuedWhileIdle,mode:'build'});
   const beforeSave=await Promise.race([sending,new Promise(resolve=>setImmediate(resolve,'saving'))]);
   assert.equal(beforeSave,'saving','원본 답변의 저장과 겹친 새 지시는 저장 뒤 이어서 처리해야 합니다.');
   saveGate.resolve();
   const idle=await sending;
   assert(idle.queued&&idle.waitingForWriter);
   assert.equal(idle.nativeQueueAvailable,undefined);
   assert(!messages(sharedSession).includes(queuedWhileIdle));
   finished=done(controller,shared.id);
   finished.catch(()=>{});
  } finally {
   saveGate.resolve();
   store.save=save;
   peerReply.release.resolve();
   holdPeerReply=undefined;
   await monitor.stop(runtime);
   await desktop.request('thread/unsubscribe',{threadId:sharedThreadId});
  }
  await finished;
  assert.equal(sharedSession.threadId,sharedThreadId);
  assert.equal(messages(sharedSession).filter(text=>text===queuedWhileIdle).length,1);
  assert.deepEqual(messages(await snapshot(desktop,sharedThreadId,scopeParams.cwd)),messages(sharedSession));
  console.log('새 일반 대화의 Codex 기본 목록 표시 / 두 서버에서 같은 원본으로 요청·답변 왕복 / 원본 작업 보호와 쓰기 권한 반환 뒤 한 번 실행');
  const guarded=await handlers.get('createHubConversation')({scope:'general'});await send(guarded.id,'차단시도 / 프로젝트 파일을 변경해 줘');assert(patchAttempted);assert.equal(await fs.readFile(path.join(folder,'protected.txt'),'utf8'),'원본 보존');
  const patchOutputs=[...new Set(bodies.flatMap(body=>body.input||[]).filter(item=>['custom_tool_call_output','function_call_output'].includes(item.type)&&item.call_id==='blocked-patch').map(item=>JSON.stringify({type:item.type,call_id:item.call_id,output:item.output})))];
  const patchDiagnostic=(patchOutputs.length?patchOutputs.join('\n'):'blocked-patch의 도구 반환 항목을 찾지 못했습니다.').slice(0,2000);
  assert(bodies.at(-1).input.some(i=>['custom_tool_call_output','function_call_output'].includes(i.type)&&/reject|denied|not allowed|not permitted|permission|refusing to run unsandboxed/i.test(JSON.stringify(i))),'파일 변경 도구의 거부 결과가 모델에 반환돼야 합니다.\n합성 파일 변경 도구 반환 진단 (최대 2000자):\n'+patchDiagnostic);
  for(const scope of ['general','integrated']){
   const session=await handlers.get('createHubConversation')({scope});
   const text=longRequest(scope),answer='원문 전체 확인 '+scope;
   assert(text.length>32000);
   longProbe={scope,text,answer,parts:[],total:Math.ceil((text.length+1)/12000)};
   await send(session.id,text);
   const stored=store.session(session.id);
   assert.equal(digest(stored.messages.find(m=>m.role==='user').text),digest(text));
   assert(stored.messages.some(m=>m.role==='assistant'&&m.text===answer));
   assert.equal(longProbe.parts.length,longProbe.total);
   const wire=await threadTurns(await controller.conversationClient(stored),stored.threadId);
   assert.equal(wire.length,1);
   assert.equal(wire[0].status,'completed');
   assert.equal(stored.messages.find(m=>m.role==='user').turnId,wire[0].id);
   assert.equal(delegated,1);
   assert.equal(await fs.readFile(path.join(folder,'protected.txt'),'utf8'),'원본 보존');
   console.log(scope+' 긴 원문 '+text.length+'자 / '+longProbe.total+'부분 원문 대조 / 원본 턴 한 건과 답변 통과');
   longProbe=null;
  }
  const large=createLargeRequest();
  assert(large.byteLength>=25*1024*1024);
  assert.deepEqual(large.probes.map(p=>p.page),[1,Math.ceil(large.pages/2),large.pages]);
  const largeSession=await handlers.get('createHubConversation')({scope:'general'});
  longProbe={...large,scope:'general',total:large.pages,parts:[],markers:[]};
  await send(largeSession.id,large.text);
  const saved=store.session(largeSession.id);
  const user=saved.messages.filter(m=>m.role==='user');
  const expected=large.probes.map(p=>p.marker).join(' / ');
  assert.equal(user.length,1);
  assert.equal(user[0].requestSource.sha256,large.sha256);
  assert.equal(user[0].requestSource.size,large.byteLength);
  const restoredSource=await readRequestSource(store,saved.id,user[0].id,'full');
  assert.equal(digest(restoredSource.text),large.sha256);
  assert.equal(Buffer.byteLength(restoredSource.text),large.byteLength);
  assert.deepEqual(saved.messages.filter(m=>m.role==='assistant').map(m=>m.text),[expected]);
  assert.equal(longProbe.parts.length,3);
  const largeClient=await controller.conversationClient(saved);
  const turns=await threadTurns(largeClient,saved.threadId);
  assert.equal(turns.length,1);
  assert.equal(turns[0].id,user[0].turnId);
  assert.equal(turns[0].status,'completed');
  const items=(await itemPages(largeClient,saved.threadId,turns[0].id)).map(e=>e.item||e);
  assert.equal(items.filter(i=>i.type==='userMessage').length,1);
  assert.deepEqual(items.filter(i=>i.type==='agentMessage').map(i=>i.text),[expected]);
  console.log('일반 대화 '+large.byteLength+'바이트 / 선택한 원문 '+large.probes.map(p=>p.page).join(', ')+'쪽 / 저장 원문 해시와 원본 요청·답변 각 한 건 확인');
  longProbe=null;
  await edit(general.id,{action:'model',model:''});await send(general.id,'기본 모델 복귀 확인');assert.equal(bodies.at(-1).model,'gpt-5.5');
  const restored=new Store(path.join(temp,'app'));await restored.load();restored.conversations.getOwner=()=>0;await restored.syncConversationOwner();assert.equal(restored.session(general.id).threadId,store.session(general.id).threadId);assert.equal(restored.session(fork.id).scope,'general');
  const reopened=restored.session(largeSession.id);
  assert.equal(reopened.threadId,saved.threadId);
  assert.deepEqual(reopened.messages.filter(m=>m.role==='assistant').map(m=>m.text),[expected]);
  assert.equal(digest((await readRequestSource(restored,reopened.id,user[0].id,'full')).text),large.sha256);
  const unavailable=await handlers.get('createHubConversation')({scope:'general'});
  await edit(unavailable.id,{action:'model',model:'gpt-5.4'});
  await Promise.all([done(controller,unavailable.id,'failed'),controller.send({sessionId:unavailable.id,text:modelProbe,mode:'plan'})]);
  const failed=store.session(unavailable.id),originalThread=failed.threadId;
  assert(failed.messages.some(message=>message.role==='system'&&message.text.includes('이 계정에서 선택한 모델을 사용할 수 없습니다.')));
  await edit(unavailable.id,{action:'model',model:'gpt-5.5'});
  await send(unavailable.id,modelProbe);
  assert.equal(store.session(unavailable.id).threadId,originalThread);
  assert.equal(bodies.at(-1).model,'gpt-5.5');
  assert.equal(store.session(unavailable.id).messages.filter(message=>message.role==='assistant').length,1);
  const staleModel='flowrium-removed-test-model';
  await store.saveSettings({model:staleModel});
  const inherited=await handlers.get('createHubConversation')({scope:'general'}),before=bodies.length;
  await send(inherited.id,'현재 계정 기본 모델로 답변');
  assert.notEqual(bodies.at(-1).model,staleModel);
  assert.equal(bodies.length,before+1,'첫 요청을 다른 모델로 중복 전송하지 않는다.');
  assert.equal(store.state.settings.model,staleModel,'저장된 설정은 사용자 선택 전까지 유지한다.');
  console.log('모델 미지원 오류 원인 표시 / 같은 원본의 정상 재전송 / 새 대화가 상속한 미지원 모델만 전송 전에 기본값으로 복구');
  console.log('번들 Codex 실제 RPC 통과 / 일반 대화의 프로젝트 격리 / 외부 실행 도구 미노출 / 위험 설정 강제 제한과 실제 파일 변경 시도 차단 / 첨부 텍스트와 이미지 모델 입력 / 실제 분기와 되감기 / 통합 현황 조회와 승인 대기 제안 / 모델 재지정·상속 실제 전송 / 재시작 영속 저장');
 }finally{
  await controller?.shutdown();await runtime?.shutdown();client?.close();desktop?.close();if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}await fs.rm(temp,{recursive:true,force:true,maxRetries:6,retryDelay:200});
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
