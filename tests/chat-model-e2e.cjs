const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {_electron} = require('playwright');
const {Store} = require('../electron/store.cjs');
const {trustFixtureProject, backendFixtureAccount} = require('./project-trust-fixture.cjs');
const {composer, openConversation, settledLayout} = require('./shell-test-helpers.cjs');

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-chat-model-'));
  const profile = path.join(temp, 'profile');
  const env = {...process.env, FLOWRIUM_USER_DATA:profile, CODEX_HOME:path.join(temp, 'codex'), FLOWRIUM_TEST_CHAT_MODELS:'1', FLOWRIUM_TEST_CATALOG_FILE:path.join(temp,'new-model.fixture')};
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app, page;
  const picker = () => page.getByRole('combobox', {name:'이 채팅의 모델', exact:true});
  const button = name => page.getByRole('button', {name, exact:true});
  const snapshot = () => page.evaluate(() => window.flowrium.bootstrap());
  async function launch() {
    app = await _electron.launch({args:[path.resolve(__dirname, '..')], env});
    page = await app.firstWindow();
    await page.setViewportSize({width:1280, height:900});
    page.setDefaultTimeout(10000);
    await button('개인 비서').waitFor();
  }
  const waitForChoice = value => page.waitForFunction(expected => {
    const picker = document.querySelector('.chat-model-picker');
    return picker && !picker.querySelector('[role=combobox]').disabled && picker.dataset.model === expected;
  }, value);
  async function choose(value) {
    await picker().click();
    const label={'catalog-preview':'추가된 시험 모델','gpt-6.1-sol':'GPT-6.1 Sol','gpt-6.1-terra':'GPT-6.1 Terra','gpt-6.3-astra':'GPT-6.3 Astra'}[value];
    const list=page.getByRole('listbox',{name:'이 채팅의 모델',exact:true});
    await list.getByRole('option',{name:label||/^기본 설정 따르기/,exact:Boolean(label)}).click();
    await waitForChoice(value);
    assert.equal(await page.getByRole('dialog', {name:'설정', exact:true}).count(), 0);
  }
  async function verifyInstantModelChange(id) {
    await app.evaluate(({ipcMain}, id)=>{
      const channel='flowrium:editConversation', save=ipcMain._invokeHandlers.get(channel);
      let release;
      const waiting=new Promise(resolve=>{release=resolve;});
      globalThis.releaseTestModelSave=()=>{release();};
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel,async(event,session,input)=>{
        if(session===id&&input.action==='model'&&input.model==='gpt-6.1-terra')await waiting;
        return save(event,session,input);
      });
    },id);
    try {
      await choose('gpt-6.1-terra');
      assert.equal((await snapshot()).sessions.find(item=>item.id===id).preferences.model,undefined,'저장 응답 전에 화면 선택 반영');
      await choose('gpt-6.1-sol');
    } finally {
      await app.evaluate(()=>globalThis.releaseTestModelSave());
    }
    await page.waitForFunction(async id=>(await window.flowrium.bootstrap()).sessions.find(item=>item.id===id)?.preferences?.model==='gpt-6.1-sol',id);
    await choose('');
    await page.waitForFunction(async id=>!(await window.flowrium.bootstrap()).sessions.find(item=>item.id===id)?.preferences?.model,id);
  }
  async function verifyTurn(id, model, effort) {
    const before = (await snapshot()).sessions.find(s => s.id === id).messages.length;
    await composer(page).fill('전송 모델 확인 ' + id);
    await button('작업 보내기').click();
    await page.waitForFunction(async ({id, before, expected}) => {
      const s = (await window.flowrium.bootstrap()).sessions.find(s => s.id === id);
      return s.messages.slice(before).some(m => m.role === 'assistant' && m.text === expected);
    }, {id, before, expected:`실제 전송 / ${model} / ${effort}`});
    await button('작업 보내기').waitFor();
  }
  async function chooseLastEffort(label) {
    await button('Reasoning and speed').click();
    const slider=page.getByRole('slider',{name:'Reasoning effort',exact:true});
    await slider.press('End');
    await page.waitForFunction(label=>document.querySelector('.chat-effort-slider')?.getAttribute('aria-valuetext')===label,label);
    await slider.press('Escape');
    await slider.waitFor({state:'hidden'});
  }
  async function verifyPerformanceSettings(id) {
    await page.locator('.settings-button').click();
    const settings=page.getByRole('dialog',{name:'설정',exact:true});
    await settings.getByRole('tab',{name:'계정과 모델',exact:true}).click();
    const defaultSpeed=settings.getByRole('combobox',{name:'기본 실행 속도',exact:true});
    await defaultSpeed.selectOption('fast');
    await page.waitForFunction(async()=>(await window.flowrium.bootstrap()).settings.speed==='fast');
    await settings.getByRole('button',{name:'설정 닫기',exact:true}).click();
    await settings.waitFor({state:'detached'});
    const open=button('Reasoning and speed');
    assert.equal(await open.getAttribute('data-speed'),'fast');
    assert.equal(await open.locator('svg + span').count(),1);
    await open.hover();
    const triggerBackground=()=>open.evaluate(element=>getComputedStyle(element).backgroundColor);
    await settledLayout(page.locator('.conversation-dock'));
    assert.equal(await triggerBackground(),'rgba(0, 0, 0, 0)','커서를 올려도 추론 버튼에 배경을 채우지 않습니다.');
    await picker().focus();
    await page.keyboard.press('Tab');
    await page.waitForFunction(()=>document.activeElement?.matches('.chat-performance-trigger')&&
      getComputedStyle(document.activeElement).boxShadow.includes('rgb(66, 66, 66)'));
    const keyboardFocus=await open.evaluate(element=>{
      const style=getComputedStyle(element);
      return {active:element===document.activeElement,visible:element.matches(':focus-visible'),keyboard:document.documentElement.hasAttribute('data-keyboard-focus'),outline:style.outlineStyle,shadow:style.boxShadow};
    });
    assert(keyboardFocus.active&&keyboardFocus.visible&&keyboardFocus.outline==='none'&&
      keyboardFocus.shadow.includes('rgb(66, 66, 66)'),'추론 버튼은 무채색으로 키보드 초점을 표시합니다. '+JSON.stringify(keyboardFocus));
    await open.press('Enter');
    const controls=page.getByRole('group',{name:'Model controls',exact:true});
    await controls.waitFor();
    await page.waitForFunction(()=>{
      const popup=document.querySelector('.chat-performance-popup'), trigger=document.querySelector('.chat-performance-trigger');
      if(!popup?.matches(':popover-open')||!trigger)return false;
      const bounds=popup.getBoundingClientRect(),anchor=trigger.getBoundingClientRect();
      return getComputedStyle(popup).opacity==='1'&&getComputedStyle(popup).transform==='none'&&bounds.width>220&&bounds.left>=0&&bounds.right<=innerWidth&&bounds.bottom<=anchor.top;
    });
    const slider=controls.getByRole('slider',{name:'Reasoning effort',exact:true});
    const position=await controls.boundingBox();
    assert.equal(await slider.getAttribute('max'),'5');
    assert.equal(await slider.getAttribute('aria-valuetext'),'High');
    const rail=controls.locator('.chat-effort-rail > span');
    const strength=()=>rail.evaluate(element=>({
      duration:parseFloat(getComputedStyle(element,'::before').animationDuration),
      intensity:parseFloat(getComputedStyle(element).getPropertyValue('--effort-intensity')),
      width:element.getBoundingClientRect().width,
    }));
    const high=await strength();
    await slider.press('End');
    await page.waitForFunction(async id=>(await window.flowrium.bootstrap()).sessions.find(item=>item.id===id)?.preferences?.effort==='ultra',id);
    const moved=await controls.boundingBox();
    assert.ok(Math.abs(position.x-moved.x)<1&&Math.abs(position.y-moved.y)<1,
      '추론 선택으로 팝업이 움직이지 않습니다. '+JSON.stringify({position,moved}));
    const ultra=await strength();
    assert(ultra.duration<high.duration && ultra.intensity>high.intensity && ultra.width>high.width);
    const accents=await rail.evaluate(element=>{
      const root=document.documentElement, original=root.dataset.accent;
      try {return ['blue','green','purple'].map(accent=>{
        root.dataset.accent=accent;
        return getComputedStyle(element).backgroundImage;
      });} finally {if(original)root.dataset.accent=original;else delete root.dataset.accent;}
    });
    assert.equal(new Set(accents).size,3,'세 가지 강조색에 같은 방식으로 추론 색을 적용합니다.');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await rail.evaluate(element=>getComputedStyle(element,'::before').animationName),'none');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.waitForFunction(()=>document.querySelector('.chat-effort-slider').getAttribute('aria-disabled')==='false');
    const sliderBox=await slider.boundingBox();
    await slider.click({position:{x:sliderBox.width/2,y:sliderBox.height/2}});
    await page.waitForFunction(async id=>{
      const effort=(await window.flowrium.bootstrap()).sessions.find(item=>item.id===id)?.preferences?.effort;
      return effort==='high'||effort==='xhigh';
    },id);
    await controls.getByRole('button',{name:'Speed',exact:true}).click();
    const speed=controls.getByRole('group',{name:'Execution speed',exact:true});
    assert.equal(await speed.getByRole('button',{name:'Fast',exact:true}).getAttribute('aria-pressed'),'true');
    await speed.getByRole('button',{name:'Standard',exact:true}).click();
    assert.equal(await open.locator('svg').count(),0);
    await slider.press('End');
    assert.equal(await open.innerText(),'Ultra');
    assert.equal(await triggerBackground(),'rgba(0, 0, 0, 0)','팝업을 열어도 추론 버튼에 배경을 채우지 않습니다.');
    const geometry=await open.evaluate(element=>{
      const chevron=element.closest('.chat-model-controls').querySelector('.choice-trigger>svg');
      const label=element.querySelector('span').getBoundingClientRect();
      return {gap:label.left-chevron.getBoundingClientRect().right,clickWidth:element.getBoundingClientRect().width,labelWidth:label.width};
    });
    assert(geometry.gap>=3&&geometry.gap<=11,'Standard 추론 문구를 모델 바로 옆에 배치합니다. '+geometry.gap);
    assert(geometry.clickWidth-geometry.labelWidth<=8,'추론 문구 주변에 넓은 빈 클릭 영역을 만들지 않습니다. '+JSON.stringify(geometry));
    for(const [width,height] of [[1280,900],[390,568],[320,260],[320,160]]){
      await page.setViewportSize({width,height});
      await settledLayout(page.locator('.conversation-dock'));
      const layout=await controls.evaluate(element=>{
        const {top,left,right,bottom}=element.getBoundingClientRect();
        const buttons=[...element.querySelectorAll('.chat-speeds button')];
        const hits=buttons.map(button=>{
          const {x,y,width,height}=button.getBoundingClientRect();
          const target=document.elementFromPoint(x+width/2,y+height/2);
          return {name:button.textContent,x,y,hit:button.contains(target),target:target?.tagName};
        });
        return {top,left,right,bottom,width:innerWidth,height:innerHeight,overflow:getComputedStyle(element).overflow,
          scroll:element.scrollHeight,client:element.clientHeight,hits};
      });
      assert(layout.overflow==='visible'&&layout.scroll<=layout.client+1&&layout.top>=0&&layout.left>=0&&
        layout.right<=layout.width+1&&layout.bottom<=layout.height+1&&layout.hits.length===3&&layout.hits.every(button=>button.hit),
      `${width}×${height} 화면에서 불필요한 스크롤 없이 속도 버튼에 접근할 수 있습니다. ${JSON.stringify(layout)}`);
    }
    await page.setViewportSize({width:1280,height:900});
    await settledLayout(page.locator('.conversation-dock'));
    await speed.getByRole('button',{name:'Ultrafast',exact:true}).click();
    assert.equal(await open.getAttribute('data-speed'),'ultrafast');
    assert.equal(await open.locator('svg + span').count(),1);
    await page.waitForFunction(async id=>(await window.flowrium.bootstrap()).sessions.find(item=>item.id===id)?.preferences?.speed==='ultrafast',id);
    const state=await snapshot();
    assert.equal(state.settings.speed,'fast');
    assert.equal(state.sessions.find(item=>item.id!==id)?.preferences?.speed,undefined);
    await slider.press('Escape');
    await controls.waitFor({state:'hidden'});
    await composer(page).fill('속도 전송 확인');
    await button('작업 보내기').click();
    await page.waitForFunction(async id=>(await window.flowrium.bootstrap()).sessions.find(item=>item.id===id)?.messages.some(message=>message.text==='실제 실행 속도 / ultrafast'),id);
    await button('작업 보내기').waitFor();
    await open.click();
    await controls.getByRole('button',{name:'Speed',exact:true}).click();
    await speed.getByRole('button',{name:'Ultrafast',exact:true,pressed:true}).waitFor();
    const reset=controls.getByRole('button',{name:'기본값으로 복구',exact:true});
    await reset.hover();
    const tooltip=controls.getByRole('tooltip',{name:'속도와 추론 수준을 계정 기본값으로 복구합니다'});
    await tooltip.waitFor();
    for(const theme of ['light','dark']){
      const metrics=await tooltip.evaluate((element,theme)=>{
        const root=document.documentElement;
        const original=root.dataset.theme;
        root.dataset.theme=theme;
        const color=getComputedStyle(element).color,background=getComputedStyle(element).backgroundColor;
        const sample=value=>value.match(/[.\d]+/g).slice(0,3).map(Number).map(c=>c/255).map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4).reduce((sum,c,i)=>sum+c*[0.2126,0.7152,0.0722][i],0);
        const contrast=(Math.max(sample(color),sample(background))+0.05)/(Math.min(sample(color),sample(background))+0.05);
        const rectangle=element.getBoundingClientRect();
        const popup=element.closest(':popover-open');
        root.dataset.theme=original;
        return {contrast,insideViewport:rectangle.left>=0&&rectangle.right<=innerWidth&&rectangle.top>=0&&rectangle.bottom<=innerHeight,popup:!!popup};
      },theme);
      assert.ok(metrics.contrast>=4.5&&metrics.insideViewport&&metrics.popup,theme+' 도움말 대비·경계 '+JSON.stringify(metrics));
    }
    await reset.click();
    await page.waitForFunction(async id=>{
      const settings=(await window.flowrium.bootstrap()).sessions.find(item=>item.id===id)?.preferences;
      return settings && !settings.effort && !settings.speed;
    },id);
    await speed.getByRole('button',{name:'Fast',exact:true,pressed:true}).waitFor();
    await slider.press('Escape');
    await controls.waitFor({state:'hidden'});
  }
  try {
    const store = new Store(profile);
    await store.load();
    const directory = path.join(temp, '프로젝트');
    await fs.mkdir(directory);
    const project = await store.addProject(directory);
    await trustFixtureProject(store, project, {account:backendFixtureAccount});
    const a = await store.createSession(project.id, {title:'첫 대화', preferences:{answerLength:'short',sandbox:'read-only'}});
    const b = await store.createSession(project.id, {title:'두 번째 대화'});
    await store.saveSettings({codexPath:path.join(__dirname,'backend-fake-codex.cjs'), model:'gpt-6.1-sol', effort:'high'});
    await launch();
    await openConversation(page, a.title);
    await waitForChoice('');
    assert.match(await page.locator('.chat-model-picker').getAttribute('title'), /기본 설정 따르기.*GPT-6.1 Sol/);
    await verifyInstantModelChange(a.id);
    await verifyPerformanceSettings(a.id);
    await fs.writeFile(env.FLOWRIUM_TEST_CATALOG_FILE,'합성 모델 출시');
    await picker().focus();
    await page.getByText('새 모델을 사용할 수 있습니다. 추가된 시험 모델',{exact:true}).waitFor();
    await picker().click();await page.getByRole('listbox',{name:'이 채팅의 모델',exact:true}).getByRole('option',{name:'추가된 시험 모델',exact:true}).waitFor();await picker().press('Escape');
    await choose('catalog-preview');
    await verifyTurn(a.id,'catalog-preview','high');
    await chooseLastEffort('Future-effort');
    await page.waitForFunction(async id=>(await window.flowrium.bootstrap()).sessions.find(item=>item.id===id)?.preferences?.effort==='future-effort',a.id);
    await verifyTurn(a.id,'catalog-preview','future-effort');
    assert.equal(await button('이 대화에서 프로젝트 편집 허용').count(),0);
    assert.equal(await page.getByLabel('작업 모드',{exact:true}).count(),0);
    assert.equal((await snapshot()).projects.find(row=>row.id===project.id).trustedForFileAccess,true);
    await composer(page).fill('대기검증');
    await button('작업 보내기').click();
    await button('작업 중지').waitFor();
    await page.waitForFunction(async sid => (await window.flowrium.bootstrap()).sessions.find(s=>s.id===sid).messages.at(-1)?.turnId,a.id);
    await composer(page).fill('현재 단계에 반영해 주세요');
    await composer(page).press('Enter');
    await page.waitForFunction(async sid => (await window.flowrium.bootstrap()).sessions.find(s=>s.id===sid).messages.some(m=>m.text==='추가 지시 반영 / 현재 단계에 반영해 주세요'),a.id);
    await button('작업 보내기').waitFor();
    const delivered=(await snapshot()).sessions.find(s=>s.id===a.id).messages.slice(-2);
    assert.deepEqual(delivered.map(m=>m.role),['user','assistant']);
    assert.equal(delivered[0].text,'현재 단계에 반영해 주세요');
    await choose('gpt-6.1-terra');
    await button('Reasoning and speed').click();
    const terraSpeed=page.getByRole('group',{name:'Model controls',exact:true});
    await terraSpeed.getByRole('button',{name:'Speed',exact:true}).click();
    assert.equal(await terraSpeed.getByRole('button',{name:'Ultrafast',exact:true}).isDisabled(),true);
    await button('Reasoning and speed').press('Escape');
    await terraSpeed.waitFor({state:'hidden'});
    await verifyTurn(a.id,'gpt-6.1-terra','low');
    let state = await snapshot();
    assert.equal(state.settings.model, 'gpt-6.1-sol');
    assert.equal(state.sessions.find(s=>s.id===a.id).preferences.answerLength, 'short');
    await openConversation(page, b.title);
    await waitForChoice('');
    await verifyTurn(b.id,'gpt-6.1-sol','high');
    await app.close();
    app = undefined;
    await launch();
    const title = (await snapshot()).sessions.find(s=>s.id===a.id).title;
    await openConversation(page, title);
    await waitForChoice('gpt-6.1-terra');
    await button('대화 관리').click();
    assert.equal(await page.getByLabel('이 대화의 모델',{exact:true}).inputValue(),'gpt-6.1-terra');
    await button('닫기').click();
    await composer(page).fill('대기검증');
    await button('작업 보내기').click();
    await button('작업 중지').waitFor();
    await choose('gpt-6.1-sol');
    await composer(page).fill('전송 모델 확인 / 대기열');
    await button('추가 지시 대기열에 넣기').click();
    await page.locator('.chat-queue-panel').getByText('전송 모델 확인 / 대기열', {exact:true}).waitFor();
    await choose('gpt-6.1-terra');
    await button('작업 중지').click();
    await page.waitForFunction(async id=>{
      const s=(await window.flowrium.bootstrap()).sessions.find(row=>row.id===id);
      return s.messages.at(-1)?.text==='실제 전송 / gpt-6.1-sol / high' && s.queuedMessages.some(q=>q.status==='sent');
    }, a.id);
    await choose('');
    await verifyTurn(a.id,'gpt-6.1-sol','high');
    await page.evaluate(()=>window.flowrium.saveSettings({model:''}));
    await page.reload();
    await button('개인 비서').waitFor();
    await openConversation(page, title);
    await waitForChoice('');
    await verifyTurn(a.id,'test-model','high');
    state = await snapshot();
    assert.equal(state.sessions.find(s=>s.id===a.id).preferences.model, undefined);
    assert.equal(state.sessions.find(s=>s.id===b.id).preferences?.model, undefined);
    await app.close();
    app=undefined;
    env.FLOWRIUM_TEST_PLAN='plus';
    await launch();
    await openConversation(page,title);
    await choose('gpt-6.1-sol');
    await page.waitForFunction(async ()=>(await window.flowrium.connectionStatus()).accountPlan==='plus');
    await button('Reasoning and speed').click();
    await button('Speed').click();
    const plusSpeed=page.getByRole('group',{name:'Execution speed',exact:true});
    assert.deepEqual(await plusSpeed.getByRole('button').allTextContents(),['Standard','Fast','Ultrafast']);
    assert.equal(await plusSpeed.getByRole('button',{name:'Fast',exact:true}).isEnabled(),true);
    assert.equal(await plusSpeed.getByRole('button',{name:'Ultrafast',exact:true}).isDisabled(),true);
    await button('Reasoning and speed').press('Escape');
    await choose('gpt-6.3-astra');
    await button('Reasoning and speed').click();
    const astra=page.getByRole('slider',{name:'Reasoning effort',exact:true});
    await astra.press('End');
    assert.equal(await astra.getAttribute('aria-valuetext'),'Persistent');
    assert.equal(await astra.evaluate(element=>parseFloat(getComputedStyle(element.closest('.chat-effort-control')).getPropertyValue('--effort-cycle'))),3);
    const hadFade=await astra.evaluate(element=>new Promise(resolve=>{
      const popup=element.closest('.chat-performance-popup');
      element.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        const style=getComputedStyle(popup);
        resolve(!popup.matches(':popover-open') && style.display!=='none' && style.transform==='none' && style.pointerEvents==='none');
      }));
    }));
    assert(hadFade,'팝오버가 닫힐 때 원래 위치에서 투명해집니다.');
    await astra.waitFor({state:'hidden'});
    await page.waitForFunction(async id=>(await window.flowrium.bootstrap()).sessions.find(item=>item.id===id)?.preferences?.effort==='persistent',a.id);
    await verifyTurn(a.id,'gpt-6.3-astra','persistent');
    await page.locator('.settings-button').click();
    const settings=page.getByRole('dialog',{name:'설정',exact:true});
    await settings.getByRole('tab',{name:'계정과 모델',exact:true}).click();
    const defaultModel=settings.getByRole('combobox',{name:'기본 모델',exact:true});
    const defaultEffort=settings.getByRole('combobox',{name:'추론 수준',exact:true});
    assert.equal(await defaultEffort.locator('option[value=persistent]').count(),0);
    await defaultModel.selectOption('gpt-6.3-astra');
    await defaultEffort.selectOption('persistent');
    await page.waitForFunction(async()=>(await window.flowrium.bootstrap()).settings.effort==='persistent');
    await settings.getByRole('button',{name:'설정 닫기',exact:true}).click();
    await settings.waitFor({state:'detached'});
    await page.reload();
    await button('개인 비서').waitFor();
    await openConversation(page,title);
    assert.equal((await snapshot()).settings.effort,'persistent');
    await waitForChoice('gpt-6.3-astra');
    assert.equal(await button('Reasoning and speed').innerText(),'Persistent');
    console.log('대화별 모델 화면 검사 통과 / 신규 모델 알림 / 서버가 추가한 수준과 Astra Persistent 설정·실제 전송 / 속도·독립 대화·재시작·대기열');
  } finally {
    if (app) await app.close();
    await fs.rm(temp, {recursive:true,force:true,maxRetries:6,retryDelay:100});
  }
}
main().catch(error => {console.error(error); process.exitCode=1;});
