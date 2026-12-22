const {addTrustedFixtureProject, backendFixtureAccount, setFixtureAccountLinked} = require('./project-trust-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {_electron} = require('playwright');
const {Store} = require('../electron/store.cjs');
const {editorValue,openConversation, composer, settledLayout,waitForCodexConnection} = require('./shell-test-helpers.cjs');
const {closeInstalledApp} = require('./update-installed-ui.cjs');

async function verifyContinuationRows(page) {
  const section = page.locator('.composer .chat-continuation');
  for (const width of [320, 390, 960, 1440]) {
    await page.setViewportSize({width, height:900});
    await settledLayout(section);
    const rows = await section.evaluate(node => {
      const rect = element => {
        const {left,right,top,bottom} = element.getBoundingClientRect();
        return {left,right,top,bottom,center:(top+bottom)/2};
      };
      return {
        recommendation:rect(node.querySelector('.followup-accept')),
        proceed:rect(node.querySelector('.followup-proceed')),
        complete:rect(node.querySelector('.followup-complete')),
        section:rect(node),
      };
    });
    const {recommendation, proceed, complete} = rows;
    assert(Math.abs(proceed.center-complete.center)<1 && proceed.right<=complete.left && complete.right<=rows.section.right,
      JSON.stringify({width,rows}));
    assert(recommendation.bottom<=proceed.top+.5 && Math.abs(recommendation.right-complete.right)<1,
      JSON.stringify({width,rows}));
  }
}

async function verifyFollowupTiming() {
  const root = path.resolve(__dirname, '..');
  const dir = await fs.mkdtemp(path.join(root,'.flowrium-tmp','followup-timing-'));
  const trace = path.join(dir,'합성 전송 기록');
  const expected = '분류표의 누락 기기를 원본 목록과 대조해줘';
  const answer = '기기별 분류를 끝냈습니다.\n다음 단계: 분류표의 누락 기기를 원본 목록과 대조해 주세요.';
  const fixedCommand='작업 내역 위쪽을 읽는 중에 테스트용 작업 이벤트를 연속으로 넣고, 현재 작업 줄과 읽던 위치가 밀리지 않는지 확인하는 회귀 테스트를 추가해줘';
  const modelCommand={prompt:'반품과 쿠폰을 주문 단위로 다시 묶고, 결제 수수료가 비어 있는 주문 번호만 새 표로 저장해줘',evidence:'결제 수수료가 빠진 주문'};
  let app;
  try {
    const projectDir = path.join(dir,'합성 프로젝트');
    await fs.mkdir(projectDir);
    const store = new Store(path.join(dir,'profile'));
    await store.load();
    const project = await addTrustedFixtureProject(store, projectDir, {account: backendFixtureAccount});
    const add = (title, user, text, projectId=project.id) => store.createSession(projectId, {title, messages:[
      {id:randomUUID(),role:'user',text:user,createdAt:new Date().toISOString()},
      {id:randomUUID(),role:'assistant',text,createdAt:new Date().toISOString()},
    ]});
    const long = await add('길게 받은 답변','분류를 살펴봐줘','자료의 값입니다. '.repeat(2000)+'\n'+answer);
    const declined = await add('추천 거부','다음 단계는 제안하지 마세요.',answer);
    const finished = await add('고정 작업 줄의 배포 결과','작업 과정은 같은 한 줄에서 계속 수정해서 보여줘.',
      '입력창 위의 현재 작업은 같은 자리에서 갱신됩니다. 이전 과정은 작업 내역에서 펼쳐 볼 수 있고, 위쪽 기록을 읽는 중에 새 작업이 들어와도 스크롤 위치가 유지됩니다.\n맥 설치 파일을 새 버전으로 배포했습니다.');
    const lowSignal = await add('완료 사실만 있는 답변','표를 확인해줘','판매표를 확인했습니다.');
    const proposal = await add('작성하던 제안서 이어쓰기',
      '개발·납품 자료를 바탕으로 제안서의 PART2 V0.2 1장과 2장을 다듬고, 기존 형식은 유지해줘.',
      '제안서 초안을 검토했습니다. 개발·납품 자료에서 확인한 실적이 이번 개발 및 실증 계획으로 이어지도록 문단 보완이 필요합니다.');
    const earlierDraft = await store.createSession(project.id,{title:'처음에 지정한 연구 계획서 이어쓰기',messages:[
      ['user','제안서 PART2 V0.2 1장과 2장에서 펌프 교체 시험과 현장 실증을 연결해줘.'],
      ['assistant','펌프 교체와 현장 실증을 PART2 V0.2에 작성했습니다.'],
      ['user','그러면 지금 잡은 방향을 설명해줘.'],
      ['assistant','지금 초안의 방향은 펌프 교체 시험을 개발과 현장 실증에 연결하는 것입니다. 제출본에서 보강할 근거는 펌프 교체 측정 기록입니다.'],
    ].map(([role,text])=>({id:randomUUID(),role,text,createdAt:new Date().toISOString()}))});
    const lineBreaks = await add('여러 줄 메시지 수신 시험','채팅의 여러 줄 전송을 확인해 주세요.',
      '이어서 여러 줄로 작성한 메시지를 보내 주시면, 제가 받았을 때도 줄바꿈이 유지되는지 확인해 볼까요?');
    const model = await add('주문 정산에서 찾은 다음 작업','정산표 항목에 맞게 검토해줘',
      '반품과 쿠폰은 서로 다른 열로 들어 있습니다. 결제 수수료가 빠진 주문도 있었습니다.');
    store.conversations.getOwner=()=>createHash('sha256').update('flowrium-account:'+backendFixtureAccount.toLowerCase()).digest('hex');
    const scoped=[];
    for(const [scope,title] of [['general','일반 대화의 정산 추천'],['integrated','통합 채팅의 정산 추천']]){
      const scopeProject=await store.conversations.ensure(scope);
      scoped.push(await add(title,model.messages[0].text,model.messages[1].text,scopeProject.id));
    }
    const retained = await add('이전 중계가 남은 설치','기존 QR을 다시 안 찍어도 되도록 유지하고 이전 빌드 파일을 지워줘.',
      '새 설치 파일은 공개했습니다. 직전 버전 복구본과 현재 아이폰 중계가 사용 중인 이전 빌드의 실행 파일은 유지했습니다. 추가 조치가 필요한 사항은 없습니다.');
    const waiting = await add('후속 작업 대기','기기 분류표의 누락을 살펴봐 주세요.',
      '기기 분류표를 확인했습니다. 시험 기기 번호를 원본 목록과 대조할까요? 계속 진행할까요?');
    const contextual=await store.createSession(project.id,{title:'추천의 전체 맥락 갱신',messages:[
      {id:randomUUID(),role:'user',text:'아이폰 연결 유지를 먼저 확인해 주세요.',createdAt:new Date().toISOString()},
      {id:randomUUID(),role:'user',text:'같은 조건으로 계속',createdAt:new Date().toISOString()},
      {id:randomUUID(),role:'assistant',text:'다음 단계\n- 윈도우 설치 복원을 검증해 주세요.\n- 아이폰 연결 유지를 확인해 주세요.',createdAt:new Date().toISOString()},
    ]});
    const fresh = await store.createSession(project.id,{title:'새 작업'});
    await store.saveSettings({codexPath:path.join(__dirname,'continuation-fake-codex.cjs'),model:'test-model'});
    await setFixtureAccountLinked(path.join(dir,'profile'));
    await fs.writeFile(trace,'');
    const env = {...process.env, FLOWRIUM_TEST_CHAT_MODELS:'1', FLOWRIUM_TEST_FOLLOWUP_TRACE:trace, FLOWRIUM_TEST_FOLLOWUP_ANSWER:answer,
      FLOWRIUM_TEST_FOLLOWUP_MODEL:JSON.stringify(modelCommand),
      FLOWRIUM_USER_DATA:path.join(dir,'profile'), CODEX_HOME:path.join(dir,'codex')};
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    app = await _electron.launch({args:[root],env,timeout:45000});
    const page = await app.firstWindow();
    page.setDefaultTimeout(16000);
    await page.setViewportSize({width:1440,height:900});
    await waitForCodexConnection(page);
    const accept = page.locator('.followup-accept[data-source="conversation"]');
    const input = composer(page);
    await page.evaluate(()=>{
      window.recommendationProgress = [];
      const observer = new MutationObserver(()=>{
        const progress=document.querySelector('.followup-progress');
        const button=document.querySelector('.followup-proceed');
        if(!progress||!button)return;
        const a=progress.getBoundingClientRect(), b=button.getBoundingClientRect();
        const row={width:innerWidth,value:Number(progress.getAttribute('aria-valuenow')),text:progress.textContent,
          sameRow:Math.abs(a.top+a.height/2-b.top-b.height/2)<1 && a.right<b.left};
        const previous=window.recommendationProgress.at(-1);
        if(previous?.value!==row.value||previous?.width!==row.width)window.recommendationProgress.push(row);
      });
      observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['aria-valuenow']});
    });
    for(const width of [320,390,960,1440]){
      await page.setViewportSize({width,height:900});
      await openConversation(page,waiting.title);
      await accept.waitFor({timeout:10000});
      const rows=await page.evaluate(()=>window.recommendationProgress.filter(row=>row.width===innerWidth));
      assert.deepEqual(rows.map(row=>row.value),[0,25,50,75,100],JSON.stringify(rows));
      assert(rows.every(row=>row.sameRow&&row.text===`작업 추천 중 (${row.value.toFixed(1)}%)`),JSON.stringify(rows));
    }
    await openConversation(page,long.title);
    await accept.waitFor({timeout:10000});
    assert.equal(await accept.locator('small').innerText(),'다음 작업 추천');
    await verifyContinuationRows(page);
    await input.fill('직접 작성한 초안');
    await accept.click();
    assert.equal(await editorValue(input),'직접 작성한 초안\n\n'+expected);
    await openConversation(page,finished.title);
    await accept.filter({hasText:fixedCommand}).waitFor({timeout:10000});
    assert.doesNotMatch(await accept.innerText(),/필요한 순서|확인 방법/);
    assert.equal(await editorValue(input),'');
    await input.press('Tab');
    assert.equal(await editorValue(input),fixedCommand);
    await input.fill('읽던 기록을 유지하는지 확인하는 테스트를 추가해줘');
    const finishedState=await page.evaluate(sessionId=>window.flowrium.bootstrap().then(s=>s.sessions.find(v=>v.id===sessionId)),finished.id);
    assert.equal(finishedState.messages.length,2,'추천을 골라 편집해도 대화에 전송하지 않는다');
    await openConversation(page,proposal.title);
    const proposalDraft=accept.filter({hasText:/개발·납품 자료.*PART2 V0\.2 1장과 2장/});
    await proposalDraft.waitFor({timeout:10000});
    assert.equal(await editorValue(input),'');
    await input.press('Tab');
    assert.match(await editorValue(input),/개발·실증 계획으로 자연스럽게 이어지도록 문단을 다듬어줘/);
    assert.match(await editorValue(input),/형식은 그대로 유지해줘/);
    await openConversation(page,lowSignal.title);
    await page.locator('.messages').getByText('판매표를 확인했습니다.',{exact:true}).waitFor();
    await page.getByRole('progressbar',{name:'작업 추천 중'}).waitFor({state:'hidden'});
    assert.equal(await accept.count(),0,'구체적 근거가 없는 완료 문구로 순서 안내를 만들지 않는다');
    await openConversation(page,lineBreaks.title);
    const lineBreakCommand='여러 줄로 작성한 메시지를 보내서 수신 후에도 줄바꿈이 유지되는지 확인해줘';
    await accept.filter({hasText:lineBreakCommand}).waitFor({timeout:10000});
    await input.press('Tab');
    assert.equal(await editorValue(input),lineBreakCommand);
    await openConversation(page,contextual.title);
    await accept.filter({hasText:'아이폰 연결 유지를 확인해줘'}).waitFor({timeout:10000});
    const contextChangedAt=Date.now();
    await app.evaluate(({BrowserWindow},session)=>BrowserWindow.getAllWindows()[0].webContents.send(
      'flowrium:event',{type:'session',sessionId:session.id,session}
    ),{...contextual,messages:contextual.messages.map((row,index)=>index===0?{...row,text:'윈도우 설치 복원을 먼저 확인해줘.'}:row)});
    await accept.filter({hasText:'윈도우 설치 복원을 검증해줘'}).waitFor({timeout:10000});
    assert.equal(await accept.filter({hasText:'아이폰 연결 유지'}).count(),0);
    const contextMs=Date.now()-contextChangedAt;
    assert(contextMs<10000);
    const retainedPrompt='QR을 다시 찍지 않도록 기존 연결을 유지하면서 아이폰 중계를 최신 버전으로 옮기고, 교체가 확인되면 직전 복구본만 남기고 나머지 이전 빌드를 정리해줘';
    const retainedStarted=Date.now();
    await openConversation(page,retained.title);
    await accept.filter({hasText:retainedPrompt}).waitFor({timeout:10000});
    const retainedMs=Date.now()-retainedStarted;
    assert(retainedMs<10000);
    await accept.click();
    assert.equal(await editorValue(input),retainedPrompt);
    console.log('이전 중계가 남은 실제 대화 추천 '+retainedMs+'ms / QR 보존과 교체 후 정리가 편집 가능한 초안에 반영');
    for(const session of [declined,fresh]){
      await openConversation(page,session.title);
      assert.equal(await accept.count(),0);
      assert.equal(await editorValue(input),'');
      assert.equal(await page.getByRole('progressbar',{name:'작업 추천 중'}).count(),0);
    }
    assert.equal(await fs.readFile(trace,'utf8'),'','대화를 열고 초안을 선택해도 모델 호출 없음');
    await page.evaluate(() => {
      const watch = new MutationObserver(() => {
        if (window.followupArrival == null && document.querySelector('.message.assistant')?.textContent.includes('기기별 분류'))
          window.followupArrival = performance.now();
      });
      watch.observe(document.querySelector('.messages'),{characterData:true,subtree:true,childList:true});
    });
    // 입력칸을 한 번도 활성화하지 않고 공식 전송 경로로 새 답변을 받는다.
    await page.evaluate(sessionId=>window.flowrium.send({sessionId,text:'분류표를 확인해줘',mode:'plan'}),fresh.id);
    await accept.waitFor({timeout:10000});
    const metrics = await page.evaluate(()=>({
      delay:performance.now()-window.followupArrival, focused:document.activeElement===document.querySelector('.composer .markdown-editor'),
    }));
    assert(Number.isFinite(metrics.delay) && metrics.delay>=0 && metrics.delay<10000,JSON.stringify(metrics));
    assert.equal(metrics.focused,false);
    assert.equal(await editorValue(input),'');
    assert.equal(await input.getAttribute('data-placeholder'),expected);
    await input.press('Tab');
    assert.equal(await editorValue(input),expected);
    const state = await page.evaluate(sessionId=>window.flowrium.bootstrap().then(s=>s.sessions.find(v=>v.id===sessionId)),fresh.id);
    assert.deepEqual(state.messages.filter(m=>m.role==='user').map(m=>m.text),['분류표를 확인해줘']);
    assert.equal(await fs.readFile(trace,'utf8'),'전송\n','실제 사용자 턴 이외의 요청이 없어 추가 토큰을 사용하지 않음');
    await openConversation(page,model.title);
    await page.locator('.messages').getByText('반품과 쿠폰은 서로 다른 열로 들어 있습니다. 결제 수수료가 빠진 주문도 있었습니다.',{exact:true}).waitFor();
    await page.getByRole('progressbar',{name:'작업 추천 중'}).waitFor({state:'hidden'});
    assert.equal(await accept.count(),0);
    await page.locator('.workspace-side').hover();
    await page.waitForFunction(()=>document.querySelector('.workspace-side')?.dataset.expanded==='true');
    await page.getByRole('button',{name:'설정',exact:true}).click();
    const settings=page.getByRole('dialog',{name:'설정',exact:true});
    await settings.getByRole('tab',{name:'계정과 모델',exact:true}).click();
    await settings.getByRole('switch',{name:'모델로 다음 작업 추천',exact:true}).click();
    await settings.getByRole('button',{name:'설정 닫기',exact:true}).click();
    const modelStarted=Date.now();
    await accept.filter({hasText:modelCommand.prompt}).waitFor({timeout:10000});
    assert(Date.now()-modelStarted<10000);
    await app.evaluate(({BrowserWindow,ipcMain})=>{
      const channel='flowrium:editConversation';
      const original=ipcMain._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel,async(event,session,input)=>{
        const saved=await original(event,session,input);
        if(input.action==='model') {
          const paused=new Promise(resolve=>{globalThis.releaseFollowupModelSave=resolve;});
          // 모델 변경을 다른 화면에서도 받으면 같은 메시지가 새 객체로 전달된다.
          BrowserWindow.getAllWindows()[0].webContents.send('flowrium:event',{type:'session',sessionId:session,session:saved});
          await paused;
        }
        return saved;
      });
    });
    async function checkPreferenceUpdate(saves) {
      try {
        await page.waitForFunction(expected=>window.followupSaves===expected,saves);
        await page.waitForFunction(()=>document.querySelector('.followup-accept')?.disabled===true);
        assert.equal(await input.getAttribute('data-placeholder'),modelCommand.prompt);
        assert.equal(await accept.locator('span').textContent(),modelCommand.prompt);
      } finally {
        await app.evaluate(()=>globalThis.releaseFollowupModelSave?.());
      }
      await page.waitForFunction(()=>document.querySelector('.followup-accept')?.disabled===false);
      assert.equal(await page.evaluate(()=>window.followupReloaded),false,'모델과 수준을 저장할 때 추천 진행률을 다시 표시하지 않는다');
    }
    async function verifyPreferenceChanges() {
      await page.evaluate(()=>{
        window.followupReloaded=false;
        window.followupSaves=0;
        const stopEvents=window.flowrium.onEvent(event=>{
          if(event.type==='session'&&event.session?.preferences?.model==='gpt-6.1-sol')window.followupSaves++;
        });
        const monitor=new MutationObserver(()=>{
          if(document.querySelector('.followup-progress'))window.followupReloaded=true;
        });
        monitor.observe(document.querySelector('.composer'),{subtree:true,childList:true,attributes:true});
        window.stopFollowupMonitor=()=>{monitor.disconnect();stopEvents();};
      });
      try {
        await page.getByRole('combobox',{name:'이 채팅의 모델',exact:true}).click();
        await page.getByRole('listbox',{name:'이 채팅의 모델',exact:true}).getByRole('option',{name:'GPT-6.1 Sol',exact:true}).click();
        await checkPreferenceUpdate(1);
        await page.getByRole('button',{name:'Reasoning and speed',exact:true}).click();
        const effort=page.getByRole('slider',{name:'Reasoning effort',exact:true});
        await effort.press('End');
        await checkPreferenceUpdate(2);
        await effort.press('Escape');
      } finally {
        await page.evaluate(()=>window.stopFollowupMonitor());
      }
    }
    await verifyPreferenceChanges();
    await accept.click();
    assert.equal(await editorValue(input),modelCommand.prompt);
    await input.fill('정산표에서 결제 수수료 누락분만 별도 표로 저장해줘');
    const modelState=await page.evaluate(sessionId=>window.flowrium.bootstrap().then(s=>s.sessions.find(v=>v.id===sessionId)),model.id);
    assert.equal(modelState.messages.length,2);
    assert.equal(await fs.readFile(trace,'utf8'),'전송\n분석\n','활성화한 뒤 격리된 추천 요청 한 건만 실행하고 초안은 전송하지 않는다');
    for(const conversation of scoped){
      await openConversation(page,conversation.title);
      await accept.filter({hasText:modelCommand.prompt}).waitFor({timeout:10000});
      await verifyPreferenceChanges();
    }
    assert.equal(await fs.readFile(trace,'utf8'),'전송\n분석\n분석\n분석\n');
    await openConversation(page,earlierDraft.title);
    const recovered=accept.filter({hasText:'펌프 교체 측정 기록을 확인해서 PART2 V0.2 1장과 2장을 보완해줘'});
    await recovered.waitFor({timeout:10000});
    const preview=await input.getAttribute('data-placeholder');
    await input.click({position:{x:12,y:32}});
    await page.waitForFunction(()=>{
      const first=document.querySelector('.composer .markdown-editor')?.firstElementChild;
      const caret=getSelection();
      return first&&caret.anchorNode===first&&caret.anchorOffset===0;
    });
    assert.equal(await editorValue(input),'');
    await input.press('Tab');
    assert.equal(await editorValue(input),preview);
    assert.equal(await fs.readFile(trace,'utf8'),'전송\n분석\n분석\n분석\n분석\n');
    console.log('모델 근거 불일치 시 이전 턴의 제안서 추천 표시 / Tab 전 첫 줄에 빈 초안 / Tab 뒤 편집 문구 삽입');
    console.log('프로젝트 / 일반 / 통합 대화에서 모델과 추론 수준 저장 중 기존 추천 유지 / 대화별 모델 호출 각 1건');
    console.log('데스크톱 화면 / 안내 문구 대신 작업 줄의 회귀 검사 초안 / 근거 없는 완료 보고는 숨김 / 모델 추천 활성화 뒤 실제 로컬 IPC와 격리 분석 RPC를 경유해 편집 가능한 초안 생성');
    console.log('무초점 답변 후 추천 '+Math.round(metrics.delay)+'ms / 추가 모델 호출 0 / 클릭과 Tab은 편집 가능한 초안만 생성 / 명시 후속 없는 답변·거부·빈 대화·긴 답변 통과');
    console.log('데스크톱: 같은 답변의 앞선 대화 수정 뒤 추천 갱신 '+contextMs+'ms');
    console.log('320·390·960·1440px / 소수 첫째 자리 진행률과 진행·완료가 같은 줄 / 결과 뒤에는 전체 너비 추천과 아래 줄의 진행·완료');
  } finally {
    try { if(app) await closeInstalledApp(app,'로컬 추천 화면 종료'); }
    finally { await fs.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:150}); }
  }
}
module.exports={verifyFollowupTiming};
if(require.main===module) verifyFollowupTiming().catch(error=>{console.error(error);process.exitCode=1;});
