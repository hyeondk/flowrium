const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Dictionary } = require('../electron/dictionary.cjs');
const { Controller } = require('../electron/controller.cjs');
const { CodexClient } = require('../electron/codex.cjs');
const { Store } = require('../electron/store.cjs');
const { registerConversationScopes } = require('../electron/conversation-scopes.cjs');
const { addTrustedFixtureProject } = require('./project-trust-fixture.cjs');
const limits = require('../electron/dictionary-limits.json');

const ownerA = 'a'.repeat(64), ownerB = 'b'.repeat(64);
const input = (term, extra = {}) => ({term, ...extra});
const save = (dictionary, revision, entry) => dictionary.action({action:'save', revision, entry});
const records = reference => JSON.parse(reference.value.slice(reference.value.indexOf('\n') + 1));
const words = reference => records(reference).map(row => row.term);
const filename = (root, version) => path.join(root, `dictionary-${ownerA}-v${version}.json`);
const fixtureId = index => '10000000-0000-4000-8000-' + index.toString(16).padStart(12, '0');

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-dictionary-'));
  t.after(() => fs.rm(root, {recursive:true, force:true,maxRetries:6,retryDelay:150}));
  let context = {owner:ownerA, revision:0, epoch:0};
  const getContext = () => context;
  const dictionary = new Dictionary(root, {context:getContext, ...options});
  return {root, dictionary, getContext, context(value) { context = value; }};
}

test('사전은 변경 세대를 비교해 원자적으로 저장하고 NFC와 대소문자 중복을 막는다', async t => {
  const f = await fixture(t), dictionary = f.dictionary;
  assert.deepEqual(await dictionary.state(), {revision:0,includeInChat:true,categories:[],entries:[],total:0});
  const first = await save(dictionary,0,input('한달 보고'.normalize('NFD')));
  const {id,createdAt} = first.entries[0];
  assert.equal(first.revision,1);
  assert.equal(first.entries[0].term,'한달 보고');
  assert.deepEqual(Object.keys(first.entries[0]).sort(),['createdAt','id','term']);
  assert.match(createdAt,/^\d{4}-\d\d-\d\dT/);
  await assert.rejects(save(dictionary,1,input('한달 보고')),/이미 사전에/);
  await assert.rejects(save(dictionary,1,input('긴'.repeat(limits.term+1))),/입력 길이/);
  await assert.rejects(save(dictionary,1,input('시험',{definition:'큰'.repeat(limits.definition+1)})),/입력 길이/);
  await assert.rejects(save(dictionary,1,input('시험',{definition:'앙\0녕'})),/입력 길이/);
  await delay(10);
  const concurrent = await Promise.allSettled([
    save(dictionary,1,input('Month  Report',{id})),
    save(dictionary,1,input('오래된 개정')),
  ]);
  assert.deepEqual(concurrent.map(result=>result.status),['fulfilled','rejected']);
  assert.match(concurrent[1].reason.message,/최신 목록/);
  await assert.rejects(save(dictionary,2,input('month report')),/이미 사전에/);
  const restarted = new Dictionary(f.root,{context:f.getContext});
  assert.deepEqual((await restarted.state()).entries[0],{id,term:'Month  Report',createdAt});
  const disabled = await restarted.action({action:'settings',revision:2,includeInChat:false});
  assert.equal(disabled.includeInChat,false);
  assert.equal(disabled.revision,3);
  const deleted = await restarted.action({action:'delete',revision:3,id});
  assert.deepEqual(deleted,{revision:4,includeInChat:false,categories:[],entries:[],total:0});
  assert.equal((await fs.readdir(f.root)).length,1);
});

