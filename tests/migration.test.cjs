const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Store}=require('../electron/store.cjs');
const {Migration,nativeSnapshot,recoverMigrations}=require('../electron/migration.cjs');
const F=require('../electron/migration-files.cjs');
const {legacySnapshot,frontmatter}=require('../electron/migration-legacy.cjs');
const {addAttachments,resolveAttachments}=require('../electron/chat-attachments.cjs');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'flowrium-migration-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const source=path.join(root,'원본'),target=path.join(root,'대상'),exports=path.join(root,'묶음');for(const p of [source,target,exports])await fs.mkdir(p);const store=new Store(path.join(root,'설정A'));await store.load();const p=await store.addProject(source),s=await store.createSession(p.id,{title:'이관할 대화'});return{root,source,target,exports,store,p,s};}
async function exportImport(t,opts={}){const x=await fixture(t);const snapshot=await nativeSnapshot(x.store,{includeFiles:true},{accountRevision:()=>0});const bundle=await F.writeBundle(snapshot,x.exports);const other=new Store(path.join(x.root,'설정B'));await other.load();let stopped=0;const m=new Migration(other,{chooseDirectory:async kind=>kind==='source'?bundle:x.target,accountRevision:()=>0,beforeApply:async()=>{stopped++;},...opts});const plan=await m.action({action:'previewImport'});await m.action({action:'target',id:plan.id});return{...x,snapshot,bundle,other,m,plan,stopped:()=>stopped};}
test('프로젝트 대화 개정 / 첨부 / 기억 / 설정 / 원문을 새 식별자로 보존하고 원본을 변경하지 않는다',async t=>{
 const x=await fixture(t),attachments=await addAttachments(x.store,x.p.id,[{name:'근거.txt',type:'text/plain',bytes:Buffer.from('첨부 원본')}]);
 const s=x.store.session(x.s.id);s.messages.push({id:randomUUID(),role:'user',text:'원문 질문',createdAt:new Date().toISOString(),attachments});s.threadId='이전엔진실행';await x.store.save();s.messages.push({id:randomUUID(),role:'assistant',text:'답변과 실행 기록',createdAt:new Date().toISOString(),reaction:'like'});await x.store.save();
 const mid=randomUUID(),rev=randomUUID();await fs.mkdir(path.join(x.source,'.flowrium','memory',mid),{recursive:true});await fs.writeFile(path.join(x.source,'.flowrium','memory',mid,'first.json'),JSON.stringify({version:1,id:mid,projectId:x.p.id,rev,parent:null,at:new Date().toISOString(),title:'기억',body:'보존할 내용',role:'',link:'',linked:false,deleted:false}));
 await fs.writeFile(path.join(x.source,'문서.md'),'작업 파일');await fs.writeFile(path.join(x.source,'.env'),'API_KEY=제외해야함');
 const before=await F.walk(x.source),snapshot=await nativeSnapshot(x.store,{includeFiles:true}),bundle=await F.writeBundle(snapshot,x.exports),other=new Store(path.join(x.root,'설정B'));await other.load();
 const m=new Migration(other,{chooseDirectory:async k=>k==='source'?bundle:x.target,beforeApply:async()=>{}}),p=await m.action({action:'previewImport'});await m.action({action:'target',id:p.id});const result=await m.action({action:'applyImport',id:p.id,includeSettings:true});
 assert.equal(result.status,'completed');assert.equal(result.restartRequired,true);assert.notEqual(result.projects[0].id,x.p.id);assert(snapshot.excluded.some(v=>v.endsWith('.env')));
 const loaded=new Store(path.dirname(other.file));await loaded.load();const restored=loaded.state.sessions[0];assert.equal(restored.messages[0].text,'원문 질문');assert.equal(restored.messages[1].reaction,'like');assert.equal(restored.threadId,undefined);assert.notEqual(restored.id,x.s.id);const resolved=await resolveAttachments(loaded,restored.projectId,[attachments[0].id]);assert.equal(await fs.readFile(resolved[0].path,'utf8'),'첨부 원본');assert.equal(await fs.readFile(path.join(result.projects[0].path,'문서.md'),'utf8'),'작업 파일');
 const after=await F.walk(x.source);assert.deepEqual(after.map(e=>[e.path,e.sha256]),before.map(e=>[e.path,e.sha256]));const inspection=await m.action({action:'inspectReceipt',id:result.id});assert(inspection.files.some(e=>e.path.includes('memory/')));assert(inspection.files.filter(e=>e.path.includes('/sessions/')).length>=3);
 const file=inspection.files.find(e=>e.path==='문서.md');assert.equal((await m.action({action:'readOriginal',id:result.id,index:file.index})).text,'작업 파일');
});
test('미리보기 이후 원본 객체 변경과 계정 전환을 적용 전에 차단한다',async t=>{
 const x=await exportImport(t);const e=x.snapshot.entries[0];await fs.writeFile(path.join(x.bundle,'objects',e.sha256),'변조');await assert.rejects(x.m.action({action:'applyImport',id:x.plan.id,includeSettings:false}),/원본이 바뀌었습니다/);assert.equal(x.stopped(),0);assert.deepEqual(await fs.readdir(x.target),[]);
 let owner=0;const fresh=new Migration(x.other,{accountRevision:()=>owner});const plan=fresh.plan(x.snapshot,'import');owner=1;await assert.rejects(fresh.action({action:'target',id:plan.id}),/계정이 바뀌었습니다/);
});
test('이관해 복원한 Codex 대화는 보관 원문을 유지하고 같은 원문을 다시 사용한다', async t => {
  const x = await fixture(t);
  const { CodexTransfer } = require('../electron/codex-transfer.cjs');
  const { hash } = require('../electron/codex-transfer-data.cjs');
  const thread = { id:randomUUID(), cwd:x.source, name:'원본 대화' };
  const text = '과거 답변과 작업 기록을 보존합니다. '.repeat(16_000);
  const snapshot = observedAt => {
    const raw = {format:'flowrium-codex-source',version:1,observedAt,thread,turns:[{items:[{type:'agentMessage',text}]}]};
    const data = Buffer.from(JSON.stringify(raw, null, 2));
    return { thread, data, sha256:hash(data), contentHash:hash(text) };
  };
  const first = snapshot('2026-11-01T00:00:00.000Z');
  const later = snapshot('2026-11-01T00:05:00.000Z');
  const originalTransfer = new CodexTransfer(x.store,{client:{}});
  const archivePath = await originalTransfer.archive(x.p,first);
  const session = x.store.session(x.s.id);
  session.threadId = thread.id;
  session.codexLink = {version:1,mode:'linked',sourceThreadId:thread.id,ownerHash:hash('원래 계정'),deviceHash:hash('원래 기기'),
    archivePath,snapshotHash:first.contentHash,sourceMessageIds:[],importedAt:'2026-11-01T00:00:00.000Z',sourceUpdatedAt:'2026-11-01T00:00:00.000Z',activeAtImport:false};
  session.messages.push({id:randomUUID(),role:'assistant',text:'복원할 답변',createdAt:'2026-11-01T00:00:00.000Z'});
  await x.store.save();

  const bundle = await F.writeBundle(await nativeSnapshot(x.store),x.exports);
  const targetStore = new Store(path.join(x.root,'복원한 기기'));
  await targetStore.load();
  const migration = new Migration(targetStore,{chooseDirectory:async kind=>kind==='source'?bundle:x.target});
  const plan = await migration.action({action:'previewImport'});
  await migration.action({action:'target',id:plan.id});
  const result = await migration.action({action:'applyImport',id:plan.id});
  assert.equal(result.status,'completed');

  const restored = new Store(path.dirname(targetStore.file));
  await restored.load();
  const copiedSession = restored.state.sessions[0];
  assert.equal(copiedSession.threadId,undefined);
  assert.equal(copiedSession.codexLink.mode,'copy');
  assert.equal(copiedSession.codexLink.archivePath,archivePath);
  assert.equal(copiedSession.codexLink.importedAt,'2026-11-01T00:00:00.000Z');
  assert.equal(copiedSession.messages.at(-1).text,'복원할 답변');
  const copiedProject = restored.project(copiedSession.projectId);
  const newTransfer = new CodexTransfer(restored,{client:{}});
  assert.deepEqual(JSON.parse(await newTransfer.readArchive(path.resolve(copiedProject.path,archivePath))),
    {format:'flowrium-codex-source',version:2,thread,turns:[{items:[{type:'agentMessage',text}]}]});
  assert.equal(await newTransfer.archive(copiedProject,later),archivePath);
});
test('중간 쓰기 실패는 등록 정보와 생성한 폴더를 되돌리고 원문과 실패 결과를 남긴다',async t=>{
 const x=await exportImport(t,{afterMutation:async()=>{throw Error('합성 쓰기 실패');}});await assert.rejects(x.m.action({action:'applyImport',id:x.plan.id,includeSettings:false}),/합성 쓰기 실패.*되돌렸습니다.*다시 시작/);assert.deepEqual(await fs.readdir(x.target),[]);assert.equal(await fs.readFile(x.other.file).catch(e=>e.code),'ENOENT');const receipts=await x.m.receipts();assert.equal(receipts[0].status,'rolled-back');assert.equal((await x.m.inspect(receipts[0].id)).files.length,x.snapshot.entries.length);
});
test('같은 묶음과 매핑 재실행은 프로젝트를 중복 생성하지 않는다',async t=>{
 const x=await exportImport(t);const first=await x.m.action({action:'applyImport',id:x.plan.id,includeSettings:false});const restarted=new Store(path.dirname(x.other.file));await restarted.load();const second=new Migration(restarted);const plan=second.plan(await F.readBundle(x.bundle),'import');second.plans.get(plan.id).targets=x.m.plans.get(x.plan.id).targets;const result=await second.action({action:'applyImport',id:plan.id,includeSettings:false});assert.equal(result.duplicate,true);assert.equal(result.id,first.id);assert.equal(restarted.state.projects.length,1);
});
test('현재 계정 일반 / 통합 대화를 기존 대화와 함께 보존하고 다른 계정은 내보내지 않는다',async t=>{
 const x=await fixture(t);x.store.conversations.getOwner=()=> '현재계정';await x.store.syncConversationOwner();const general=await x.store.conversations.ensure('general');await x.store.createSession(general.id,{title:'가져갈 일반 대화',messages:[{id:randomUUID(),role:'user',text:'일반 질문',createdAt:new Date().toISOString()}]});x.store.conversations.getOwner=()=> '다른계정';await x.store.syncConversationOwner();const hidden=await x.store.conversations.ensure('general');await x.store.createSession(hidden.id,{title:'다른계정 비공개'});x.store.conversations.getOwner=()=> '현재계정';await x.store.syncConversationOwner();const snap=await nativeSnapshot(x.store);assert.equal(snap.projects.filter(p=>p.scope==='general').length,1);assert.equal(JSON.stringify(F.publicManifest(snap)).includes('다른계정 비공개'),false);
 const bundle=await F.writeBundle(snap,x.exports),other=new Store(path.join(x.root,'설정B'));await other.load();const current=await other.conversations.ensure('general');await other.createSession(current.id,{title:'원래 일반 대화'});const m=new Migration(other,{chooseDirectory:async k=>k==='source'?bundle:x.target}),plan=await m.action({action:'previewImport'});await m.action({action:'target',id:plan.id});await m.action({action:'applyImport',id:plan.id,includeSettings:false});const loaded=new Store(path.dirname(other.file));await loaded.load();await loaded.syncConversationOwner();assert.deepEqual(loaded.conversations.sessions().map(s=>s.title).sort(),['가져갈 일반 대화','원래 일반 대화']);
});
test('다른 형식의 프로젝트 카드 / 도구 기록 / 첨부 / 기억을 변환하고 비밀값을 제외한다',async t=>{
 const x=await fixture(t),root=path.join(x.root,'기존 자료'),workspace=path.join(x.root,'작업 공간'),memory=path.join(x.root,'기억');for(const p of [path.join(root,'data','projects'),path.join(root,'data','state','chats'),path.join(root,'data','state','uploads','file1'),path.join(workspace,'demo'),memory])await fs.mkdir(p,{recursive:true});
 await fs.writeFile(path.join(root,'data','projects','demo.md'),'---\nname: 합성 프로젝트\nfolder: demo\nno: 3\nmembers: [가, 나]\nchecklist:\n  - text: 검증하기\n    done: false\n---\n프로젝트 원문');await fs.writeFile(path.join(workspace,'demo','file.txt'),'작업 원문');await fs.writeFile(path.join(memory,'rule.md'),'---\nname: 기억 제목\n---\n기억 본문');
 const state=path.join(root,'data','state');await fs.writeFile(path.join(state,'chats.json'),JSON.stringify([{id:'chat1',scope:'demo',title:'원본 대화',createdAt:1000,updatedAt:2000,sessionId:'외부엔진세션'}]));await fs.writeFile(path.join(state,'chats','chat1.json'),JSON.stringify([{kind:'user',id:'a',at:1000,text:'질문',attachments:[{id:'file1',name:'a.txt',type:'text/plain',size:4}]},{kind:'tool',id:'b',at:1500,name:'shell',input:'원본 명령',output:'도구 결과',status:'done'},{kind:'assistant',id:'c',at:2000,text:'응답'}]));await fs.writeFile(path.join(state,'uploads','file1','a.txt'),'첨부');await fs.writeFile(path.join(state,'google.json'),'인증 파일');await fs.writeFile(path.join(state,'settings.json'),JSON.stringify({theme:'blue',apiKey:'절대 내보내지 않음',nested:{refreshToken:'개인 토큰'}}));
 const snapshot=await legacySnapshot(root,{workspace,memory,includeFiles:true});assert(snapshot.excluded.some(v=>v.includes('google.json')));assert(snapshot.excluded.some(v=>v.includes('apiKey')));assert.equal(JSON.stringify(F.publicManifest(snapshot)).includes('절대 내보내지 않음'),false);const serialized=(await Promise.all(snapshot.entries.map(e=>F.content(e)))).map(e=>e.toString()).join('\n');assert(!serialized.includes('절대 내보내지 않음'));assert(serialized.includes('도구 결과'));assert(serialized.includes('외부엔진세션'));
 const other=new Store(path.join(x.root,'설정B'));await other.load();const m=new Migration(other),plan=m.plan(snapshot,'import');m.plans.get(plan.id).targets[snapshot.projects[0].key]=path.join(x.target,'이관 프로젝트');const result=await m.action({action:'applyImport',id:plan.id,includeSettings:true});const loaded=new Store(path.dirname(other.file));await loaded.load();assert.equal(loaded.state.sessions[0].messages[1].role,'system');assert(loaded.state.sessions[0].messages[1].text.includes('도구 결과'));assert.equal(await fs.readFile(path.join(result.projects[0].path,'file.txt'),'utf8'),'작업 원문');
});
test('안전하지 않은 경로 / 심볼릭 링크 / Windows 이름 충돌 / YAML 별칭과 예약 키를 차단한다',async t=>{
 const x=await fixture(t);assert.throws(()=>F.safe('../침입'),/안전하지/);assert.throws(()=>F.safe('aux.txt'),/Windows/);await fs.symlink(x.target,path.join(x.source,'연결'));await assert.rejects(nativeSnapshot(x.store,{includeFiles:true}),/연결 파일/);assert.throws(()=>frontmatter('---\na: &x [x]\nb: *x\n---\n본문'),/별칭/);assert.throws(()=>frontmatter('---\n__proto__: x\n---\n본문'),/예약된 키/);assert.throws(()=>frontmatter('---\na: 1\na: 2\n---\n본문'),/문법/);const manifest={format:'flowrium-transfer',version:1,id:randomUUID(),projects:[],files:[{group:'raw',path:'File.txt',size:0,sha256:F.digest('')},{group:'raw',path:'file.txt',size:0,sha256:F.digest('')}]};assert.throws(()=>F.validateManifest(manifest),/대소문자/);
});
test('이전 형식의 로그인 프로필은 읽지 않고 설정과 대화는 보관한다', async t => {
 const fixtureData = await fixture(t);
 const root = path.join(fixtureData.root, '이전 앱');
 const state = path.join(root, 'data', 'state');
 const cards = path.join(root, 'data', 'projects');
 await fs.mkdir(cards, {recursive:true});
 await fs.writeFile(path.join(cards, 'source.md'), '---\nname: 프로젝트\nfolder: "."\n---\n프로젝트 파일도 확인');
 await fs.mkdir(path.join(state, 'chats'), {recursive:true});
 await fs.writeFile(path.join(state, 'login.json'), '읽으면 JSON 구문 오류가 생기는 시험용 로그인 자료');
 await fs.writeFile(path.join(root, 'login.json'), JSON.stringify({page:'프로젝트의 일반 화면 자료'}));
 await fs.writeFile(path.join(state, 'settings.json'), JSON.stringify({theme:'blue'}));
 await fs.writeFile(path.join(state, 'chats.json'), JSON.stringify([{id:'chat-1', title:'합성 대화', scope:'global'}]));
 await fs.writeFile(path.join(state, 'chats', 'chat-1.json'), JSON.stringify([{type:'user', text:'기억할 합성 대화'}]));

 const snapshot = await legacySnapshot(root, {workspace:root, memory:state, includeFiles:true});
 assert(snapshot.excluded.includes('원본 상태/login.json'));
 assert(snapshot.excluded.includes('프로젝트/data/state/login.json'));
 assert(snapshot.excluded.includes('기억/login.json'));
 assert(!snapshot.entries.some(entry => ['state/login.json','data/state/login.json','memory/login.json'].includes(entry.path)));
 assert(snapshot.entries.some(entry => entry.group === 'legacy-source' && entry.path === 'login.json'));
 assert(!snapshot.sourceChecks.some(entry => entry.source === path.join(state, 'login.json')));
 const settings = snapshot.entries.find(entry => entry.path === 'state/settings.json');
 assert.deepEqual(JSON.parse((await F.content(settings)).toString()), {theme:'blue'});
 const original = snapshot.entries.find(entry => entry.path === 'chats/chat-1.json');
 assert.equal(JSON.parse((await F.content(original)).toString())[0].text, '기억할 합성 대화');
 assert(snapshot.projects.some(project => project.scope === 'integrated'));
});
test('다른 형식 원본이 미리보기 후 바뀌면 변환 캐시가 있어도 적용하지 않는다',async t=>{
 const x=await fixture(t),root=path.join(x.root,'자료');await fs.mkdir(path.join(root,'data','projects'),{recursive:true});await fs.mkdir(path.join(root,'data','state'),{recursive:true});const file=path.join(root,'data','projects','a.md');await fs.writeFile(file,'---\nname: 프로젝트\n---\n원문');const snap=await legacySnapshot(root),m=new Migration(x.store),plan=m.plan(snap,'import');m.plans.get(plan.id).targets[snap.projects[0].key]=path.join(x.target,'새 프로젝트');await fs.writeFile(file,'변경된 원문');await assert.rejects(m.action({action:'applyImport',id:plan.id}),/원본이 바뀌었습니다/);
});
test('적용 중 프로세스가 종료되면 다음 기동에서 원복하고 복구 결과를 남긴다',async t=>{
 const x=await exportImport(t),{spawn}=require('node:child_process');await x.other.saveSettings({theme:'dark'});const before=await fs.readFile(x.other.file);
 const code=`const {Store}=require('./electron/store.cjs');const{Migration}=require('./electron/migration.cjs');(async()=>{const [profile,bundle,target]=process.argv.slice(1);const s=new Store(profile);await s.load();const m=new Migration(s,{chooseDirectory:async k=>k==='source'?bundle:target,beforeApply:async()=>{},afterMutation:async()=>process.exit(73)});const p=await m.action({action:'previewImport'});await m.action({action:'target',id:p.id});await m.action({action:'applyImport',id:p.id,includeSettings:true});})().catch(e=>{console.error(e);process.exit(1)});`;
 const child=spawn(process.execPath,['-e',code,path.dirname(x.other.file),x.bundle,x.target],{cwd:path.resolve(__dirname,'..'),stdio:['ignore','ignore','pipe']});let stderr='';child.stderr.on('data',b=>stderr+=b);const exit=await new Promise(resolve=>child.on('exit',resolve));assert.equal(exit,73,stderr);assert.equal((await fs.readdir(x.target)).length,1);
 const recovered=await recoverMigrations(path.dirname(x.other.file));assert.equal(recovered.length,1);assert.equal(recovered[0].status,'rolled-back',JSON.stringify(recovered));assert.deepEqual(await fs.readdir(x.target),[]);assert.deepEqual(await fs.readFile(x.other.file),before);assert.deepEqual(await recoverMigrations(path.dirname(x.other.file)),[]);
});
test('음성 공개 설정만 현재 계정 경로로 이관하고 암호화 환경변수와 값은 내보내지 않는다',async t=>{
 const x=await fixture(t),{createHash}=require('node:crypto'),owner='합성 원본 계정',key=createHash('sha256').update(owner).digest('hex').slice(0,24),config={id:'recognition',command:'python',args:['server.py'],cwd:x.source,endpoint:'http://127.0.0.1:9890',healthPath:'/health',startupTimeoutMs:30000,environmentNames:['MODEL_TOKEN'],encryptedEnvironment:'비밀 암호문'};await fs.writeFile(path.join(path.dirname(x.store.file),'voice-servers-'+key+'.json'),JSON.stringify({version:1,revision:2,servers:{recognition:config}}));const snap=await nativeSnapshot(x.store,{includeFiles:true},{accountRevision:()=>1,accountOwner:()=>owner});const entry=snap.entries.find(e=>e.path==='voice-servers.json');assert(entry);const text=(await F.content(entry)).toString();assert(!text.includes('비밀 암호문'));assert(!text.includes('encryptedEnvironment'));assert(text.includes('MODEL_TOKEN'));
 const other=new Store(path.join(x.root,'설정B'));await other.load();const newOwner='합성 대상 계정',m=new Migration(other,{accountOwner:()=>newOwner}),plan=m.plan(snap,'import');m.plans.get(plan.id).targets[snap.projects[0].key]=path.join(x.target,'프로젝트');await m.action({action:'applyImport',id:plan.id,includeSettings:true});const newKey=createHash('sha256').update(newOwner).digest('hex').slice(0,24),restored=JSON.parse(await fs.readFile(path.join(path.dirname(other.file),'voice-servers-'+newKey+'.json'),'utf8'));assert.equal(restored.servers.recognition.encryptedEnvironment,'');assert.equal(restored.servers.recognition.cwd,path.join(await fs.realpath(x.target),'프로젝트'));assert.deepEqual(restored.servers.recognition.environmentNames,['MODEL_TOKEN']);
});
test('기존 프로젝트와 충돌하는 포트는 새 사본에서 비활성화하고 원래 개정과 번호를 보관한다',async t=>{
 const x=await fixture(t),{formula,readAssignment}=require('../electron/project-ports.cjs');await fs.mkdir(path.join(x.source,'.flowrium','ports'));await fs.writeFile(path.join(x.source,'.flowrium','ports','first.json'),JSON.stringify({version:1,previous:null,data:{projectId:x.p.id,revision:randomUUID(),enabled:true,number:97,mode:'automatic',ports:formula(97),updatedAt:new Date().toISOString()}}));const snapshot=await nativeSnapshot(x.store),m=new Migration(x.store),plan=m.plan(snapshot,'import');m.plans.get(plan.id).targets[snapshot.projects[0].key]=path.join(x.target,'사본');const result=await m.action({action:'applyImport',id:plan.id,includeSettings:false});const loaded=new Store(path.dirname(x.store.file));await loaded.load();assert.equal((await readAssignment(loaded,x.p.id)).number,97);const copy=await readAssignment(loaded,result.projects[0].id);assert.equal(copy.enabled,false);assert.equal(copy.number,null);assert(result.warnings.some(w=>w.includes('비활성화')));assert.equal((await fs.readdir(path.join(result.projects[0].path,'.flowrium','ports'))).length,2);
});
test('최초 설치의 없는 프로필은 허용하고 복구 미완료 결과는 다음 기동에서도 실행 차단 대상으로 유지한다',async t=>{
 const x=await fixture(t);assert.deepEqual(await recoverMigrations(path.join(x.root,'아직 없는 프로필')),[]);const base=path.dirname(x.store.file),id=randomUUID(),root=path.join(base,'migration-records',id);await fs.mkdir(root,{recursive:true});await fs.writeFile(path.join(root,'receipt.json'),JSON.stringify({id,status:'recovery-required',at:new Date().toISOString(),projects:[],path:root,rollbackErrors:['확인할 복구 자료']}));assert.equal((await recoverMigrations(base))[0].status,'recovery-required');assert.equal((await recoverMigrations(base))[0].status,'recovery-required');
});
test('원본 대기열로 보낸 지시를 취소한 뒤 과거 개정까지 이관하며 원본에 재전송하지 않는다',async t=>{
 const x=await fixture(t),session=x.store.session(x.s.id),threadId=randomUUID(),owner='a'.repeat(64),device='b'.repeat(64);
 await require('./project-trust-fixture.cjs').trustFixtureProject(x.store,x.p);
 const calls=[],rows=[];
 const client={request:async(method,input)=>{
   calls.push(method);
   switch(method){
     case 'thread/read': return {thread:{id:threadId,cwd:x.p.path}};
     case 'thread/turns/list': return {data:[],nextCursor:null};
     case 'thread/queue/list': return {data:[...rows],nextCursor:null};
     case 'thread/queue/add': {
       const added={...input,id:randomUUID()};rows.push(added);return {queuedSubmission:added};
     }
     case 'thread/queue/delete': assert.equal(input.queuedSubmissionId,rows[0].id);rows.pop();return {deleted:true};
     default: throw Error(method);
   }
 }};
 const runtime={store:x.store,client,owner:()=>owner,device:async()=>device,ready:async()=>({owner,revision:0,epoch:0}),guard:()=>{}};
 const controller={store:x.store,codexTransfer:runtime,status:{authenticated:true},options:{},runs:new Map(),emitEvent:()=>{}};
 const {ChatQueue}=require('../electron/chat-queue.cjs'),queue=new ChatQueue(controller);t.after(()=>queue.stopTimers());
 session.threadId=threadId;require('../electron/chat-sync.cjs').bindNative(runtime,session,threadId,x.p.path);await x.store.save();
 const text='이전에 원본 대기열에 등록한 작업',request=await queue.enqueue({sessionId:session.id,text,mode:'plan',waitingForWriter:true});
 await queue.sendToCodex(session.id,request.queueId);
 assert.equal(session.queuedMessages[0].nativeDelivery,'queued');
 await queue.cancel(session.id,request.queueId);
 assert.equal(session.queuedMessages[0].status,'cancelled');assert.equal(rows.length,0);
 const before=await F.walk(x.source),exp=new Migration(x.store,{chooseDirectory:async()=>x.exports});
 const exportPlan=await exp.action({action:'previewExport'}),bundle=await exp.action({action:'export',id:exportPlan.id});
 const other=new Store(path.join(x.root,'새 기기'));await other.load();
 const imp=new Migration(other,{chooseDirectory:async k=>k==='source'?bundle.path:x.target});
 const plan=await imp.action({action:'previewImport'});await imp.action({action:'target',id:plan.id});
 const result=await imp.action({action:'applyImport',id:plan.id});assert.equal(result.status,'completed');
 const restored=new Store(path.dirname(other.file));await restored.load();
 const imported=restored.state.sessions[0].queuedMessages[0];
 assert.equal(imported.status,'cancelled');assert.equal(imported.text,text);assert.equal(imported.nativeThreadId,undefined);
 const repository=restored.repositories.values().next().value;let cleared=0;
 for(const name of await fs.readdir(repository.history)){
   const record=JSON.parse(await fs.readFile(path.join(repository.history,name),'utf8'));
   for(const item of record.session?.queuedMessages||[]){
     assert.equal(item.status,'cancelled');assert.equal(item.nativeDelivery,undefined);assert.equal(item.nativeQueueId,undefined);
     if(item.nativeCleared)cleared++;
   }
 }
 assert(cleared>=2,'원본 접수 중과 접수 완료 개정을 모두 복원한다');
 assert.deepEqual(await F.walk(x.source),before,'원래 프로젝트의 개정과 원문을 보존한다');
 assert.deepEqual(calls.filter(m=>m==='thread/queue/add'||m==='thread/queue/delete'),['thread/queue/add','thread/queue/delete']);
});
test('대기 지시는 취소 상태로 보존하며 팀의 원래 개정은 유지하고 정지 개정만 추가한다',async t=>{
 const x=await fixture(t),session=x.store.session(x.s.id);session.queuedMessages=[{id:randomUUID(),text:'추가 지시',mode:'plan',status:'queued',createdAt:new Date().toISOString(),owner:'원본기기:0'}];await x.store.save();const run=randomUUID(),team=randomUUID(),folder=path.join(x.source,'.flowrium','teams','directed',run);await fs.mkdir(folder,{recursive:true});const record={version:2,id:run,teamId:team,name:'합성 팀',createdAt:new Date().toISOString(),prompt:'검증',roles:[{name:'담당',instruction:'검증',mode:'build'}],directed:{revision:1,phase:'running',autoDispatch:true,autoPM:true,lead:{status:'done'},nodes:[{index:0,title:'업무',task:'검증',steps:[],status:'running',sessionId:session.id}]}};await fs.writeFile(path.join(folder,'00000001.json'),JSON.stringify(record));const snap=await nativeSnapshot(x.store),other=new Store(path.join(x.root,'다른 설정'));await other.load();const m=new Migration(other),plan=m.plan(snap,'import');m.plans.get(plan.id).targets[snap.projects[0].key]=path.join(x.target,'팀 사본');const result=await m.action({action:'applyImport',id:plan.id});const loaded=new Store(path.dirname(other.file));await loaded.load();assert.equal(loaded.state.sessions[0].queuedMessages[0].text,'추가 지시');assert.equal(loaded.state.sessions[0].queuedMessages[0].status,'cancelled');const parent=path.join(result.projects[0].path,'.flowrium','teams','directed',run),original=JSON.parse(await fs.readFile(path.join(parent,'00000001.json'),'utf8')),stopped=JSON.parse(await fs.readFile(path.join(parent,'00000002.json'),'utf8'));assert.equal(original.directed.phase,'running');assert.equal(stopped.directed.phase,'paused');assert.equal(stopped.directed.autoDispatch,false);assert.equal(stopped.directed.nodes[0].status,'interrupted');assert.equal(stopped.directed.nodes[0].sessionId,loaded.state.sessions[0].id);
});
