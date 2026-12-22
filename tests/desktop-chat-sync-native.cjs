const {addTrustedFixtureProject, trustFixtureProject} = require('./project-trust-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { CodexClient, resolveCodex } = require('../electron/codex.cjs');
const { Store } = require('../electron/store.cjs');
const { Controller } = require('../electron/controller.cjs');
const { CodexTransfer } = require('../electron/codex-transfer.cjs');
const D = require('../electron/codex-transfer-data.cjs');
const monitor = require('../electron/chat-sync-monitor.cjs');
const { readCodexRolloutContext } = require('../electron/codex-rollout-context.cjs');

function onceEvent(emitter, event, matches, label=event) {
  const result=new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); emitter.off(event, listen); };
    const listen = value => { if(matches(value)){ stop(); resolve(value); } };
    const timer = setTimeout(() => { stop(); reject(Error('동기화 시험 응답 시간 초과 / '+label)); }, process.platform==='win32'?45000:30000);
    emitter.on(event, listen);
  });
  result.catch(()=>{});
  return result;
}

async function resumeWhenReleased(client,params) {
  const limit=Date.now()+20000;
  for(;;){
    try{return await client.request('thread/resume',params);}
    catch(error){
      if(Date.now()>=limit||require('../electron/codex-transfer-client.cjs').linkedError(error).code!=='THREAD_WRITER_BUSY')throw error;
      await new Promise(resolve=>setTimeout(resolve,200));
    }
  }
}