test('기존 사전 원문을 보존하고 분류와 서식 있는 정의를 저장한다', async t => {
  const f = await fixture(t), dictionary = f.dictionary;
  const id = fixtureId(1), createdAt = '2026-11-01T01:00:00.000Z';
  const legacy = JSON.stringify({version:1,revision:7,includeInChat:true,entries:[
    {id,term:'렌더링',createdAt,memo:'기존 메모\n두 번째 줄'},
    {id:fixtureId(2),term:'원래 단어',createdAt},
  ]});
  await fs.writeFile(filename(f.root, 1), legacy);
  const original = await dictionary.state();
  assert.equal(original.revision, 7);
  assert.equal(original.total, 2);
  assert.deepEqual(original.entries.find(row=>row.id===id),{id,term:'렌더링',createdAt,definition:'기존 메모\n두 번째 줄'});
  await assert.rejects(fs.stat(filename(f.root, 2)), {code:'ENOENT'});
  const design = await dictionary.action({action:'category-save', revision:7, category:{name:'디자인'.normalize('NFD')}});
  const [category] = design.categories;
  assert.equal(category.name,'디자인');
  await assert.rejects(dictionary.action({action:'category-save',revision:8,category:{name:'  디자인  '}}),/같은 이름/);
  await assert.rejects(save(dictionary,8,input('렌더링',{id,categoryId:fixtureId(3)})),/입력 길이/);
  const definition = '**화면 구성**과 *표현 방식*\n\n1. 화면 살피기\n2. 흐름 확인\n\n- 접근성';
  const edited = await dictionary.action({action:'save',revision:8,entry:{id,term:'렌더링',categoryId:category.id,definition}},
    {categoryId:category.id,search:'접근성'});
  assert.equal(edited.total,1);
  assert.deepEqual(edited.entries,[{id,term:'렌더링',createdAt,categoryId:category.id,definition}]);
  await save(dictionary,9,input('렌더링 과정',{id}));
  const renamed = await dictionary.action({action:'category-save',revision:10,category:{id:category.id,name:'모델링'}});
  assert.equal(renamed.categories[0].name,'모델링');
  const restarted = new Dictionary(f.root,{context:f.getContext});
  const reference = (await restarted.reference('렌더링 과정으로 설명해줘.'))();
  assert.equal(reference.kind,'untrusted');
  assert.deepEqual(records(reference),[{term:'렌더링 과정',category:'모델링',definition}]);
  assert.deepEqual((await restarted.state({categoryId:null})).entries.map(row=>row.term),['원래 단어']);
  const removed = await restarted.action({action:'category-delete',revision:11,id:category.id},{categoryId:null});
  assert.equal(removed.total,2);
  assert.deepEqual(removed.categories,[]);
  assert.deepEqual(removed.entries.find(row=>row.id===id),{id,term:'렌더링 과정',createdAt,definition});
  await save(restarted,12,input('렌더링 과정',{id,definition:''}));
  assert.equal((await restarted.state({search:'렌더링'})).entries[0].definition,undefined);
  assert.equal(await fs.readFile(filename(f.root, 1),'utf8'),legacy);
  const files = await fs.readdir(f.root);
  assert.equal(files.length,2,'저장 임시 파일은 남지 않는다.');
  await fs.writeFile(filename(f.root, 2),'{손상');
  await assert.rejects(new Dictionary(f.root,{context:f.getContext}).state(),/기존 파일은 그대로 보존/);
  assert.equal(await fs.readFile(filename(f.root, 1),'utf8'),legacy);
});

