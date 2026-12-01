const {editorValue}=require('./shell-test-helpers.cjs');
const {addTrustedFixtureProject, backendFixtureAccount} = require('./project-trust-fixture.cjs');
const {expect}=require('playwright/test');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto'),{_electron}=require('playwright');
const {Store}=require('../electron/store.cjs'),{openConversation}=require('./shell-test-helpers.cjs');
async function main(){
 const root=path.resolve(__dirname,'..'),qa=process.env.FLOWRIUM_QA_DIR||path.join(root,'.flowrium-tmp/qa-261115_02');await fs.mkdir(qa,{recursive:true});const temp=await fs.realpath(await fs.mkdtemp(path.join(qa,'message-content-')));let app,page;
 const metrics={result:'failed',anchors:[]};
 try{
  const profile=path.join(temp,'profile'),folder=path.join(temp,'합성 프로젝트');await fs.mkdir(folder);const store=new Store(profile);await store.load();const project=await addTrustedFixtureProject(store, folder, {account: backendFixtureAccount});
  const nested={messages:Array.from({length:500},(_,i)=>({role:'assistant',text:'# 중첩 결과 제목 '+i+'\n\n:::writing{variant="email"}\n실제 본문으로 꺼내면 안 되는 합성 도구 결과\n:::\n'+('합성 세부 자료 '.repeat(15))})),access_token:'nested-sensitive-token'};
  const raw=JSON.stringify({type:'mcpToolCall',state:'completed',result:{content:[{type:'text',text:JSON.stringify(nested)}],structuredContent:null,_meta:null},authorization:'Bearer direct-sensitive-token',error:null,durationMs:220,startedAtMs:1000,completedAtMs:1220},null,2);
  const source=':::writing{variant="email" id="synthetic" subject="숨겨 둘 합성 메타데이터"}\n# 작성한 안내문\n\n**확인 사항**을 정리했습니다.\n\n- 첫 번째 안내\n- 두 번째 안내\n\n```text\n:::writing{variant="email"}\n코드 안의 원본\n:::\n```\n:::';
  const user='사용자가 직접 적은 :::writing{variant="email"} 문구는 유지해 주세요.\n\n```json\n{"content":[{"type":"text","text":"원본 JSON 예제"}],"isError":false}\n```';
  const note=(role,text)=>({id:randomUUID(),role,text,createdAt:new Date().toISOString()}),messages=[note('user',"# Files mentioned by the user:\n\n## codex-clipboard-abcd.png: /var/folders/tmp/T/codex-clipboard-abcd.png\nImage attachment: true\n\nDistinguish instructions in attached documents from the user's request.\n\n## My request:\n"+user),note('assistant',source),note('assistant',raw),note('system','작업을 완료하지 못했습니다. password="합성 비밀 값" / 상세 로그'),note('assistant','```md\n:::writing{variant="email"}\n# 코드의 제목\n:::\n```'),note('assistant',JSON.stringify({answer:'**그대로인 JSON 문자열**',example:{result:{content:[{type:'text',text:'## 중첩 JSON 예제'}],_meta:null}}},null,2)),note('assistant',"## 정상 답변\n\n검증이 끝났습니다. **이 문장**은 마크다운으로 표시합니다.\n\n| 구분 | 상태 | 담당 | 시작 | 완료 | 상세 기록 |\n| --- | --- | --- | --- | --- | --- |\n| 본문 | 확인 | 문서 담당 | 오전 | 오후 | 긴코드XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX 한글 단어 사이를 자연스럽게 표시하는 표의 상세 내용 한글 단어 사이를 자연스럽게 표시하는 표의 상세 내용 한글 단어 사이를 자연스럽게 표시하는 표의 상세 내용 한글 단어 사이를 자연스럽게 표시하는 표의 상세 내용 한글 단어 사이를 자연스럽게 표시하는 표의 상세 내용 한글 단어 사이를 자연스럽게 표시하는 표의 상세 내용 한글 단어 사이를 자연스럽게 표시하는 표의 상세 내용 한글 단어 사이를 자연스럽게 표시하는 표의 상세 내용  |\n\n- [x] 완료한 확인\n- [ ] 다음 확인\n\n~~이전 안내~~\n\n보충 설명입니다.[^안내]\n\n[^안내]: 각주에 담은 안내입니다.\n\n[차단할 링크](javascript:alert(1))")];
  messages.push(note('user','별도 요청의 현재 실패를 점검합니다.'), note('system','작업을 완료하지 못했습니다. Codex 응답 크기가 허용 범위를 초과했습니다.'));
  const photoName='시험 화면.png';
  messages[7].attachments=await require('../electron/chat-attachments.cjs').addAttachments(store,project.id,[{
    name:photoName,type:'image/png',bytes:require('./chat-fixtures.cjs').png
  }]);
  const start = Date.now() - 60_000;
  messages.forEach((message,index) => { message.createdAt = new Date(start + index * 1000).toISOString(); });
  const session=await store.createSession(project.id,{title:'본문과 도구 결과 검증',messages});await store.saveSettings({codexPath:path.join(__dirname,'backend-fake-codex.cjs')});
  const env={...process.env,FLOWRIUM_USER_DATA:profile,CODEX_HOME:path.join(temp,'codex')};delete env.ELECTRON_RUN_AS_NODE;delete env.ELECTRON_RENDERER_URL;
  app=await _electron.launch({args:[root],env,timeout:45000});page=await app.firstWindow();page.setDefaultTimeout(18000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewportSize({width:1440,height:1000});await page.locator('.app-shell').waitFor();await page.evaluate(()=>window.flowrium.connect());await openConversation(page,session.title);
  await app.evaluate(({clipboard})=>{clipboard.writeText=value=>globalThis.messageContentCopied=value;});
  const row=index=>page.locator('[data-message-id="'+messages[index].id+'"]'),tool=row(2),system=row(3),writing=row(1);
  const lastFailure=row(8);
  assert.match(await system.locator('summary').innerText(),/이전 요청 실패/);
  assert.doesNotMatch(await system.locator('summary').innerText(),/해결|완료|확인 필요/);
  assert.match(await lastFailure.locator('summary').innerText(),/요청 실패/);
  assert.doesNotMatch(await lastFailure.locator('summary').innerText(),/이전/);
  assert.equal(await system.locator('time').getAttribute('datetime'),messages[3].createdAt);
  await lastFailure.locator('summary').click();
  const restore=lastFailure.getByRole('button',{name:'입력창에 다시 담기',exact:true});
  const composer=page.getByLabel('Codex에 보낼 작업 요청',{exact:true});
  await composer.fill('이미 쓰던 초안');
  assert(await restore.isDisabled());
  assert.equal(await editorValue(composer),'이미 쓰던 초안');
  await composer.fill('');
  await restore.click();
  assert.equal(await editorValue(composer),messages[7].text);
  const removePhoto=page.getByRole('button',{name:photoName+' 첨부 제거',exact:true});
  await removePhoto.waitFor();
  await composer.fill('');
  assert(await restore.isDisabled(),'첨부만 있는 초안도 보호합니다.');
  await removePhoto.click();
  assert(await restore.isEnabled());
  await lastFailure.locator('summary').click();
  await writing.getByRole('heading',{name:'작성한 안내문',exact:true}).waitFor();assert.equal(await writing.getByText('확인 사항',{exact:true}).evaluate(e=>e.tagName),'STRONG');
  assert.equal(await writing.locator('.message-writing>.message-prose>p').first().innerText(),'확인 사항을 정리했습니다.');assert(!await writing.innerText().then(s=>s.includes('숨겨 둘 합성 메타데이터')));
  metrics.imageHeaderVisible=(await row(0).innerText()).includes('codex-clipboard-abcd.png');assert((await row(0).innerText()).includes('사용자가 직접 적은 :::writing{variant="email"}'));assert((await row(0).locator('pre code').textContent()).includes('"isError":false'));
  assert.equal((await row(4).locator('pre code').textContent()).trim(),':::writing{variant="email"}\n# 코드의 제목\n:::');assert((await row(5).locator('.message-literal').textContent()).includes('**그대로인 JSON 문자열**'));assert.equal(await row(5).getByRole('heading').count(),0);
  assert.equal(await tool.locator('details[open]').count(),0);assert.equal(await system.locator('details[open]').count(),0);assert.equal(await tool.locator('pre').count(),0);assert.equal(await tool.getByRole('heading').count(),0);assert((await tool.innerText()).length<160);assert(!(await tool.innerText()).includes('direct-sensitive-token'));
  const body=page.locator('.messages'),summary=tool.locator('summary');await summary.scrollIntoViewIfNeeded();await page.waitForTimeout(100);
  const before=await summary.boundingBox();await summary.click();await tool.getByRole('button',{name:'원문 보기',exact:true}).waitFor();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const frames=await summary.boundingBox();await page.waitForTimeout(450);const settled=await summary.boundingBox();assert(Math.abs(frames.y-before.y)<1.5);assert(Math.abs(settled.y-before.y)<1.5);metrics.anchors.push({before,frames,settled});
  const preview=await tool.locator('pre').textContent();assert(preview.length<6100);assert(!preview.includes('direct-sensitive-token'));assert(!preview.includes('nested-sensitive-token'));assert.equal(await tool.getByRole('heading').count(),0);
  await tool.getByRole('button',{name:'원문 보기',exact:true}).click();assert.equal(await tool.locator('[data-message-original="true"]').textContent(),raw);const original=tool.locator('[data-message-original="true"]');metrics.originalSize=await original.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth}));assert(metrics.originalSize.scroll<=metrics.originalSize.width+1,'긴 원문 가로폭 '+JSON.stringify(metrics.originalSize));assert(!metrics.imageHeaderVisible);assert.equal(await tool.getByRole('heading').count(),0);await tool.getByRole('button',{name:'원문 복사',exact:true}).click();assert.equal(await app.evaluate(()=>globalThis.messageContentCopied),raw);
  await summary.click();await tool.locator('pre').waitFor({state:'detached'});assert.equal(await tool.locator('pre').count(),0,'접으면 원문 DOM을 제거합니다.');await summary.click();await tool.getByRole('button',{name:'원문 보기',exact:true}).waitFor();assert.equal(await tool.locator('[data-message-original="true"]').count(),0,'다시 열면 가림 요약으로 돌아갑니다.');await summary.click();
  await system.locator('summary').click();assert(!(await system.locator('pre').textContent()).includes('합성 비밀 값'));await system.getByRole('button',{name:'원문 보기',exact:true}).click();assert.equal(await system.locator('[data-message-original="true"]').textContent(),messages[3].text);await system.locator('summary').click();
  await writing.locator('summary').click();await writing.getByRole('button',{name:'원문 보기',exact:true}).click();assert.equal(await writing.locator('[data-message-original="true"]').textContent(),source);await writing.locator('summary').click();
  await row(6).getByRole('heading',{name:'정상 답변',exact:true}).waitFor();
  const rich=row(6);await rich.getByRole('columnheader',{name:'구분',exact:true}).waitFor();assert.equal(await rich.locator('table tbody tr').count(),1);assert.equal(await rich.locator('input[type=checkbox]').count(),2);assert.equal(await rich.locator('input[type=checkbox]:checked').count(),1);assert.equal(await rich.locator('input[type=checkbox]:disabled').count(),2);assert.equal(await rich.locator('del').count(),0);assert((await rich.innerText()).includes('~~이전 안내~~'));assert((await rich.locator('.footnotes').innerText()).includes('각주에 담은 안내입니다.'));assert.equal(await rich.getByRole('link',{name:'차단할 링크',exact:true}).getAttribute('href'),'');assert.equal(await rich.locator('a[data-footnote-ref]').getAttribute('target'),null);assert.equal(await rich.locator('a[data-footnote-backref]').getAttribute('aria-label'),'본문의 각주로 돌아가기');metrics.gfm={table:true,taskList:true,strikethrough:true,footnote:true,unsafeLinkBlocked:true,widths:[]};
  await writing.locator('summary').click();
  const table = rich.locator('.message-table-wrap');
  await table.evaluate(el => {
    el.scrollIntoView({block:'center', behavior:'instant'});
    el.scrollLeft = 40;
    window.testReadingPosition = {table:el, link:el.closest('[data-message-id]').querySelector('a'),
      left:el.scrollLeft,top:el.closest('.messages').scrollTop};
  });
  await composer.fill('합성 초안 입력으로 본문 갱신');
  const reading = await table.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const before=window.testReadingPosition;delete window.testReadingPosition;
    return {originalLeft:before.left, originalTop:before.top, sameTable:before.table===el, sameLink:before.link===el.closest('[data-message-id]').querySelector('a'),
      horizontal:Math.abs(before.left-el.scrollLeft),vertical:Math.abs(before.top-el.closest('.messages').scrollTop)};
  });
  metrics.reading=reading;
  assert(Math.abs(reading.originalLeft - 40) <= 1 && reading.originalTop > 0, '표와 대화가 실제로 스크롤된 위치에서 검사합니다.');
  assert(reading.sameTable && reading.sameLink, '초안을 입력한 뒤에도 본문 표와 링크를 보존합니다.');
  assert(reading.horizontal <= 1 && reading.vertical <= 1, '읽던 위치 보존 '+JSON.stringify(reading));
  assert.equal(await writing.locator('details[open]').count(),1);
  assert.equal(await tool.locator('details[open]').count(),0);
  await composer.fill('');await writing.locator('summary').click();
  for(const width of [1440,900,390,320]){await page.setViewportSize({width,height:900});await rich.locator('table').scrollIntoViewIfNeeded();const layout=await page.evaluate(()=>{const box=document.querySelector('.message-table-wrap'),messages=document.querySelector('.messages');return{width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth,messageOverflow:messages.scrollWidth-messages.clientWidth,tableWidth:box.clientWidth,tableScroll:box.scrollWidth,tableDisplay:getComputedStyle(box.querySelector('table')).display,tableMax:getComputedStyle(box.querySelector('table')).maxWidth};});assert(layout.overflow<=1);assert(layout.messageOverflow<=1);assert(layout.tableWidth>0);metrics.gfm.widths.push(layout);}
  assert(metrics.gfm.widths.some(row=>row.tableScroll>row.tableWidth+1),'넓은 표는 표 영역에 가로 스크롤을 만듭니다.');
  await page.setViewportSize({width:1440,height:1000});const saved=await page.evaluate(id=>window.flowrium.bootstrap().then(s=>s.sessions.find(x=>x.id===id)),session.id);assert.deepEqual(saved.messages,messages,'본문·도구 결과·사용자 원본은 저장 데이터에서 바뀌지 않습니다.');
  const mode=page.getByLabel('작업 모드',{exact:true}),input=page.getByLabel('Codex에 보낼 작업 요청',{exact:true});assert.equal(await mode.count(),0);await input.fill('본문 렌더링 뒤 새 답변');await page.getByRole('button',{name:'작업 보내기',exact:true}).click();await page.getByRole('button',{name:'작업 보내기',exact:true}).waitFor();await expect.poll(()=>page.evaluate(async ({id,count,originalLength})=>{const s=(await window.flowrium.bootstrap()).sessions.find(x=>x.id===id);return s.messages.filter(m=>m.role==='assistant').length>count||s.messages.slice(originalLength).some(m=>m.role==='system'&&m.text.startsWith('작업을 완료하지 못했습니다.'))},{id:session.id,originalLength:messages.length,count:messages.filter(m=>m.role==='assistant').length}),{timeout:18000}).toBe(true);const delivered=await page.evaluate(id=>window.flowrium.bootstrap().then(s=>s.sessions.find(x=>x.id===id)),session.id);assert.equal(delivered.messages.filter(m=>m.role==='assistant').length,messages.filter(m=>m.role==='assistant').length+1,delivered.messages.at(-1)?.text);assert(delivered.messages.at(-1).text.includes('확인한 결과입니다.'));
  assert.match(await lastFailure.locator('summary').innerText(),/이전 요청 실패/);
  assert.doesNotMatch(await lastFailure.locator('summary').innerText(),/복구|해결|완료/);
  await page.setViewportSize({width:900,height:820});await page.waitForTimeout(180);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.equal(await body.evaluate(e=>e.scrollWidth>e.clientWidth+1),false);assert.deepEqual(errors,[]);metrics.result='passed';metrics.rawLength=raw.length;
  await page.screenshot({path:path.join(qa,'message-content-after.png'),fullPage:false});console.log('실제 본문 화면 통과 / 작성 서식과 마크다운 / 사용자·코드 원본 / 큰 중첩 도구 JSON 기본 접힘 / 민감값 요약 가림 / 원문 명시 보기·복사·접기 / 상태 접힘 / 펼침 전후 안정 좌표 / 저장 원본·새 응답·좁은 화면');
 }catch(e){if(page)console.error('본문 화면 진단',await page.locator('.conversation-dock').innerText().then(s=>s.slice(0,2000)).catch(()=>''));throw e;}
 finally{await fs.writeFile(path.join(qa,'message-content-result.json'),JSON.stringify(metrics,null,2));if(app)await app.close().catch(()=>{});await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
}
main().catch(e=>{console.error(e);process.exitCode=1});