async function main() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-desktop-sync-')));
  const profile = path.join(root,'codex'), cwd = path.join(root,'project');
  let server, controller, runtime, desktop, primary, reader;
  let requests = 0, hold, imageRequestText;
  let persistentSample;
  const imageDeliveries=[];
  try {
    await fs.mkdir(profile); await fs.mkdir(cwd);
    server = http.createServer(async (req,res) => {
      if (req.method !== 'POST' || !req.url.startsWith('/v1/responses')) {res.writeHead(404).end();return;}
      if (imageRequestText || persistentSample) {
        const chunks=[];
        for await (const chunk of req) chunks.push(chunk);
        const body=JSON.parse(Buffer.concat(chunks));
        const user=body.input?.filter(item=>item.role==='user').at(-1);
        if (imageRequestText && user?.content?.some(part=>part.type==='input_text' && part.text.includes(imageRequestText)))
          imageDeliveries.push(user.content.filter(part=>part.type==='input_image' && part.image_url?.startsWith('data:image/')).length);
        if(persistentSample && user?.content?.some(part=>part.type==='input_text' && part.text.includes(persistentSample.text))) {
          persistentSample.model=body.model;
          persistentSample.instructions=body.input.some(item=>item.role==='developer' &&
            Array.isArray(item.content) && item.content.some(part=>part.text?.includes('<persistent_mode>')));
        }
      } else for await (const unused of req) {}
      if(hold){const gate=hold;hold=undefined;gate.started.resolve();await gate.release.promise;}
      const id='resp_sync_'+(++requests);
      const item={id:'answer_'+requests,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'동기화 응답 '+requests,annotations:[]}]};
      const events=[
        {type:'response.created',response:{id,status:'in_progress'}},
        {type:'response.output_item.added',output_index:0,item:{...item,content:[]}},
        {type:'response.output_item.done',output_index:0,item},
        {type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:5,output_tokens:5+requests,total_tokens:10+requests}}}
      ];
      res.writeHead(200,{'Content-Type':'text/event-stream'}).end(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
    });
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const address='http://127.0.0.1:'+server.address().port+'/v1';
    await fs.writeFile(path.join(profile,'config.toml'),['cli_auth_credentials_store = "file"','model = "gpt-5.5"','[model_providers.flowrium_test]','name = "Flowrium local test"','base_url = '+JSON.stringify(address),'wire_api = "responses"','env_key = "FLOWRIUM_OFFLINE_KEY"','supports_websockets = false','[analytics]','enabled = false',''].join('\n'));
    const descriptor=await resolveCodex();assert(descriptor);
    function makeClient({sourceApp=false,...options} = {}) {
      const client=new CodexClient({...options,descriptor,spawn:(cmd,args,opts)=>spawn(cmd,[...args,'-c','model_provider="flowrium_test"'],{...opts,env:{...opts.env,CODEX_HOME:profile,FLOWRIUM_OFFLINE_KEY:'synthetic-local-only',OPENAI_BASE_URL:address}})});
      const request=client.request.bind(client);
      client.request=(method,...args)=>{
        if(method==='account/read')return Promise.resolve({account:{type:'chatgpt',planType:'test'}});
        if(method==='initialize'&&sourceApp){
          const [params,...rest]=args;
          return request(method,{...params,clientInfo:{...params.clientInfo,name:'codex_test_desktop',title:'Codex'}},...rest);
        }
        return request(method,...args);
      };
      return client;
    }
    primary=makeClient();reader=makeClient();desktop=makeClient({sourceApp:true});
    let store=new Store(path.join(root,'flowrium'));await store.load();
    const project=await addTrustedFixtureProject(store, cwd),session=await store.createSession(project.id);
    await store.saveSettings({model:'gpt-5.5'});
    controller=new Controller(store,{client:primary,canRun:()=>true});
    runtime=new CodexTransfer(store,controller,{readClient:reader,codexHome:profile,accountOwner:()=> 'synthetic',canRun:()=>true});
    await controller.connect();
    const operations = {};
    const register=(name,method)=>{operations[name]=method;};
    require('../electron/conversation-tools.cjs').registerConversationTools(register,controller);
    async function send(text) {
      const done=onceEvent(controller,'event',e=>e.type==='done'&&e.sessionId===session.id);
      await controller.send({sessionId:session.id,text,mode:'plan'});assert.equal((await done).status,'completed');
    }
    await send('첫 번째 로컬 요청');
    const live=store.session(session.id),id=live.threadId;
    assert.equal(live.desktopThread.threadId,id);
    await desktop.start();
    const first=await D.snapshot(desktop,id,cwd);
    assert.equal(first.thread.name,'첫 번째 로컬 요청');
    const initialList=(await desktop.request('thread/list',{cwd,limit:30,useStateDbOnly:true,modelProviders:[]})).data;
    assert.ok(initialList.some(row=>row.id===id),'프로젝트 등록 정보가 없는 경우에도 첫 전송한 대화는 기본 목록에 표시');
    assert.deepEqual(first.messages.filter(m=>m.role==='user').map(m=>m.text),['첫 번째 로컬 요청']);
    assert(first.messages.some(m=>m.text==='동기화 응답 1'));
    await resumeWhenReleased(desktop,{threadId:id,excludeTurns:true,cwd,approvalPolicy:'never',sandbox:'read-only'});
    // There is no renderer and no selected chat. Only the main process monitor
    // can bring the source user's request and the subsequent answer into view.
    const done=onceEvent(desktop,'notification',e=>e.method==='turn/completed'&&e.params.threadId===id);
    const usage=onceEvent(desktop,'notification',e=>e.method==='thread/tokenUsage/updated'&&e.params.threadId===id&&e.params.tokenUsage?.last?.outputTokens===7);
    const contextEmission=onceEvent(controller,'event',e=>e.type==='contextUsage'&&e.sessionId===session.id&&e.contextUsage?.used===12);
    const remoteStarted=Promise.withResolvers(),remoteRelease=Promise.withResolvers();
    hold={started:remoteStarted,release:remoteRelease};
    const externalText='상대 앱에서 작성한 요청';
    const received=text=>onceEvent(controller,'event',e=>e.sessionId===session.id&&(
      e.type==='session'&&e.session.messages.some(m=>m.text===text) ||
      e.type==='externalTurn'&&e.turnMessages.some(m=>m.text===text)
    ));
    monitor.start(runtime);
    const incomingUser=received(externalText);
    await desktop.request('turn/start',{threadId:id,input:[{type:'text',text:externalText}]});
    try{
      await remoteStarted.promise;
      const incoming=await incomingUser;
      assert.equal(incoming.type,'externalTurn');
      assert.equal(incoming.status,'running');
      assert.equal(runtime.liveView(live).messages.filter(m=>m.text===externalText).length,1);
      assert(!live.messages.some(m=>m.text===externalText));
      const renamed=onceEvent(controller,'event',e=>e.type==='sessionTitle'&&e.sessionId===session.id&&e.title==='상대 작업 중 바꾼 제목');
      await desktop.request('thread/name/set',{threadId:id,name:'상대 작업 중 바꾼 제목'});
      await monitor.scan(runtime);
      await monitor.scan(runtime);
      assert.equal(live.title,'상대 작업 중 바꾼 제목','실행 중에도 본문 동기화와 무관하게 제목 변경을 수신해야 합니다.');
      await renamed;
      await operations.editConversation(session.id,{action:'rename',title:'Flowrium에서 작업 중 바꾼 제목'});
      assert.equal((await D.readThread(desktop,id,cwd)).name,'Flowrium에서 작업 중 바꾼 제목');
      assert(!live.messages.some(m=>m.text===externalText),'제목 변경은 실행 중인 메시지를 확정하지 않습니다.');
    }finally{remoteRelease.resolve();}
    const incomingReply=received('동기화 응답 2');
    assert.equal((await done).params.turn.status,'completed');
    await incomingReply;
    assert.equal((await D.readThread(desktop,id,cwd)).name,'Flowrium에서 작업 중 바꾼 제목','작업 완료가 방금 저장한 원본 제목을 되돌리면 안 됩니다.');
    const { tokenUsage }=(await usage).params;
    const recordedThread=await D.readThread(reader,id,cwd);
    const expectedUsed=tokenUsage.last.inputTokens+tokenUsage.last.outputTokens;
    let context;
    const deadline=Date.now()+4000;
    do {
      context=await readCodexRolloutContext({threadId:id,rolloutPath:recordedThread.path,cwd,codexHome:profile});
      if(context?.used===expectedUsed)break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }while(Date.now()<deadline);
    assert.equal(context?.used,expectedUsed,'외부 작업의 완료 사용량을 원본 기록에서 읽어야 합니다.');
    assert.equal(context?.max,tokenUsage.modelContextWindow);
    assert.equal(context?.total,tokenUsage.total.totalTokens);
    await monitor.scan(runtime);
    assert.deepEqual((await contextEmission).contextUsage,context);
    await monitor.stop(runtime);
    assert.deepEqual(runtime.contextUsage(live),context);
    assert.deepEqual(live.messages.filter(m=>m.role!=='system').map(m=>m.text),['첫 번째 로컬 요청','동기화 응답 1',externalText,'동기화 응답 2']);
    await desktop.request('thread/unsubscribe',{threadId:id});
    console.log('화면과 선택 대화 없는 자동 동기화 / 상대 작업 중 입력 수신 / 같은 원본에서 최종 답변과 정확한 순서 및 중복 없음');
    await send('다시 Flowrium에서 이어 쓰는 요청');
    const roundTrip=(await D.snapshot(desktop,id,cwd)).messages.filter(m=>m.role!=='system').map(m=>m.text);
    assert.deepEqual(roundTrip,['첫 번째 로컬 요청','동기화 응답 1',externalText,'동기화 응답 2','다시 Flowrium에서 이어 쓰는 요청','동기화 응답 3']);
    assert.equal(requests,3);
    // The other desktop connection is closed. Only Flowrium and its bundled
    // app server handle this request, real-time steering, and the resulting turn.
    desktop.close();
    const started=Promise.withResolvers(),release=Promise.withResolvers();hold={started,release};
    const complete=onceEvent(controller,'event',e=>e.type==='done'&&e.sessionId===session.id);
    await controller.send({sessionId:session.id,mode:'plan',text:'혼자 실행한 작업'});
    try {
      await started.promise;
      const active=controller.runs.get(session.id);
      assert(active.turnId);
      await operations.editConversation(session.id,{action:'rename',title:'실행 중 바꾼 제목'});
      assert.equal((await reader.request('thread/read',{threadId:id,includeTurns:false})).thread.name,'실행 중 바꾼 제목');
      await desktop.start();
      await desktop.request('thread/name/set',{threadId:id,name:'Flowrium 실행 중 원본에서 바꾼 제목'});
      await monitor.scan(runtime);
      await monitor.scan(runtime);
      assert.equal(live.title,'Flowrium 실행 중 원본에서 바꾼 제목');
      assert.equal(controller.runs.get(session.id).turnId,active.turnId);
      const result=await controller.send({sessionId:session.id,mode:'plan',text:'현재 작업에 추가한 지시',delivery:'steer'});
      assert(result.steered && !result.queued);
      assert.equal(live.messages.at(-1).turnId,active.turnId);
    } finally {release.resolve();}
    assert.equal((await complete).status,'completed');
    const updated=await D.snapshot(reader,id,cwd);
    assert(updated.messages.some(m=>m.text==='현재 작업에 추가한 지시'));
    console.log('상대 앱 종료 상태 / 독립 내장 Codex 실행 / 현재 작업에 추가 지시 / 같은 원본 기록으로 수신 확인');
    await desktop.start();
    const portfolio=require('../electron/portfolio.cjs').registerPortfolio(register,store,{getRuntime:()=>runtime});
    runtime.options.syncProjectNames=portfolio.syncProjectNames;
    await operations.editConversation(session.id,{action:'rename',title:'이름 변경 왕복'});
    assert.equal((await desktop.request('thread/read',{threadId:id,includeTurns:false})).thread.name,'이름 변경 왕복');
    await desktop.request('thread/name/set',{threadId:id,name:'상대 앱의 새 제목'});
    await runtime.action({action:'sync',sessionId:session.id});
    assert.equal(live.title,'상대 앱의 새 제목');
    await desktop.request('thread/name/set',{threadId:id,name:'열지 않은 대화 제목'});
    controller.status.authenticated=true;
    const second=path.join(root,'second'),other=path.join(root,'other');
    await fs.mkdir(second);await fs.mkdir(other);
    const secondProject=await addTrustedFixtureProject(store, second);
    const create=(name,folder)=>desktop.request('project/create',{name,roots:[{path:folder}],idempotencyKey:require('node:crypto').randomUUID()}).then(r=>r.project);
    const firstRemote=await create('첫 번째',cwd), foreign=await create('다른 카드',other), secondRemote=await create('두 번째',second);
    assert.equal(store.project(secondProject.id).codexNameLink,undefined,'프로젝트 목록 새로고침 전 상태');
    const freshConversation=await store.createSession(secondProject.id);
    const freshDone=onceEvent(controller,'event',e=>e.type==='done'&&e.sessionId===freshConversation.id);
    await controller.send({sessionId:freshConversation.id,text:'안녕하세요! 위 프로젝트를 참고해서 월간 매출 보고서 초안을 작성해 주세요.',mode:'plan'});
    assert.equal((await freshDone).status,'completed');
    const freshSession=store.session(freshConversation.id);
    const secondList=(await desktop.request('thread/list',{projectId:secondRemote.id,limit:30,useStateDbOnly:true,modelProviders:[]})).data;
    assert.ok(secondList.some(row=>row.id===freshSession.threadId),'새 대화가 새로고침을 기다리지 않고 Codex 프로젝트 목록에 표시');
    assert.equal(freshSession.title,'월간 매출 보고서 초안');
    assert.equal(secondList.find(row=>row.id===freshSession.threadId).name,freshSession.title);
    const firstListing=(await desktop.request('thread/list',{projectId:firstRemote.id,limit:30,useStateDbOnly:true,modelProviders:[]})).data;
    assert.ok(!firstListing.some(row=>row.id===freshSession.threadId),'다른 프로젝트 목록에 생성하지 않음');
    await desktop.request('project/move',{projectId:firstRemote.id,beforeProjectId:foreign.id});
    await desktop.request('project/move',{projectId:secondRemote.id,beforeProjectId:null});
    const navigation=await operations.portfolioAction({action:'navigation',sync:true});
    assert.deepEqual(navigation.order,[project.id,secondProject.id]);assert.equal(navigation.names[project.id],'첫 번째');
    assert.equal(navigation.titles[session.id],'열지 않은 대화 제목');
    const blank=await store.createSession(project.id);
    await operations.editConversation(blank.id,{action:'rename',title:'첫 실행 전에 정한 제목'});
    const blankDone=onceEvent(controller,'event',e=>e.type==='done'&&e.sessionId===blank.id);
    await controller.send({sessionId:blank.id,text:'새 대화의 첫 요청',mode:'plan'});
    assert.equal((await blankDone).status,'completed');
    const named=store.session(blank.id);
    const desktopBlank=(await desktop.request('thread/read',{threadId:named.threadId,includeTurns:false})).thread;
    assert.equal(desktopBlank.name,'첫 실행 전에 정한 제목');
    assert.equal(desktopBlank.projectId,firstRemote.id);
    assert.equal(named.title,'첫 실행 전에 정한 제목');
    const startingSession=await store.createSession(project.id);
    const opening=Promise.withResolvers(), advance=Promise.withResolvers();
    const previousRequest=primary.request;
    primary.request=async function(method,...args){
      if(method==='turn/start'){opening.resolve();await advance.promise;}
      return previousRequest.call(this,method,...args);
    };
    const openingDone=onceEvent(controller,'event',e=>e.type==='done'&&e.sessionId===startingSession.id);
    try{
      await controller.send({sessionId:startingSession.id,text:'처음 생성한 대화',mode:'plan'});
      await opening.promise;
      const namedEarly=await operations.editConversation(startingSession.id,{action:'rename',title:'첫 작업 시작 중 정한 제목'});
      assert.equal(namedEarly.pendingThreadName,'첫 작업 시작 중 정한 제목');
    }finally{primary.request=previousRequest;advance.resolve();}
    assert.equal((await openingDone).status,'completed');
    const latestStart=store.session(startingSession.id);
    assert.equal((await desktop.request('thread/read',{threadId:latestStart.threadId,includeTurns:false})).thread.name,'첫 작업 시작 중 정한 제목');
    assert.equal(latestStart.pendingThreadName,undefined);
    const moved=await operations.portfolioAction({action:'move',id:secondProject.id,target:project.id,sync:true});
    assert.deepEqual(moved.order,[secondProject.id,project.id]);
    assert.equal((await desktop.request('project/list',{sortKey:'position'})).data[0].id,secondRemote.id);
    await operations.setKickoffDetails(project.id,null,{name:'Flowrium에서 바꾼 프로젝트'});
    assert.equal((await desktop.request('project/read',{projectId:firstRemote.id})).project.name,'Flowrium에서 바꾼 프로젝트');
    await desktop.request('project/update',{projectId:firstRemote.id,name:'Codex에서 바꾼 프로젝트'});
    assert.equal((await operations.portfolioAction({action:'navigation',sync:true})).names[project.id],'Codex에서 바꾼 프로젝트');
    assert.equal((await operations.readPortfolio()).find(card=>card.project.id===project.id).details.kickoff.name,'Codex에서 바꾼 프로젝트');
    assert.equal((await desktop.request('project/read',{projectId:foreign.id})).project.name,'다른 카드');
    const fresh=new Store(path.join(root,'flowrium'));await fresh.load();
    assert.equal(fresh.project(project.id).name,'Codex에서 바꾼 프로젝트');
    // Only explicitly naming an unregistered project creates its Codex metadata.
    const localFolder=path.join(root,'local-only');await fs.mkdir(localFolder);
    const local=await store.addProject(localFolder);
    assert.equal((await operations.portfolioAction({action:'navigation',sync:true})).nameLinks[local.id],'local');
    assert(!(await desktop.request('project/list',{})).data.some(p=>p.roots.some(r=>r.path===localFolder)));
    await operations.setKickoffDetails(local.id,null,{name:'새로 연결한 프로젝트'});
    const registered=(await desktop.request('project/list',{})).data.find(p=>p.roots.some(r=>r.path===localFolder));
    assert.equal(registered.name,'새로 연결한 프로젝트');
    const readLocal=()=>operations.readPortfolio().then(cards=>cards.find(card=>card.project.id===local.id).details);
    controller.status.authenticated=false;
    await operations.setKickoffDetails(local.id,(await readLocal()).revision,{name:'오프라인에서 정한 이름'});
    assert.equal((await operations.portfolioAction({action:'navigation'})).nameLinks[local.id],'queued');
    const noMatches={status:'supported',context:{owner:'other'},matches:new Map(),remote:[],runtime};
    assert.equal(require('../electron/project-navigation.cjs').nameStatus(store.project(local.id),noMatches),'differentAccount');
    assert.equal((await desktop.request('project/read',{projectId:registered.id})).project.name,'새로 연결한 프로젝트');
    controller.status.authenticated=true;
    await operations.portfolioAction({action:'navigation',sync:true});
    assert.equal((await desktop.request('project/read',{projectId:registered.id})).project.name,'오프라인에서 정한 이름');
    controller.status.authenticated=false;
    await operations.setKickoffDetails(local.id,(await readLocal()).revision,{name:'충돌한 로컬 제목'});
    await desktop.request('project/update',{projectId:registered.id,name:'충돌한 Codex 제목'});
    controller.status.authenticated=true;
    const conflicted=await operations.portfolioAction({action:'navigation',sync:true});
    assert.equal(conflicted.nameLinks[local.id],'conflict');
    assert.equal(conflicted.names[local.id],'충돌한 로컬 제목');
    assert.equal((await desktop.request('project/read',{projectId:registered.id})).project.name,'충돌한 Codex 제목');
    await operations.setKickoffDetails(local.id,(await readLocal()).revision,{name:'최종 이름'});
    assert.equal((await desktop.request('project/read',{projectId:registered.id})).project.name,'최종 이름');
    monitor.start(runtime);
    try {
      for(const name of ['닫힌 창에서 바꾼 이름','다음 동기화에서 다시 바꾼 이름']){
        const renamed=onceEvent(controller,'event',e=>e.type==='projectNames'&&e.projectNames.some(p=>p.id===local.id&&p.name===name));
        await desktop.request('project/update',{projectId:registered.id,name});
        let timeout;
        try{
          await Promise.race([renamed,new Promise((_,reject)=>{
            timeout=setTimeout(()=>reject(Error('프로젝트 이름이 다음 동기화 주기에 표시되지 않았습니다.')),10000);
          })]);
        }finally{clearTimeout(timeout);}
        assert.equal(store.project(local.id).name,name);
        assert.equal((await readLocal()).kickoff.name,name);
      }
    }finally{await monitor.stop(runtime);}
    const multiFolder=path.join(root,'multi-root');await fs.mkdir(multiFolder);
    const multi=await store.addProject(multiFolder);
    const remoteMulti=(await desktop.request('project/create',{name:'두 경로를 연결한 이름',roots:[{path:multiFolder},{path:other}],idempotencyKey:require('node:crypto').randomUUID()})).project;
    assert.equal((await operations.portfolioAction({action:'navigation',sync:true})).nameLinks[multi.id],'ambiguous');
    await operations.setKickoffDetails(multi.id,null,{name:'내 개별 폴더'});
    assert.equal((await desktop.request('project/read',{projectId:remoteMulti.id})).project.name,'두 경로를 연결한 이름');
    assert((await fs.stat(localFolder)).isDirectory() && (await fs.stat(multiFolder)).isDirectory());
    const request=reader.request.bind(reader);
    reader.request=(method,...args)=>method==='project/list'?Promise.reject(Object.assign(Error('unsupported'),{rpcCode:-32601})):request(method,...args);
    try{
      await desktop.request('thread/name/set',{threadId:id,name:'프로젝트 API가 없어도 수신한 제목'});
      const legacy=await operations.portfolioAction({action:'navigation',sync:true});
      assert.equal(legacy.nameLinks[local.id],'unsupported');
      assert.equal(legacy.titles[session.id],'프로젝트 API가 없어도 수신한 제목');
    }finally{reader.request=request;}
    console.log('미등록 프로젝트 첫 등록 / 설정 화면을 열지 않고 두 차례 연속 이름 변경 수신 / 재연결·충돌 처리 / 여러 루트 원본 보존 / 구형 프로젝트 API의 채팅 제목 수신 통과');


    // Keep the other app's server alive and subscribed to this conversation.
    // The model must not see an unsent message, even after a Flowrium restart.
    const source=(await desktop.request('thread/start',{cwd,model:'gpt-5.5',approvalPolicy:'never',sandbox:'read-only'})).thread.id;
    async function originalTurn(text) {
      const ended=onceEvent(desktop,'notification',e=>e.method==='turn/completed'&&e.params.threadId===source);
      await desktop.request('turn/start',{threadId:source,input:[{type:'text',text}]});
      assert.equal((await ended).params.turn.status,'completed');
    }
    await originalTurn('이전 대화의 첫 메시지');
    const plan=await runtime.preview({projects:[{name:'긴 대화 검증',path:cwd,threadIds:[source]}]});
    await runtime.apply({planId:plan.id});
    let shared=store.state.sessions.find(s=>s.codexLink?.sourceThreadId===source);
    assert(shared);
    // Use a native engine configured for the same synthetic local model.
    controller.options.linkedClientFactory=makeClient;
    controller.status.authenticated=true;
    const draft={sessionId:shared.id,mode:'plan',text:'같은 대화의 예약된 요청'};
    const assertWaitingWithoutExecution=()=>{
      const reservation=controller.runs.get(shared.id);
      // The automatic retry may be reserving the writer while still queued.
      if(!reservation)return;
      assert.equal(reservation.claimingWriter,true);
      assert.equal(reservation.userMessageId,null);
      assert.equal(reservation.turnId,null);
    };
    const externalStart=Promise.withResolvers(),externalRelease=Promise.withResolvers();
    hold={started:externalStart,release:externalRelease};
    const externalDone=originalTurn('원래 앱에서 실행 중인 요청');
    try{
      await externalStart.promise;
      await desktop.request('thread/name/set',{threadId:source,name:'연결한 원본이 실행 중일 때 바꾼 제목'});
      await monitor.scan(runtime);
      await monitor.scan(runtime);
      assert.equal(shared.title,'연결한 원본이 실행 중일 때 바꾼 제목');
      const [externalTurn]= (await desktop.request('thread/turns/list',{threadId:source,limit:1,sortDirection:'desc'})).data;
      await assert.rejects(reader.request('turn/steer',{threadId:source,expectedTurnId:externalTurn.id,
        input:[{type:'text',text:'분리된 읽기 연결의 추가 지시 확인'}]}),/not loaded|not found|active writer|not (?:currently )?in progress|no active turn/i);
      const active=await controller.send({...draft,text:'원래 작업 중 취소할 요청'});
      assert(active.queued&&active.waitingForWriter);
      assertWaitingWithoutExecution();
      await controller.cancelQueuedMessage(shared.id,active.queueId);
    }finally{externalRelease.resolve();}
    await externalDone;
    for(let i=0;i<4&&!shared.messages.some(m=>m.text==='동기화 응답 '+requests);i++)await monitor.scan(runtime);
    assert.equal(shared.messages.filter(m=>m.text==='원래 앱에서 실행 중인 요청').length,1);
    assert.equal(shared.messages.filter(m=>m.text==='동기화 응답 '+requests).length,1);
    const beforeCount=requests;
    const queued=await controller.send(draft);
    assert(queued.queued && queued.waitingForWriter);
    assertWaitingWithoutExecution();
    assert(!shared.messages.some(m=>m.text===draft.text));
    await operations.editConversation(shared.id,{action:'rename',title:'대기 중 바꾼 제목'});
    assert.equal((await desktop.request('thread/read',{threadId:source,includeTurns:false})).thread.name,'대기 중 바꾼 제목');
    assert.equal(shared.queuedMessages.find(q=>q.id===queued.queueId).status,'queued');
    assert.equal(requests,beforeCount);
    const cancelled=await controller.send({...draft,text:'취소한 요청'});
    await controller.cancelQueuedMessage(shared.id,cancelled.queueId);
    await controller.shutdown();await runtime.shutdown();
    const disk=new Store(path.join(root,'flowrium'));await disk.load();
    assert.equal(disk.session(shared.id).queuedMessages.find(q=>q.id===queued.queueId).waitingForWriter,true);
    assert.equal(disk.session(shared.id).queuedMessages.find(q=>q.id===cancelled.queueId).status,'cancelled');
    primary=makeClient();reader=makeClient();
    store=disk;shared=store.session(shared.id);
    controller=new Controller(store,{client:primary,canRun:()=>true,linkedClientFactory:makeClient});
    runtime=new CodexTransfer(store,controller,{readClient:reader,accountOwner:()=> 'synthetic',canRun:()=>true});
    await controller.connect();
    // Let at least one automatic retry encounter the busy writer again.
    await new Promise(resolve=>setTimeout(resolve,5500));
    assert.equal(requests,beforeCount);
    // A retry may be inside thread/resume (particularly on Windows). Inspect
    // both the pending reservation and actual protocol/model delivery.
    for(const run of controller.runs.values()){
      assert(run.claimingWriter);
      assert.equal(run.userMessageId,null);
      assert.equal(run.turnId,null);
    }
    assert.equal(shared.queuedMessages.find(q=>q.id===queued.queueId).status,'queued');
    assert.equal(shared.messages.filter(m=>m.text===draft.text).length,0);
    const ended=onceEvent(controller,'event',e=>e.type==='done'&&e.sessionId===shared.id);
    await desktop.request('thread/unsubscribe',{threadId:source});
    assert.equal((await ended).status,'completed');
    assert.equal(requests,beforeCount+1);
    const transcript=await D.snapshot(desktop,source,cwd);
    assert.deepEqual(transcript.messages.filter(m=>m.role==='user').map(m=>m.text),['이전 대화의 첫 메시지','원래 앱에서 실행 중인 요청',draft.text]);
    assert(shared.messages.some(m=>m.role==='assistant'&&m.text==='동기화 응답 '+requests));
    console.log('상대가 작업 중인 대화와 유휴 대화의 쓰기 권한 대기 / Flowrium 재시작 보존과 취소 / 다른 앱을 닫지 않고 권한 반환 후 원본에 한 번만 자동 전송');
    await resumeWhenReleased(desktop,{threadId:source,excludeTurns:true});
    const longText='가'.repeat(1024*1024-32);
    for(let i=0;i<6;i++)await originalTurn(longText+i);
    await desktop.request('thread/unsubscribe',{threadId:source});
    const detached=makeClient({maxProtocolLineBytes:16*1024*1024});
    try{
      await detached.start();
      // Reproduce the old default with a real Codex response, without claiming a writer.
      let baseline;
      try {await detached.request('thread/read',{threadId:source,includeTurns:true});}
      catch(error){baseline=error;}
      assert.equal(baseline?.code,'PROTOCOL_FRAME_TOO_LARGE');
      assert.equal(baseline?.connectionPreserved,true);
      assert.equal((await detached.request('thread/read',{threadId:source,includeTurns:false})).thread.id,source);
      const hydrated=await desktop.request('thread/read',{threadId:source,includeTurns:true});
      assert.equal(hydrated.thread.id,source);
      assert(Buffer.byteLength(JSON.stringify(hydrated))>16*1024*1024);
    }finally{detached.close();}
    const afterLarge=onceEvent(controller,'event',e=>e.type==='done'&&e.sessionId===shared.id);
    await controller.send({...draft,text:'긴 원본을 이어 쓰는 요청'});
    assert.equal((await afterLarge).status,'completed');
    const all=await D.snapshot(desktop,source,cwd);
    const original=all.messages.filter(m=>m.role==='user');
    assert.equal(original.length,10);
    assert.equal(original.at(-1).text,'긴 원본을 이어 쓰는 요청');
    for(let i=0;i<6;i++)assert.equal(original[i+3].text,longText+i);
    // Keep the original writer open for the entire native-queue test.
    const queueThread=(await desktop.request('thread/start',{cwd,model:'gpt-5.5',approvalPolicy:'never',sandbox:'read-only'})).thread.id;
    const seedDone=onceEvent(desktop,'notification',e=>e.method==='turn/completed'&&e.params.threadId===queueThread);
    await desktop.request('turn/start',{threadId:queueThread,input:[{type:'text',text:'원본 큐 수신 시험'}]});await seedDone;
    const queuePlan=await runtime.preview({projects:[{name:'큐 시험',path:cwd,threadIds:[queueThread]}]});
    await runtime.apply({planId:queuePlan.id});
    let queueSession=store.state.sessions.find(s=>s.codexLink?.sourceThreadId===queueThread);
    const queueInput=text=>({sessionId:queueSession.id,mode:'plan',text,submissionId:require('node:crypto').randomUUID()});
    const getQueue=async()=> (await desktop.request('thread/queue/list',{threadId:queueThread})).data;
    const startedWork=Promise.withResolvers(),releaseWork=Promise.withResolvers();
    hold={started:startedWork,release:releaseWork};
    const originalDone=onceEvent(desktop,'notification',e=>e.method==='turn/completed'&&e.params.threadId===queueThread);
    await desktop.request('turn/start',{threadId:queueThread,input:[{type:'text',text:'작업을 잠시 보류합니다'}]});
    const [picture]=await require('../electron/chat-attachments.cjs').addAttachments(store,queueSession.projectId,[{
      name:'첨부 시험.png',type:'image/png',bytes:await fs.readFile(path.join(__dirname,'../public/flowrium.png'))
    }]);
    const handed={...queueInput('원본 설정으로 실행할 지시'),attachments:[picture.id]};
    imageRequestText=handed.text;
    let nativeAdds=0;
    try {
      await startedWork.promise;
      const toCancel={...queueInput('원본에서 취소할 지시'),attachments:[picture.id]};
      const kept=await controller.send(toCancel);
      assert(kept.nativeQueueAvailable && kept.waitingForWriter);
      assert.equal((await getQueue()).length,0);
      const account=runtime.options.accountOwner;
      runtime.options.accountOwner=()=> 'different-synthetic-account';
      try{await assert.rejects(controller.messageQueue.sendToCodex(queueSession.id,kept.queueId),/계정|기기/);}
      finally{runtime.options.accountOwner=account;}
      assert.equal((await getQueue()).length,0);
      await controller.messageQueue.sendToCodex(queueSession.id,kept.queueId);
      const [toRemove]=await getQueue();
      assert.equal(toRemove.clientUserMessageId,toCancel.submissionId);
      await assert.rejects(controller.messageQueue.startBranch(queueSession.id,kept.queueId),/아직 원본에 전달되지 않은/);
      assert.equal(toRemove.input[1].type,'image');
      assert.equal(toRemove.input[1].url,'data:image/png;base64,'+(await fs.readFile(path.join(__dirname,'../public/flowrium.png'))).toString('base64'));
      const unrelated=await desktop.request('thread/queue/add',{threadId:queueThread,input:[{type:'text',text:'원본 자체 대기'}],clientUserMessageId:require('node:crypto').randomUUID()});
      await controller.cancelQueuedMessage(queueSession.id,kept.queueId);
      assert.deepEqual((await getQueue()).map(q=>q.id),[unrelated.queuedSubmission.id]);
      await desktop.request('thread/queue/delete',{threadId:queueThread,queuedSubmissionId:unrelated.queuedSubmission.id});
      const neverSent=queueInput('접수 전에 끊겨 로컬 표시만 정리할 지시');
      await controller.send(neverSent);
      const nativeRequest=reader.request.bind(reader);
      let interruptedAdds=0;
      reader.request=(method,...args)=>{
        if(method==='thread/queue/add'){interruptedAdds++;return Promise.reject(Error('요청 전 연결 종료'));}
        return nativeRequest(method,...args);
      };
      assert.equal((await controller.messageQueue.sendToCodex(queueSession.id,neverSent.submissionId)).nativeDelivery,'uncertain');
      await controller.messageQueue.sendToCodex(queueSession.id,neverSent.submissionId);
      assert.equal(interruptedAdds,1);
      assert.equal((await getQueue()).length,0);
      await controller.messageQueue.clearUnconfirmed(queueSession.id,neverSent.submissionId);
      const cleared=queueSession.queuedMessages.find(q=>q.id===neverSent.submissionId);
      assert(cleared.nativeCleared && cleared.status==='cancelled');
      reader.request=nativeRequest;
      const waiting=await controller.send(handed);
      // Simulate the previous release's already durable waiting request.
      delete queueSession.queuedMessages.find(q=>q.id===waiting.queueId).nativeQueueAvailable;await store.save();
      const realRequest=reader.request.bind(reader);
      reader.request=async(method,...args)=>{
        const result=await realRequest(method,...args);
        if(method==='thread/queue/add'){nativeAdds++;throw Error('전송 성공 직후 연결 종료');}
        return result;
      };
      const first=await controller.messageQueue.sendToCodex(queueSession.id,waiting.queueId);
      assert.equal(first.nativeDelivery,'uncertain');assert.equal(nativeAdds,1);
      const concurrent=await Promise.all([1,2].map(()=>controller.messageQueue.sendToCodex(queueSession.id,waiting.queueId)));
      assert(concurrent.every(r=>r.nativeDelivery==='queued'));assert.equal(nativeAdds,1);
      assert.deepEqual((await getQueue()).map(q=>q.clientUserMessageId),[handed.submissionId]);
      // The consumer survives the whole Flowrium shutdown and restart.
      await controller.shutdown();await runtime.shutdown();
      store=new Store(path.join(root,'flowrium'));await store.load();queueSession=store.session(queueSession.id);
      assert.equal(queueSession.queuedMessages.find(q=>q.id===handed.submissionId).nativeDelivery,'queued');
      primary=makeClient();reader=makeClient();
      controller=new Controller(store,{client:primary,canRun:()=>true,linkedClientFactory:makeClient});
      runtime=new CodexTransfer(store,controller,{readClient:reader,accountOwner:()=> 'synthetic',canRun:()=>true});
      await controller.connect();
    } finally {releaseWork.resolve();}
    await originalDone;
    async function settle(request){
      const deadline=Date.now()+45000;
      while(Date.now()<deadline){
        await controller.messageQueue.flush(queueSession.id);
        if(queueSession.queuedMessages.find(q=>q.id===request.submissionId)?.status==='sent')break;
        await new Promise(r=>setTimeout(r,200));
      }
      assert.equal(queueSession.queuedMessages.find(q=>q.id===request.submissionId)?.status,'sent');
      const {data}=await desktop.request('thread/turns/list',{threadId:queueThread,itemsView:'summary',limit:20});
      assert.equal(data.flatMap(t=>t.items||[]).filter(i=>i.type==='userMessage'&&i.clientId===request.submissionId).length,1);
    }
    await settle(handed);
    assert.deepEqual(imageDeliveries,[1],'사진과 지시가 같은 모델 요청에 한 번 전달되어야 합니다.');
    imageRequestText=undefined;
    const idleQueue=queueInput('원래 창이 대기 중일 때 보내기');
    const idleResult=await controller.send(idleQueue);
    assert(idleResult.waitingForWriter && idleResult.nativeQueueAvailable);
    await controller.messageQueue.sendToCodex(queueSession.id,idleQueue.submissionId);
    await settle(idleQueue);
    await assert.rejects(controller.cancelQueuedMessage(queueSession.id,idleQueue.submissionId),/이미/);
    let finished;
    for(let i=0;i<80;i++){
      finished=await D.snapshot(desktop,queueThread,cwd);
      if(finished.messages.filter(m=>m.role==='assistant').length===4)break;
      await new Promise(r=>setTimeout(r,100));
    }
    assert.deepEqual(finished.messages.filter(m=>m.role==='user').map(m=>m.text),['원본 큐 수신 시험','작업을 잠시 보류합니다',handed.text,idleQueue.text]);
    assert.equal(finished.messages.filter(m=>m.role==='assistant').length,4);
    await monitor.scan(runtime);
    assert(queueSession.messages.some(m=>m.text===idleQueue.text));
    console.log('원본 별도 설정 선택 / 기본 로컬 대기 / 실행·유휴 소유자 자동 인수 / 잘못된 계정 차단 / 주변 요청 보존 취소 / 응답 유실·동시 제출·재시작 뒤 1회 실행과 답변 동기화');

    const completedOriginalUsers=finished.messages.filter(message=>message.role==='user').map(message=>message.text);
    const completedOriginalTurns=finished.raw.turns.map(turn=>turn.id);
    const branchSourceText='분기와 동시에 원본에서 계속되는 작업';
    const branchInput={...queueInput('원본을 기다리지 않고 분기에서 실행'),attachments:[picture.id]};
    const sourceStarted=Promise.withResolvers(),sourceRelease=Promise.withResolvers();
    hold={started:sourceStarted,release:sourceRelease};
    const sourceDone=onceEvent(desktop,'notification',event=>event.method==='turn/completed'&&event.params.threadId===queueThread);
    await desktop.request('turn/start',{threadId:queueThread,input:[{type:'text',text:branchSourceText}]});
    try {
      await sourceStarted.promise;
      const justBeforeBranch=requests;
      const deliveryStart=imageDeliveries.length;
      imageRequestText=branchInput.text;
      const pending=await controller.send(branchInput);
      assert(pending.queued && pending.waitingForWriter);
      assert.equal((await getQueue()).length,0);
      const sendBranch=controller.send;
      controller.send=async function(input,...options) {
        if (input.submissionId===pending.queueId && input.sessionId!==queueSession.id)
          throw Error('시험용 분기 전송 중단');
        return sendBranch.call(this,input,...options);
      };
      try {
        await assert.rejects(controller.messageQueue.startBranch(queueSession.id,pending.queueId),/시험용 분기 전송 중단/);
      } finally {controller.send=sendBranch;}
      const recoveryStore=new Store(path.join(root,'flowrium'));
      await recoveryStore.load();
      const persisted=recoveryStore.session(queueSession.id).queuedMessages.find(row=>row.id===pending.queueId);
      assert(persisted.branchSessionId);
      assert.equal(persisted.status,'queued');
      assert(!recoveryStore.session(persisted.branchSessionId).messages.some(message=>message.text===branchInput.text));
      await controller.messageQueue.flush(queueSession.id);
      assert.equal((await getQueue()).length,0);
      assert.equal(requests,justBeforeBranch);
      const branchDone=onceEvent(controller,'event',event=>event.type==='done'&&event.sessionId!==queueSession.id);
      const {session:branch}=await controller.messageQueue.startBranch(queueSession.id,pending.queueId);
      assert.equal(branch.id,persisted.branchSessionId);
      assert.notEqual(branch.id,queueSession.id);
      assert.notEqual(branch.threadId,queueThread);
      const completedBranch=await branchDone;
      assert.equal(completedBranch.sessionId,branch.id);
      assert.equal(completedBranch.status,'completed');
      const repeated=await controller.messageQueue.startBranch(queueSession.id,pending.queueId)
        .then(result=>result.session,error=>{assert.match(error.message,/아직 원본에 전달되지 않은/);});
      if(repeated)assert.equal(repeated.id,branch.id);
      assert.equal(requests,justBeforeBranch+1,'원본이 작업 중이어도 분기에서만 한 번 실행');
      assert.deepEqual(imageDeliveries.slice(deliveryStart),[1]);
      const branchTranscript=await D.snapshot(reader,branch.threadId,cwd);
      assert.deepEqual(branchTranscript.messages.filter(message=>message.role==='user').map(message=>message.text),
        [...completedOriginalUsers,branchInput.text]);
      assert(!branchTranscript.messages.some(message=>message.text===branchSourceText));
      const sourceReceipt=queueSession.queuedMessages.find(row=>row.id===pending.queueId);
      assert.equal(sourceReceipt.branchSessionId,branch.id);
      assert.equal(sourceReceipt.status,'cancelled');
      assert(!controller.messageQueue.pending(queueSession.id));
      assert.equal((await getQueue()).length,0);
    } finally {sourceRelease.resolve();imageRequestText=undefined;}
    assert.equal((await sourceDone).params.turn.status,'completed');
    await controller.messageQueue.flush(queueSession.id);
    const originalAfterBranch=await D.snapshot(reader,queueThread,cwd);
    assert.deepEqual(originalAfterBranch.raw.turns.map(turn=>turn.id).slice(0,-1),completedOriginalTurns);
    assert.deepEqual(originalAfterBranch.messages.filter(message=>message.role==='user').map(message=>message.text),
      [...completedOriginalUsers,branchSourceText]);
    assert.equal((await getQueue()).length,0);
    console.log('원본 작업 진행 중 분기 / 전송 중단 뒤 동일 분기 복구 / 완료된 문맥부터 작업과 첨부를 한 번 전송 / 기존 턴과 원본 실행 보존 / 대기 요청 중복 없음');

    let kickoffLocation=path.join(root,'flowrium-published');await fs.mkdir(kickoffLocation);
    const publicationOperations={};
    const projectPublication=require('../electron/portfolio.cjs').registerPortfolio(
      (name,method)=>{publicationOperations[name]=method;},store,
      {getRuntime:()=>runtime,chooseFolder:async()=>kickoffLocation},
    );
    const projectListing=async folder=>(await desktop.request('project/list',{})).data
      .filter(row=>row.roots.some(entry=>entry.path===folder));
    const published=await publicationOperations.kickoffProject({name:'Flowrium에서 새 프로젝트 만들기'});
    const publicationDeadline=Date.now()+5000;
    let publishedRows;
    do {
      publishedRows=await projectListing(kickoffLocation);
      if(publishedRows.length)break;
      await new Promise(resolve=>setTimeout(resolve,50));
    } while(Date.now()<publicationDeadline);
    assert.equal(publishedRows.length,1,'첫 대화 또는 목록 새로고침 전에도 프로젝트를 Codex에 표시');
    assert.equal(publishedRows[0].name,published.name);
    await trustFixtureProject(store,published);
    const publishedSession=await store.createSession(published.id);
    const publicationStarted=Promise.withResolvers(),publicationRelease=Promise.withResolvers();
    hold={started:publicationStarted,release:publicationRelease};
    const publishedDone=onceEvent(controller,'event',event=>event.type==='done'&&event.sessionId===publishedSession.id);
    try {
      await controller.send({sessionId:publishedSession.id,text:'새 프로젝트에서 첫 작업',mode:'plan'});
      await publicationStarted.promise;
      const now=store.session(publishedSession.id);
      const listing=(await desktop.request('thread/list',{projectId:publishedRows[0].id,useStateDbOnly:true,modelProviders:[]})).data;
      assert(listing.some(row=>row.id===now.threadId),'모델의 최종 답변 전에 새 대화가 Codex의 해당 프로젝트 목록에 표시');
    } finally {publicationRelease.resolve();}
    assert.equal((await publishedDone).status,'completed');
    assert.equal((await projectListing(kickoffLocation)).length,1);

    kickoffLocation=path.join(root,'flowrium-reconnect');await fs.mkdir(kickoffLocation);
    controller.status.authenticated=false;
    runtime.options.canRegisterProject=()=>true;
    const pendingProject=await publicationOperations.kickoffProject({name:'오프라인에서 만든 프로젝트'});
    const persisted=new Store(path.join(root,'flowrium'));await persisted.load();
    assert.equal(persisted.project(pendingProject.id).pendingCodexRegistration,runtime.owner());
    assert.equal((await projectListing(kickoffLocation)).length,0);
    const accountOwner=runtime.options.accountOwner;
    try {
      runtime.options.accountOwner=()=> 'other-synthetic';
      controller.status.authenticated=true;
      await projectPublication.syncProjectNames(await runtime.ready(true));
      assert.equal((await projectListing(kickoffLocation)).length,0,'다른 계정으로 연결하면 프로젝트 등록 보류');
    } finally {runtime.options.accountOwner=accountOwner;delete runtime.options.canRegisterProject;}
    await projectPublication.syncProjectNames(await runtime.ready(true));
    assert.equal((await projectListing(kickoffLocation)).length,1);
    assert.equal(store.project(pendingProject.id).pendingCodexRegistration,undefined);
    console.log('새 프로젝트가 양쪽 목록에 표시 / 응답이 끝나기 전에 해당 원본 대화 목록에 표시 / 오프라인 보관 후 같은 계정에서만 등록 재시도');

    const {TrashRuntime}=require('../electron/trash.cjs');
    const trash=new TrashRuntime(store,controller,{accountOwner:()=> 'synthetic',canRun:()=>true});
    await monitor.scan(runtime);
    const gone=onceEvent(controller,'event',e=>e.type==='sessionList'&&e.removedSessionIds.includes(freshSession.id));
    await desktop.request('thread/delete',{threadId:freshSession.threadId});
    await monitor.scan(runtime);
    await gone;
    assert.equal(store.peekSession(freshSession.id),undefined,'Codex에서 없어진 새 대화가 바로 Flowrium 목록에서도 빠짐');
    const outgoing=await store.createSession(secondProject.id);
    const outgoingDone=onceEvent(controller,'event',e=>e.type==='done'&&e.sessionId===outgoing.id);
    await controller.send({sessionId:outgoing.id,text:'목록에서 함께 지울 대화',mode:'plan'});
    assert.equal((await outgoingDone).status,'completed');
    const outgoingId=store.session(outgoing.id).threadId;
    const listSecond=async archived=>(await desktop.request('thread/list',{projectId:secondRemote.id,limit:30,useStateDbOnly:true,modelProviders:[],archived})).data;
    assert.ok((await listSecond(false)).some(row=>row.id===outgoingId));
    const movedToTrash=await controller.deleteSession(outgoing.id);
    assert.equal(store.peekSession(outgoing.id),undefined);
    assert.ok(!(await listSecond(false)).some(row=>row.id===outgoingId));
    assert.ok((await listSecond(true)).some(row=>row.id===outgoingId));
    const purge=await trash.action({action:'purgePreview',scope:'selected',ids:[movedToTrash.entry.id]});
    assert.deepEqual((await trash.action({action:'purge',token:purge.token,acknowledged:true,confirmText:purge.confirmation,deleteCodexOriginals:true})).failed,[]);
    assert.ok(!(await listSecond(true)).some(row=>row.id===outgoingId));
    assert.equal((await D.readThread(desktop,id,cwd)).id,id);
    console.log('새 대화의 프로젝트 목록 반영 / Codex 삭제 후 자동 목록 제거 / Flowrium 보관과 영구 삭제 반영 / 다른 대화 보존 통과');

    runtime.options.syncProjectNames=projectPublication.syncProjectNames;
    runtime.options.codexHome=profile;
    runtime.options.discoverProjectThreads=require('../electron/chat-discovery.cjs').discoverProjectThreads;
    await monitor.scan(runtime);
    const inboundFolder=path.join(root,'desktop-created');
    const linkedName='Codex에서 만든 새 프로젝트';
    await fs.mkdir(inboundFolder);
    runtime.options.allowTemporaryProjects=true;
    const incomingProject=onceEvent(controller,'event',event=>event.type==='projectAdded'&&event.projectAdditions.some(project=>project.name===linkedName),'새 프로젝트 자동 반영');
    const watchStarted=Date.now();
    monitor.start(runtime);
    const origin=await create(linkedName,inboundFolder);
    const added=(await incomingProject).projectAdditions[0];
    const projectDelay=Date.now()-watchStarted;
    assert.equal(added.codexNameLink.id,origin.id);
    assert.equal(added.path,inboundFolder);
    assert.equal(store.state.projects.filter(project=>project.path===inboundFolder).length,1);
    assert.equal(store.state.sessions.filter(session=>session.projectId===added.id).length,0);
    await trustFixtureProject(store,added);
    const inbound=(await desktop.request('thread/start',{cwd:inboundFolder,projectId:origin.id,model:'gpt-5.5',approvalPolicy:'never',sandbox:'read-only'})).thread.id;
    const inboundText='Codex에서 시작한 새 프로젝트 대화';
    const inboundReply='동기화 응답 '+(requests+1);
    const inboundDone=onceEvent(desktop,'notification',event=>event.method==='turn/completed'&&event.params.threadId===inbound,'새 대화의 Codex 답변 완료');
    const discovered=onceEvent(controller,'event',event=>event.type==='session'&&event.session?.threadId===inbound&&event.session.messages.some(message=>message.text===inboundReply),'새 대화 자동 반영');
    try {
      const threadStarted=Date.now();
      await desktop.request('turn/start',{threadId:inbound,input:[{type:'text',text:inboundText}]});
      assert.equal((await inboundDone).params.turn.status,'completed');
      const received=(await discovered).session;
      const threadDelay=Date.now()-threadStarted;
      assert.equal(received.projectId,added.id);
      assert.deepEqual(received.messages.filter(message=>message.role!=='system').map(message=>message.text),[inboundText,inboundReply]);
      await desktop.request('thread/unsubscribe',{threadId:inbound});
      const continuation='Flowrium에서 발견한 프로젝트 대화에 이어서 보낸 요청';
      const continuationDone=onceEvent(controller,'event',event=>event.type==='done'&&event.sessionId===received.id);
      await controller.send({sessionId:received.id,mode:'plan',text:continuation});
      assert.equal((await continuationDone).status,'completed');
      const source=(await D.snapshot(desktop,inbound,inboundFolder)).messages;
      assert.deepEqual(source.filter(message=>message.role!=='system').map(message=>message.text),[inboundText,inboundReply,continuation,'동기화 응답 '+requests]);
      console.log('Codex의 새 프로젝트 '+projectDelay+'ms / 첫 대화와 답변 '+threadDelay+'ms 자동 반영 / Flowrium에서 원본에 이어 보내기');
    } finally { await monitor.stop(runtime); }

    const pathOnlyFolder=path.join(root,'desktop-path-only');
    await fs.mkdir(pathOnlyFolder);
    async function nextCatalogSecond(createdAt) {
      assert(Number.isSafeInteger(createdAt));
      // Project and thread creation timestamps have whole-second precision.
      const delay=(createdAt+1)*1000-Date.now();
      if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay+10));
    }
    async function completePathOnlyThread(text) {
      const {thread}=await desktop.request('thread/start',{cwd:pathOnlyFolder,model:'gpt-5.5',approvalPolicy:'never',sandbox:'read-only'});
      const reply='동기화 응답 '+(requests+1);
      const done=onceEvent(desktop,'notification',event=>event.method==='turn/completed'&&event.params.threadId===thread.id);
      await desktop.request('turn/start',{threadId:thread.id,input:[{type:'text',text}]});
      assert.equal((await done).params.turn.status,'completed');
      const listed=(await reader.request('thread/list',{cwd:pathOnlyFolder,limit:10,useStateDbOnly:true,modelProviders:[]})).data
        .find(row=>row.id===thread.id);
      assert(listed,'독립 App Server 목록에 기존 대화를 먼저 기록해야 합니다.');
      assert.equal(listed.cwd,pathOnlyFolder);
      assert.equal(listed.projectId,null,'Codex 프로젝트 ID 없는 대화를 재현합니다.');
      await desktop.request('thread/unsubscribe',{threadId:thread.id});
      return {listed,text,reply};
    }
    const historic=await completePathOnlyThread('프로젝트가 생기기 전에 같은 폴더에서 끝낸 대화');
    await nextCatalogSecond(historic.listed.createdAt);
    const pathOnlyProject=await create('같은 작업 폴더로 이어가는 Codex 프로젝트',pathOnlyFolder);
    await nextCatalogSecond(pathOnlyProject.createdAt);
    const previous=await completePathOnlyThread('프로젝트 등록 뒤 Flowrium을 열기 전에 끝낸 대화');
    assert(historic.listed.createdAt<pathOnlyProject.createdAt&&pathOnlyProject.createdAt<previous.listed.createdAt);
    await nextCatalogSecond(previous.listed.createdAt);
    const registeredSince=runtime.discovery.registeredSince;
    runtime.discovery=undefined;
    const accountLookups=[];
    const requestAccountListing=runtime.client.request;
    runtime.client.request=async(method,params,...args)=>{
      if(method==='thread/list'&&params?.currentAccountOnly&&params.cwd===pathOnlyFolder)
        accountLookups.push(params.includedThreadIds);
      return requestAccountListing.call(runtime.client,method,params,...args);
    };
    try{await monitor.scan(runtime);}
    finally{runtime.client.request=requestAccountListing;}
    assert.deepEqual(accountLookups,[[previous.listed.id]],'경로 전용 과거 대화를 연결하기 전에 현재 계정 목록에서 확인합니다.');
    assert.equal(runtime.discovery.registeredSince,registeredSince,'다시 실행해도 같은 계정의 등록 시각을 유지합니다.');
    assert(registeredSince<=historic.listed.createdAt&&previous.listed.createdAt<runtime.discovery.since,
      '두 대화 모두 기기의 계정 등록 이후이며 이번 실행 전이어야 합니다.');
    const bound=store.state.projects.find(row=>row.codexNameLink?.id===pathOnlyProject.id);
    assert(bound,'Codex 프로젝트를 같은 로컬 폴더에 연결해야 합니다.');
    await trustFixtureProject(store,bound);
    const linkedPrevious=store.state.sessions.find(row=>row.threadId===previous.listed.id);
    assert(linkedPrevious,'이번 시작 전 완료한 경로 전용 대화가 같은 프로젝트에 자동 연결돼야 합니다.');
    assert.equal(linkedPrevious.projectId,bound.id);
    assert.equal(store.state.sessions.filter(row=>row.threadId===previous.listed.id).length,1);
    assert(!store.state.sessions.some(row=>row.threadId===historic.listed.id),'프로젝트 생성 전 대화는 자동으로 가져오지 않습니다.');
    const previousContinuation='Flowrium의 같은 대화에서 이어서 보낸 추가 요청';
    const previousDone=onceEvent(controller,'event',event=>event.type==='done'&&event.sessionId===linkedPrevious.id);
    await controller.send({sessionId:linkedPrevious.id,mode:'plan',text:previousContinuation});
    assert.equal((await previousDone).status,'completed');
    assert.equal(store.session(linkedPrevious.id).threadId,previous.listed.id);
    const expected=[previous.text,previous.reply,previousContinuation,'동기화 응답 '+requests];
    const continued=await D.snapshot(reader,previous.listed.id,pathOnlyFolder);
    assert.deepEqual(continued.messages.filter(message=>message.role!=='system').map(message=>message.text),expected);
    console.log('다시 실행하기 전에 끝낸 Codex 경로 전용 대화 / 같은 프로젝트 연결과 원래 ID에서 이어서 응답 / 프로젝트 생성 전 대화 제외');

    const {models}=await controller.connect();
    assert.deepEqual(models.filter(model=>model.supportedReasoningEfforts?.some(row=>row.reasoningEffort==='persistent')).map(model=>model.id),['gpt-6.3-astra']);
    const persistentChat=await store.createSession(project.id,{title:'Persistent 시험 대화'});
    persistentSample={text:'Persistent 동작을 확인하는 합성 요청'};
    const persistentDone=onceEvent(controller,'event',event=>event.type==='done' && event.sessionId===persistentChat.id);
    await controller.send({sessionId:persistentChat.id,mode:'plan',text:persistentSample.text,model:'gpt-6.3-astra',effort:'persistent'});
    assert.equal((await persistentDone).status,'completed');
    assert.equal(persistentSample.model,'gpt-6.3-astra');
    assert.equal(persistentSample.instructions,true);
    console.log('실제 내장 Codex의 GPT-6.3 Astra 카탈로그와 합성 요청의 Persistent 실행 지시 확인');

    const {id:projectChatId} = await store.createSession(project.id);
    controller.options.applicationTools = () => [{name:'flowrium_fixture', description:'시험용 Flowrium 도구',
      inputSchema:{type:'object',properties:{},additionalProperties:false}}];
    const projectDone = onceEvent(controller,'event',event=>event.type==='done' && event.sessionId===projectChatId);
    await controller.send({sessionId:projectChatId,mode:'plan',text:'Flowrium에서 만든 프로젝트 대화'});
    assert.equal((await projectDone).status,'completed');
    const projectChat = store.session(projectChatId);
    assert.equal(projectChat.applicationTools,true);
    const nativeProjectThread = projectChat.desktopThread.threadId;
    await resumeWhenReleased(desktop,{threadId:nativeProjectThread,excludeTurns:true,cwd,approvalPolicy:'never',sandbox:'read-only'});
    const continuation = 'Codex에 열어 둔 같은 프로젝트 대화에 이어 쓴 요청';
    const continuedInDesktop = onceEvent(desktop,'notification',event=>event.method==='turn/completed' && event.params.threadId===nativeProjectThread);
    const queuedProject = await controller.send({sessionId:projectChat.id,mode:'plan',text:continuation},{fromComposer:true});
    assert(queuedProject.waitingForWriter && queuedProject.autoDeliverToCodex);
    assert.equal((await continuedInDesktop).params.turn.status,'completed');
    const {data:projectTurns} = await desktop.request('thread/turns/list',{threadId:nativeProjectThread,itemsView:'summary',limit:5});
    assert.equal(projectTurns.flatMap(turn=>turn.items).filter(item=>item.type==='userMessage' && item.clientId===queuedProject.queueId).length,1);
    await monitor.scan(runtime);
    assert.equal(projectChat.messages.filter(message=>message.text===continuation).length,1);
    assert.equal(projectChat.messages.at(-1).text,'동기화 응답 '+requests);
    console.log('Flowrium이 만든 프로젝트 대화를 Codex가 연 상태 / 보내기 한 번으로 접수·원본 한 번 실행·답변 동기화');

    const activeStarted=Promise.withResolvers(), activeReleased=Promise.withResolvers();
    hold={started:activeStarted,release:activeReleased};
    const earlier=await desktop.request('turn/start',{threadId:nativeProjectThread,input:[{type:'text',text:'Codex에서 진행하는 기존 작업'}]});
    const followUp={sessionId:projectChat.id,mode:'plan',text:'진행 중에 Flowrium에서 추가한 요청',submissionId:require('node:crypto').randomUUID()};
    const originalRequest=reader.request;
    let submissions=0;
    reader.request=async function(method,params,...args){
      const result=await originalRequest.call(this,method,params,...args);
      if(method==='thread/queue/add' && params.clientUserMessageId===followUp.submissionId){
        submissions++;
        throw Error('원본 접수 후 전송 연결 끊김');
      }
      return result;
    };
    const afterEarlier=onceEvent(desktop,'notification',event=>event.method==='turn/completed' &&
      event.params.threadId===nativeProjectThread && event.params.turn.id!==earlier.turn.id);
    try {
      await activeStarted.promise;
      await Promise.all([1,2].map(()=>controller.send(followUp,{fromComposer:true})));
      const limit=Date.now()+10000;
      let accepted;
      while(Date.now()<limit){
        const {data}=await desktop.request('thread/queue/list',{threadId:nativeProjectThread});
        accepted=data.filter(row=>row.clientUserMessageId===followUp.submissionId);
        if(accepted.length)break;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      assert.equal(accepted?.length,1,'기존 작업을 중단하거나 버튼을 누르지 않고 원본에 접수');
    } finally {activeReleased.resolve();}
    assert.equal((await afterEarlier).params.turn.status,'completed');
    reader.request=originalRequest;
    assert.equal(submissions,1);
    const {data:afterActive}=await desktop.request('thread/turns/list',{threadId:nativeProjectThread,itemsView:'summary',limit:10});
    assert.equal(afterActive.flatMap(turn=>turn.items).filter(item=>item.clientId===followUp.submissionId).length,1);
    await monitor.scan(runtime);
    assert.equal(projectChat.messages.filter(message=>message.text===followUp.text).length,1);
    console.log('Codex가 작업 중일 때 자동 접수 / 접수 응답 유실 및 동일 ID 재요청 뒤에도 한 번만 실행');

    console.log('18MiB가 넘는 원본 / 기존 방식 응답 한도 초과 재현 / 원본 전체 보존과 같은 대화 답변 통과');
    console.log('서로 다른 앱 서버의 대화 제목 왕복 / 미열람 대화 제목 수신 / 프로젝트 이름 왕복과 순서 이동 / 관련 없는 카드 및 파일 경로 보존 / 재실행 복원 통과');
    console.log('독립 Codex 앱 서버 두 개의 같은 대화 3회 왕복 / 원래 본문과 순서 보존 / 버튼 없는 수신 / 상대 프로세스를 종료하지 않고 재개 통과');
  } finally {
    let shutdownError;
    for(const resource of [controller,runtime]){
      try{await resource?.shutdown();}catch(error){shutdownError??=error;}
    }
    for(const client of [desktop,primary,reader])client?.close();
    if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
    await fs.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:200});
    if(shutdownError)throw shutdownError;
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