test('12,500개 정의를 재실행에서 조회하고 끝의 기록도 검색·수정·채팅에 사용할 수 있다', async t => {
  const f = await fixture(t), count = 12_500;
  const categoryId = fixtureId(0);
  const note = '**보존 정의**와 *편집 서식*\n\n'.repeat(10).trimEnd();
  const entries = Array.from({length:count}, (_, index)=>({
    id:fixtureId(index+1),
    term:index===count-1 ? '자료 마지막 기준점' : '시험 용어 '+String(index+1).padStart(5,'0'),
    createdAt:new Date(Date.UTC(2026,10,1,0,0,count-index)).toISOString(),
    definition:note+(index===count-1?'\n\n고유 본문 표시':''),
    ...(index % 2 && {categoryId}),
  }));
  const bytes = Buffer.byteLength(JSON.stringify(entries));
  await fs.writeFile(filename(f.root, 2), JSON.stringify({
    version:2, revision:31, includeInChat:true, categories:[{id:categoryId,name:'분석'}], entries,
  }));
  const start = performance.now();
  const cold = await f.dictionary.reference('대조 설명 '.repeat(400)+'자료 마지막 기준점을 확인해줘.');
  const lookupMs = performance.now() - start;
  assert.deepEqual(records(cold()),[{term:entries.at(-1).term,definition:entries.at(-1).definition,category:'분석'}]);
  const first = await f.dictionary.state(), tail = await f.dictionary.state({offset:12_480});
  assert.equal(first.total,count);
  assert.equal(first.entries.length,limits.pageSize);
  assert.equal(first.nextOffset,limits.pageSize);
  assert.equal(tail.entries.length,20);
  assert.equal(tail.entries.at(-1).id,entries.at(-1).id);
  assert.equal(tail.nextOffset,undefined);
  assert.equal((await f.dictionary.state({categoryId})).total,count/2);
  assert.equal((await f.dictionary.state({categoryId:null})).total,count/2);
  const searchStart = performance.now();
  assert.deepEqual((await f.dictionary.state({search:'고유 본문 표시'})).entries,[entries.at(-1)]);
  const firstSearchMs = performance.now() - searchStart;
  const warmStart = performance.now();
  assert.deepEqual((await f.dictionary.state({search:'고유 본문'})).entries,[entries.at(-1)]);
  const warmSearchMs = performance.now() - warmStart;
  const saved = await f.dictionary.action({action:'save',revision:31,entry:{
    id:entries.at(-1).id,term:entries.at(-1).term,definition:'*변경된 정의*',
  }},{offset:12_480});
  assert.equal(saved.total,count);
  assert.equal(saved.entries.at(-1).definition,'*변경된 정의*');
  assert.equal(cold(),undefined,'편집 후에는 준비했던 옛 정의를 전달하지 않는다.');
  const reopened = new Dictionary(f.root,{context:f.getContext});
  assert.equal((await reopened.state({search:'변경된 정의'})).total,1);
  assert.deepEqual(records((await reopened.reference('자료 마지막 기준점을 확인해줘.'))()),
    [{term:entries.at(-1).term,definition:'*변경된 정의*',category:'분석'}]);
  t.diagnostic(`${count.toLocaleString('ko-KR')}개 / ${Math.round(bytes/1024/1024*10)/10}MiB / 첫 채팅 조회 ${Math.round(lookupMs)}ms / 정의 검색 ${Math.round(firstSearchMs)}ms, 다음 검색 ${Math.round(warmSearchMs)}ms / 한 화면 응답 최대 ${limits.pageSize}개`);
});

test('관련 정의를 네 개보다 많이 제공하고 UTF-8 참고 자료 크기를 제한한다', async t => {
  const {dictionary,root} = await fixture(t);
  const entries = Array.from({length:120}, (_,index)=>({
    id:fixtureId(index+1),term:`참고 용어 ${index+1}`,createdAt:'2026-11-01T01:00:00.000Z',
    definition:'*고유 정의*와 \"인용\"의 여러 줄 🛰️\n'.repeat(300),
  }));
  await fs.writeFile(filename(root, 2),JSON.stringify({
    version:2,revision:0,includeInChat:true,categories:[],entries,
  }));
  const reference = (await dictionary.reference(entries.map(row=>row.term).join(', ')))();
  assert.equal(reference.kind,'untrusted');
  assert.equal(records(reference).length,entries.length);
  assert.equal(records(reference).filter(row=>row.definition).length,entries.length);
  assert(Buffer.byteLength(reference.value.split('\n')[1]) <= 12_000);
  assert.doesNotMatch(reference.value,/createdAt|revision|categoryId|\\ud[89ab][0-9a-f]{2}/i);
});

