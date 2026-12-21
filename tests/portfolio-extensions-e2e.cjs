const {addTrustedFixtureProject,backendFixtureAccount}=require('./project-trust-fixture.cjs');
const {openProjectTab}=require('./shell-test-helpers.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{_electron:electron}=require('playwright');
const {Store}=require('../electron/store.cjs');
async function main(){
 const root=path.resolve(__dirname,'..'),temp=await fs.mkdtemp(path.join(os.tmpdir(),'flowrium-extensions-ui-'));let app;
 try{
  const folder=path.join(temp,'검증 프로젝트'),profile=path.join(temp,'profile');await fs.mkdir(folder);await fs.mkdir(path.join(folder,'front'));await fs.mkdir(path.join(folder,'api'));await fs.mkdir(path.join(folder,'산출물'));await fs.writeFile(path.join(folder,'산출물','화면.html'),'<h1>안전한 원문 미리보기</h1><script>document.body.innerHTML="실행되면 안 됨"</script>');
  const store=new Store(profile);await store.load();await store.saveSettings({codexPath:path.join(__dirname,'backend-fake-codex.cjs'),theme:'light'});const project=await addTrustedFixtureProject(store,folder,{account:backendFixtureAccount}),old=await store.createSession(project.id,{title:'오래된 검증 대화'});store.session(old.id).updatedAt=new Date(Date.now()-40*86400000).toISOString();await store.save();
  const env={...process.env,FLOWRIUM_USER_DATA:profile,CODEX_HOME:path.join(temp,'codex')};delete env.ELECTRON_RUN_AS_NODE;delete env.ELECTRON_RENDERER_URL;app=await electron.launch({args:[root],env,timeout:40000});const page=await app.firstWindow();await page.setViewportSize({width:1440,height:1000});page.setDefaultTimeout(10000);const button=name=>page.getByRole('button',{name,exact:true}),nav=page.getByRole('navigation',{name:'주 메뉴'}),tab=name=>({click:()=>openProjectTab(page,name)});
  await page.getByRole('heading',{name:'프로젝트 대시보드'}).waitFor();await page.getByRole('heading',{name:'오늘의 할 일'}).waitFor();
  const board=page.getByRole('region',{name:'상태별 목록',exact:true});
  await board.getByRole('region',{name:'진행',exact:true}).getByRole('button',{name:/검증 프로젝트/}).waitFor();
  assert.equal(await button('카드 목록').count(),0);
  const count=await page.locator('.pf-project-card-foot small').first().evaluate(el=>({size:getComputedStyle(el).fontSize,weight:getComputedStyle(el).fontWeight}));
  assert.deepEqual(count,{size:'13px',weight:'700'});
  await board.getByLabel('검증 프로젝트 진행 단계').selectOption('유지보수');await page.waitForFunction(async id=>(await window.flowrium.readProjectDetails(id)).kickoff?.phase==='유지보수',project.id);
  await board.getByRole('region',{name:'유지보수',exact:true}).getByRole('button',{name:/검증 프로젝트/}).waitFor();
  await button('유지보수 칸 앞으로').click();await page.waitForFunction(async()=>{const prefs=await window.flowrium.portfolioAction({action:'read'});return prefs.columns.indexOf('유지보수')<prefs.columns.indexOf('진행');});
  await page.keyboard.press('ControlOrMeta+k');await page.getByLabel('전체 검색어').fill('검증 프로젝트');await page.getByRole('option',{name:/검증 프로젝트/}).click();await page.getByRole('heading',{name:'검증 프로젝트',exact:true}).waitFor();
  await page.locator('.overview-tools>summary').click();await page.getByRole('group',{name:'목표 기간'}).getByRole('button',{name:'월간'}).click();await page.getByLabel('기간 목표',{exact:true}).fill('월간 자료 정리');await page.locator('.advanced-goals').getByRole('button',{name:'목표 추가',exact:true}).click();await page.getByRole('checkbox',{name:'월간 자료 정리'}).waitFor();await page.getByRole('group',{name:'목표 기간'}).getByRole('button',{name:'주간'}).click();await page.getByLabel('기간 목표',{exact:true}).fill('주간 검증 10건');await page.getByLabel('연결할 월간 목표').selectOption({label:await page.getByLabel('연결할 월간 목표').locator('option').filter({hasText:'월간 자료 정리'}).innerText()});await page.getByLabel('수치 목표',{exact:true}).fill('10');await page.getByLabel('수치 목표',{exact:true}).hover();await page.mouse.wheel(0,100);assert.equal(await page.getByLabel('수치 목표',{exact:true}).inputValue(),'10');await page.locator('.advanced-goals').getByRole('button',{name:'목표 추가',exact:true}).click();await page.getByRole('textbox',{name:'주간 검증 10건 진척'}).fill('4');await page.getByRole('textbox',{name:'주간 검증 10건 진척'}).press('Tab');await page.waitForFunction(async id=>(await window.flowrium.readProjectDetails(id)).periodGoals.some(g=>g.current===4),project.id);await button('다음 주로 이월').click();await page.getByText('다음 주로 이월함').waitFor();
  await page.getByLabel('알릴 내용').fill('매주 자료 확인');await button('일정 추가').click();await button('반복 일정 저장').click();await page.waitForFunction(async id=>(await window.flowrium.readProjectDetails(id)).schedule?.[0]?.text==='매주 자료 확인',project.id);
  await tab('프로젝트 설정').click();await page.getByText('프로젝트 상세',{exact:true}).click();await page.getByLabel('저장소 폴더 1').fill('front');await page.getByLabel('저장소 이름 1').fill('화면 저장소');await page.getByLabel('대화 작업 폴더').fill('front');await button('저장소 연결 추가').click();await page.getByLabel('저장소 이름 2').fill('서버 저장소');await page.getByLabel('저장소 폴더 2').fill('api');await button('저장소와 대화 폴더 저장').click();await page.waitForFunction(async id=>(await window.flowrium.readProjectDetails(id)).repositories?.length===2,project.id);
  await nav.getByRole('button',{name:'산출물',exact:true}).click();await page.getByLabel('전체 산출물 검색').fill('화면.html');await page.locator('button.pf-row').filter({hasText:'화면.html'}).click();await page.frameLocator('iframe[title="HTML 산출물 미리보기"]').getByRole('heading',{name:'안전한 원문 미리보기'}).waitFor();
  await button('HTML 수정').click();
  const editor=page.getByLabel('산출물 HTML 원문');
  const word='문서어절의표기가유지되도록확인'.repeat(12);
  const edited='<h1>수정한 원문</h1><p style="width:140px;overflow-wrap:anywhere">복원 가능한 '+word+' 문서</p>';
  await editor.fill(edited);
  assert.ok(await editor.evaluate(el=>el.scrollWidth>el.clientWidth),'HTML 원문 편집에서 긴 어절을 한 줄에 유지합니다.');
  await button('원문 저장').click();
  const frame=page.frameLocator('iframe');
  await frame.getByRole('heading',{name:'수정한 원문'}).waitFor();
  const lines=await frame.locator('p').evaluate(el=>{
   const text=el.firstChild,prefix='복원 가능한 ',word=document.createRange();
   word.setStart(text,prefix.length);word.setEnd(text,text.length-' 문서'.length);
   const previous=document.createRange();previous.setStart(text,0);previous.setEnd(text,prefix.length-1);
   return {wordLines:word.getClientRects().length,wraps:word.getBoundingClientRect().top>previous.getBoundingClientRect().top};
  });
  assert.deepEqual(lines,{wordLines:1,wraps:true},'HTML 미리보기에서 공백 위치에서만 줄이 바뀝니다.');
  await button('현재 HTML로 PDF 만들기').click();await page.getByRole('status').filter({hasText:'변환 완료'}).waitFor();await button('산출물 삭제').click();await button('선택한 산출물 삭제 확인').click();await button('삭제한 산출물 복원').click();await page.frameLocator('iframe').getByRole('heading',{name:'수정한 원문'}).waitFor();assert.equal(await fs.readFile(path.join(folder,'산출물','화면.html'),'utf8'),edited);
  await nav.getByRole('button',{name:'대시보드',exact:true}).click();await button('작업 현황').click();await button('저장 공간').click();await button('정리할 기록 미리보기').click();await page.getByRole('region',{name:'저장 공간 정리 계획'}).getByText('오래된 검증 대화').waitFor();await button('압축 백업 후 이 계획 적용').click();await page.getByRole('status').filter({hasText:'보관 정리 완료'}).waitFor();assert(!(await page.evaluate(()=>window.flowrium.bootstrap())).sessions.some(s=>s.id===old.id));await button('이 보관 기록 복원').click();await page.getByRole('status').filter({hasText:'보관 기록을 복원했습니다.'}).waitFor();assert((await page.evaluate(()=>window.flowrium.bootstrap())).sessions.some(s=>s.id===old.id));
  console.log('실제 앱 / 상태 보드·칸 순서 / 검색 단축키 / 상위·수치·이월 목표 / 반복 일정 / 다중 저장소·대화 폴더 / 격리 HTML 수정·PDF·삭제 복원 / 용량정리와 대화 복원 검증 통과');
 }finally{if(app)await app.close();await fs.rm(temp,{recursive:true,force:true,maxRetries:6,retryDelay:200});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