test('현재 계정만 보고 잠금과 계정 변경 사이에 얻었던 사전 결과를 재사용하지 않는다', async t => {
  const f = await fixture(t), dictionary = f.dictionary;
  await save(dictionary,0,input('정산 기준'));
  const pending = await dictionary.reference('정산 기준으로 알려줘');
  assert.deepEqual(words(pending()),['정산 기준']);
  f.context(null);
  await assert.rejects(dictionary.state(),/잠금을 해제/);
  assert.equal(pending(),undefined);
  assert.equal(await dictionary.reference('정산 기준'),undefined);
  f.context({owner:ownerB,revision:1,epoch:2});
  assert.equal((await dictionary.state()).entries.length,0);
  await save(dictionary,0,input('다른 계정 용어'));
  const other = await dictionary.reference('정산 기준과 다른 계정 용어');
  assert.deepEqual(words(other()),['다른 계정 용어']);
  f.context({owner:ownerA,revision:2,epoch:3});
  assert.equal((await dictionary.state()).entries[0].term,'정산 기준');
  assert.equal(other(),undefined);
  assert.equal(pending(),undefined);
  const match = await dictionary.reference('정산 기준');
  await dictionary.action({action:'settings',revision:1,includeInChat:false});
  assert.equal(match(),undefined,'조회 직후 참조 설정이 바뀌어도 예전 정의를 보내지 않는다.');
});

test('저장소 손상과 느린 선택 조회는 채팅에 데이터를 넣지 않고 원본을 보존한다', async t => {
  const f = await fixture(t,{lookupTimeout:25}), dictionary = f.dictionary;
  await save(dictionary,0,input('사전 검사'));
  assert.equal(await dictionary.reference(()=>new Promise(()=>{})),undefined);
  const [filename] = await fs.readdir(f.root);
  await fs.writeFile(path.join(f.root,filename),'{기존 기록이 손상된 상태');
  const broken = new Dictionary(f.root,{context:f.getContext});
  await assert.rejects(broken.state(),/기존 파일은 그대로 보존/);
  await assert.rejects(save(broken,0,input('새 항목')),/기존 파일은 그대로 보존/);
  assert.equal(await broken.reference('사전 검사'),undefined);
  assert.equal(await fs.readFile(path.join(f.root,filename),'utf8'),'{기존 기록이 손상된 상태');
});

test('긴 요청의 앞뒤에서 빠진 본문을 건너뛰어 서로 다른 두 단어를 하나로 매칭하지 않는다', async t => {
  const {dictionary} = await fixture(t);
  await save(dictionary,0,input('첫째 마지막'));
  const first = ' '.repeat(19_998) + '첫째';
  const last = '마지막' + ' '.repeat(19_997);
  assert.equal(await dictionary.reference(first + '생략된 본문' + last),undefined);
  assert.deepEqual(words((await dictionary.reference('첫째 마지막을 확인해줘.'))()),['첫째 마지막']);
});

function done(controller, id) {
  const completed = new Promise((resolve,reject)=>{
    const timer = setTimeout(() => { controller.off('event',listener); reject(Error('시험 대화 완료를 확인하지 못했습니다.')); },5000);
    function listener(event) {
      if (event.type !== 'done' || event.sessionId !== id) return;
      clearTimeout(timer); controller.off('event',listener);
      if (event.status === 'completed') resolve(event);
      else reject(Error(event.text));
    }
    controller.on('event',listener);
  });
  completed.catch(()=>{});
  return completed;
}

test('실제 Controller RPC에서 프로젝트·일반·통합·추가 지시에 관련 사전만 참고로 전달한다', async t => {
  const f = await fixture(t), dictionary = f.dictionary, observed = [];
  const store = new Store(path.join(f.root,'앱 설정'));
  await store.load();
  const folder = path.join(f.root,'시험 프로젝트');
  await fs.mkdir(folder);
  const project = await addTrustedFixtureProject(store,folder);
  await store.saveSettings({codexPath:path.join(__dirname,'backend-fake-codex.cjs')});
  const createClient = options => {
    const client = new CodexClient(options), request = client.request.bind(client);
    client.request = (method, params, ...rest) => {
      if (method === 'turn/start' || method === 'turn/steer') observed.push({method,params});
      return request(method, params, ...rest);
    };
    return client;
  };
  const client = createClient({});
  let dictionarySource = dictionary;
  const controller = new Controller(store,{client, scopeClientFactory:configOverrides=>createClient({configOverrides}),
    queueOwner:()=>f.getContext().revision, dictionaryReference:value=>dictionarySource.reference(value)});
  try {
    const handlers = new Map();
    registerConversationScopes((name, handler)=>handlers.set(name,handler),store,controller,{accountOwner:()=>f.getContext().owner});
    await controller.connect();
    const projectChat = await store.createSession(project.id);
    const createScope = scope => handlers.get('createHubConversation')({scope});
    const general = await createScope('general'), integrated = await createScope('integrated');
    await save(dictionary,0,input('정산 기준',{definition:'정산표의 **기준 값**을 뜻합니다.'}));
    await save(dictionary,1,input('SLA'));
    await save(dictionary,2,input('업무 용량'));
    await save(dictionary,3,input('무관 단어'));
    await save(dictionary,4,input('service-level'));
    await save(dictionary,5,input('시범'));
    async function send(session, text) {
      const completed = done(controller,session.id);
      await controller.send({sessionId:session.id,text,mode:'plan'});
      await completed;
      const params = observed.at(-1).params;
      assert.equal(params.input[0].text,text);
      return params.additionalContext?.flowrium_dictionary;
    }
    const matched = await send(projectChat,'정산 기준을 적용하고 sla를 확인하자. service-level과 업무 용량, 시범을 검토해줘.');
    assert.equal(matched.kind,'untrusted');
    assert.deepEqual(words(matched),['service-level','정산 기준','업무 용량','SLA','시범']);
    assert.deepEqual(records(matched)[1],{term:'정산 기준',definition:'정산표의 **기준 값**을 뜻합니다.'});
    assert.doesNotMatch(matched.value,/무관 단어|createdAt|revision|includeInChat/);
    assert.equal(await send(projectChat,'SLACK의 설정을 확인해줘.'),undefined);
    assert.deepEqual(words(await send(general,'정산 기준은 어떤 의미야?')),['정산 기준']);
    assert.deepEqual(words(await send(integrated,'SERVICE-LEVEL을 확인해줘.')),['service-level']);
    const steerDone = done(controller,projectChat.id);
    await controller.send({sessionId:projectChat.id,text:'대기검증',mode:'plan'});
    for(let retry=0;retry<100&&!controller.runs.get(projectChat.id)?.turnId;retry++)await delay(10);
    assert(controller.runs.get(projectChat.id)?.turnId);
    const steered=await controller.send({sessionId:projectChat.id,text:'정산 기준으로 추가 확인해줘.',mode:'plan',delivery:'steer'});
    assert.equal(steered.steered,true);
    await steerDone;
    assert.equal(observed.at(-1).method,'turn/steer');
    assert.deepEqual(words(observed.at(-1).params.additionalContext.flowrium_dictionary),['정산 기준']);
    const disabled=await dictionary.action({action:'settings',revision:6,includeInChat:false});
    assert.equal(await send(projectChat,'정산 기준을 확인해줘.'),undefined);
    await dictionary.action({action:'settings',revision:disabled.revision,includeInChat:true});
    f.context({owner:ownerB,revision:1,epoch:1});
    assert.equal(await send(projectChat,'정산 기준과 SLA를 확인해줘.'),undefined);
    await save(dictionary,0,input('다른 계정 단어'));
    assert.deepEqual(words(await send(projectChat,'정산 기준과 다른 계정 단어를 확인해줘.')),['다른 계정 단어']);
    dictionarySource = { reference:async () => { throw Error('사전 시험 오류'); } };
    assert.equal(await send(projectChat,'정산 기준을 다시 확인해줘.'),undefined);
  } finally {
    await controller.shutdown();
  }
});
