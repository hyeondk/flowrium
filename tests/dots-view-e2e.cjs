// 사용자 사이트·계정 대신 새 파티션의 HTTPS 프로토콜에 합성 페이지를 공급한다.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),{_electron}=require('playwright'),{Store}=require('../electron/store.cjs');
const {expect}=require('playwright/test');
async function main(){
 const root=path.resolve(__dirname,'..'),qa=path.join(root,'.flowrium-tmp/qa-261115_02');await fs.mkdir(qa,{recursive:true});const temp=await fs.realpath(await fs.mkdtemp(path.join(qa,'dots-native-'))),profile=path.join(temp,'profile');let app,page;const proof={passed:false,modalFrames:[]};
 const html='<!doctype html><html lang="ko" data-flowrium-dots-fixture><meta charset="utf-8"><title>Dots 모의 공식 화면</title><body><h1>Dots 모의 공식 화면</h1><p>실제 메시지를 전송하지 않는 읽기 전용 검증입니다.</p><input aria-label="모의 입력" readonly value="전송하지 않는 합성 문장"><textarea id="prompt-textarea" aria-label="메시지"></textarea><button data-testid="login-button" id="login-control">로그인</button><a id="external" href="https://example.com/dots-fixture">외부 자료</a><a id="login" href="https://auth.openai.com/login">모의 로그인</a></body></html>';
 function installDotsFixture(html){
  const {session,shell}=require('electron');
  const original=session.fromPartition.bind(session),configured=new Set();session.fromPartition=(partition,...args)=>{const s=original(partition,...args);if(partition.startsWith('persist:flowrium-dots-')&&!configured.has(partition)){configured.add(partition);s.protocol.handle('https',request=>new URL(request.url).pathname==='/dots-test-worker.js'
    ?new Response('self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));',{headers:{'content-type':'application/javascript'}})
    :new Response(new URL(request.url).pathname==='/dots/blank'?'<!doctype html><html><body></body></html>':html,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}}));}return s;};
  shell.openExternal=async url=>{globalThis.dotsExternal=url;};
 }
 const entry=path.join(temp,'app');
 async function writeLauncher(){
  await fs.mkdir(entry);
  await fs.writeFile(path.join(entry,'package.json'),JSON.stringify({name:'flowrium',version:require('../package.json').version,main:'main.cjs'}));
  const launchMock =
   'const {app}=require("electron");\n' +
   'app.setAppPath('+JSON.stringify(root)+');\n' +
   'const install='+installDotsFixture.toString()+';\n' +
   'const fixture=()=>install('+JSON.stringify(html)+');\n' +
   'if(app.isReady())fixture();else app.once("ready",fixture);\n' +
   'require('+JSON.stringify(path.join(root,'electron','main.cjs'))+');\n';
  // Register the isolated protocol before Flowrium can create its hidden Dots view at startup.
  await fs.writeFile(path.join(entry,'main.cjs'),launchMock);
 }
 async function focusHost(){
  await app.evaluate(({app,BrowserWindow})=>{
   if(process.platform==='darwin')app.focus({steal:true});
   const host=BrowserWindow.getAllWindows()[0];
   if(!host.isFocused())host.focus();
  });
  await page.bringToFront();
 }
 async function launch(){const env={...process.env,FLOWRIUM_USER_DATA:profile,FLOWRIUM_TEST_PLAN:'plus',CODEX_HOME:path.join(temp,'codex')};delete env.ELECTRON_RUN_AS_NODE;delete env.ELECTRON_RENDERER_URL;app=await _electron.launch({args:[entry],env,timeout:45000});page=await app.firstWindow();page.setDefaultTimeout(18000);await page.locator('.app-shell').waitFor();await page.evaluate(()=>window.flowrium.connect());await focusHost();}
 const state=()=>page.evaluate(()=>window.flowrium.readDotsState());
 const waitForDots = state => expect.poll(()=>page.evaluate(()=>window.flowrium.readDotsState()),{timeout:18000}).toMatchObject(state);
 async function open(){await focusHost();if(!await page.locator('.conversation-dock').isVisible())await page.locator('.dock-reopen-tab').click();await page.locator('.dock-scope-tabs').getByRole('button',{name:'개인 비서 보기',exact:true}).click();await page.getByRole('region',{name:'Dots 공식 화면'}).waitFor();await waitForDots({visible:true,loading:false});await waitForNative();}
 async function waitForNative(){const until=Date.now()+18000;while(Date.now()<until){const ready=await app.evaluate(async({webContents})=>{const contents=webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots');if(!contents||contents.isLoading())return false;return contents.executeJavaScript('document.documentElement.hasAttribute("data-flowrium-dots-fixture")').catch(()=>false);});if(ready)return;await page.waitForTimeout(80);}throw Error('합성 Dots 문서의 실제 로드가 완료되지 않았습니다.');}
 async function native(code){return app.evaluate(async({webContents},code)=>{const contents=webContents.getAllWebContents().find(w=>w.getURL().startsWith('https://chatgpt.com/dots'));if(!contents)throw Error('모의 Dots 화면이 없습니다.');if(!await contents.executeJavaScript('document.documentElement.hasAttribute("data-flowrium-dots-fixture")'))throw Error('합성 페이지 이외에는 검사하지 않습니다.');return contents.executeJavaScript(code);},code);}
 const nativeCount=()=>app.evaluate(({BrowserWindow})=>{
   const host=globalThis.focusFixture?.host||BrowserWindow.getAllWindows()[0];
   return host.contentView.children.filter(v=>v.webContents&&!v.webContents.isDestroyed()&&v.webContents.getURL().startsWith('https://chatgpt.com/dots')).length;
 });
 async function waitForAttached(expected){const until=Date.now()+10000;while(Date.now()<until){if(await nativeCount()===expected)return;await page.waitForTimeout(50);}assert.equal(await nativeCount(),expected,'실제 하위 Dots 화면의 부착 상태');}
 async function checkDialogPosition(dialog){
  const covered=await dialog.evaluate(async overlay=>{
   await Promise.allSettled(overlay.getAnimations().map(animation=>animation.finished));
   const bounds=overlay.getBoundingClientRect(),dots=document.querySelector('.dots-native-host').getBoundingClientRect();
   return dots.left<bounds.right&&dots.right>bounds.left&&dots.top<bounds.bottom&&dots.bottom>bounds.top;
  });
  await waitForAttached(covered?0:1);
 }
 async function modalDetached(name,start){
  const sample=async label=>({label,at:Date.now()-start,attached:await nativeCount()});
  const initial=await sample('즉시');
  const second=page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))).then(()=>sample('두 프레임'));
  let detachedAt=initial.attached===0?initial.at:null;
  while(detachedAt===null&&Date.now()-start<=400){if(await nativeCount()===0)detachedAt=Date.now()-start;else await page.waitForTimeout(10);}
  const frames=[initial,await second];await page.waitForTimeout(Math.max(0,450-(Date.now()-start)));frames.push(await sample('450밀리초'));proof.modalFrames.push({name,detachedAt,frames});
  assert(detachedAt!==null&&detachedAt<=400,name+'는 400밀리초 이내에 네이티브 화면을 분리해야 합니다.');assert.equal(frames[1].attached,0,name+'는 두 프레임 뒤 네이티브 화면을 가려야 합니다.');assert.equal(frames[2].attached,0);
 }
 try{
  await writeLauncher();
  const store=new Store(profile);await store.load();await store.saveSettings({codexPath:path.join(__dirname,'backend-fake-codex.cjs')});await launch();assert.equal((await page.evaluate(()=>window.flowrium.connectionStatus())).accountPlan,'plus');await open();
  assert.equal(await native('document.querySelector("h1").textContent'),'Dots 모의 공식 화면');assert.deepEqual(await native('({node:typeof require,bridge:typeof window.flowrium,preload:typeof process})'),{node:'undefined',bridge:'undefined',preload:'undefined'});await waitForAttached(1);
  const command=page.getByRole('dialog',{name:'프로젝트와 화면 찾기',exact:true});
  for(let attempt=0;attempt<2&&!await command.isVisible();attempt++){
   await focusHost();
   await app.evaluate(({webContents})=>{
    const official=webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots');
    const modifiers=[process.platform==='darwin'?'meta':'control'];
    official.focus();
    official.sendInputEvent({type:'keyDown',keyCode:'K',modifiers});
    official.sendInputEvent({type:'keyUp',keyCode:'K',modifiers});
   });
   await command.waitFor({timeout:1200}).catch(()=>{});
  }
  await expect(command).toBeVisible();await checkDialogPosition(command);
  await page.keyboard.press('Escape');
  await expect(command).toBeHidden();await waitForAttached(1);
  proof.commandShortcutReturnsToDots=true;
  await page.locator('.dots-caption').waitFor();assert.equal((await state()).loginReady,false);await native('document.getElementById("login-control").remove()');await waitForDots({loginReady:true});await page.locator('.dots-caption').waitFor({state:'detached'});proof.loggedInGuideAutomaticallyHidden=true;
  const noticeKey=(await state()).noticeKey;assert.equal(await page.evaluate(key=>localStorage.getItem('flowrium.dots.intro.v1:'+key),noticeKey),'seen');
  const embeddedZoom=await app.evaluate(({webContents})=>webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots').getZoomFactor());assert.equal(embeddedZoom,.9);proof.embeddedZoom=embeddedZoom;
  const marker='preserved-'+Date.now();await native('document.cookie='+JSON.stringify('dots_fixture='+marker+'; path=/; SameSite=Lax; Secure'));
  const beforeDetached=await app.evaluate(({webContents})=>webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots').id);
  // A native dialog can detach the screen without changing the DOM bounds.
  await focusHost();await waitForDots({visible:true,suspended:false});
  await page.evaluate(()=>window.flowrium.hideDotsView());
  await waitForDots({visible:true,suspended:false});await waitForAttached(1);
  assert.equal(await app.evaluate(({webContents})=>webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots').id),beforeDetached);
  // The bell opens next to the dock in the desktop layout. It must not detach the web view.
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,900));
  await waitForDots({visible:true,suspended:false});
  await page.locator('.header-decisions').click();
  const notifications=page.getByRole('region',{name:'알림',exact:true});
  await notifications.waitFor();
  assert(await notifications.evaluate(panel=>panel.getBoundingClientRect().right<=document.querySelector('.dots-native-host').getBoundingClientRect().left));
  await waitForDots({visible:true});await waitForAttached(1);
  await notifications.getByRole('button',{name:'알림 닫기',exact:true}).click();await notifications.waitFor({state:'detached'});
  await waitForAttached(1);proof.adjacentNotificationsPreserveDots=true;
  // A successful HTTP navigation can still produce an empty native surface.
  await focusHost();
  await app.evaluate(async({webContents})=>{
   const official=webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots');
   await official.loadURL('https://chatgpt.com/dots/blank');
  });
  await expect.poll(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isFocused())).toBe(true);
  await waitForDots({recovery:'blank'});
  await page.getByText('Dots 화면에 내용이 표시되지 않았습니다.',{exact:true}).waitFor();
  await waitForAttached(0);
  await page.getByRole('button',{name:'Dots 다시 열기',exact:true}).click();
  await waitForNative();await waitForAttached(1);
  assert((await native('document.cookie')).includes(marker));proof.blankScreenRecovery=true;
  const dotsNotices=()=>page.evaluate(async()=> (await window.flowrium.workflowState()).notifications.filter(n=>n.kind==='dots'));
  const bell=page.getByRole('button',{name:'Dots 알림 받기',exact:true});
  await expect(bell).toHaveAttribute('aria-pressed','false');
  assert.notEqual(await native('Notification.permission'),'granted');
  await native('new Notification("꺼진 상태의 합성 알림")');
  assert.equal((await dotsNotices()).length,0);
  await bell.click();await expect(bell).toHaveAttribute('aria-pressed','true');
  assert.equal(await native('Notification.permission'),'granted');
  await native('Notification.requestPermission()');assert.equal((await dotsNotices()).length,0);
  await native('document.body.append(Object.assign(document.createElement("p"),{role:"alert",textContent:"일반 화면 알림"}))');
  assert.equal((await dotsNotices()).length,0);
  const sendNotice='new Notification("공식 화면의 합성 알림",{tag:"fixture",body:"비공개 합성 본문"})';
  await native(sendNotice+';'+sendNotice+';true');
  await expect.poll(async()=>(await dotsNotices()).length,{timeout:6000}).toBe(1);
  const recorded=(await dotsNotices())[0];assert(!JSON.stringify(recorded).includes('비공개 합성 본문'));assert(!JSON.stringify(recorded).includes('공식 화면의 합성 알림'));
  await page.getByRole('button',{name:'개인 비서 열기',exact:true}).first().waitFor({timeout:9000});
  await page.locator('.dock-scope-tabs').getByRole('button',{name:'일반',exact:true}).click();
  await native('new Notification("다른 탭에서 보낸 알림",{tag:"background"});true');
  await expect.poll(async()=>(await dotsNotices()).length).toBe(2);
  await page.getByRole('button',{name:'개인 비서 열기',exact:true}).first().click();
  await waitForDots({visible:true});await waitForAttached(1);
  const workerResult=await native(`(async()=>{
    await navigator.serviceWorker.register('/dots-test-worker.js');
    const registration=await navigator.serviceWorker.ready;
    try{await registration.showNotification('예약 합성 알림',{tag:'worker-test'});return 'posted';}
    catch(error){return error.name;}
  })()`);
  if(workerResult==='posted')await expect.poll(async()=>(await dotsNotices()).length).toBe(3);
  else assert.equal((await dotsNotices()).length,2);
  proof.registrationNotification=workerResult;
  await bell.click();await expect(bell).toHaveAttribute('aria-pressed','false');
  assert.notEqual(await native('Notification.permission'),'granted');
  proof.webNotification={origin:'내장 Dots 합성 문서',permission:'사용자 선택 반영',notifications:2,foregroundAndBackground:true,contentRetained:false};
  await page.getByRole('button',{name:'Dots 로그인 도움말',exact:true}).click();await page.locator('.dots-caption').waitFor();await page.getByRole('button',{name:'확인했어요',exact:true}).click();
  const beforeFocus=await app.evaluate(({webContents})=>webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots').id);
  await app.evaluate(({BrowserWindow})=>{
    const host=BrowserWindow.getAllWindows()[0],other=new BrowserWindow({show:true,width:360,height:240});
    globalThis.focusFixture={host,other};other.focus();
  });
  await expect.poll(()=>app.evaluate(()=>globalThis.focusFixture.other.isFocused())).toBe(true);
  await waitForDots({visible:true,suspended:false});
  await waitForAttached(1);
  const background=await page.evaluate(()=>{
    const {x,y,width,height}=document.querySelector('.dots-native-host').getBoundingClientRect();
    return window.flowrium.showDotsView({x,y,width,height});
  });
  assert.equal(background.visible,true);assert.equal(background.error,undefined);
  await app.evaluate(()=>{const {host,other}=globalThis.focusFixture;other.destroy();host.focus();});
  await waitForDots({visible:true,suspended:false});await waitForAttached(1);
  assert.equal(await page.locator('.dots-error').count(),0);
  assert.equal(await app.evaluate(({webContents})=>webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots').id),beforeFocus);
  await app.evaluate(({},entry)=>{
    const require=process.getBuiltinModule('module').createRequire(entry);
    const {CodexTransfer}=require('./electron/codex-transfer.cjs');
    const isBusy=CodexTransfer.prototype.isBusy;
    CodexTransfer.prototype.isBusy=()=>true;
    globalThis.finishDotsImportFixture=()=>{CodexTransfer.prototype.isBusy=isBusy;};
  },path.join(root,'package.json'));
  try{
    const importing=await page.evaluate(()=>{
      const {x,y,width,height}=document.querySelector('.dots-native-host').getBoundingClientRect();
      return window.flowrium.showDotsView({x,y,width,height});
    });
    assert.equal(importing.visible,true);assert.equal(importing.error,undefined);
    await waitForDots({visible:true,suspended:false});await waitForAttached(1);
    assert.equal(await page.locator('.dots-error').count(),0);
  }finally{await app.evaluate(()=>globalThis.finishDotsImportFixture());}
  await app.evaluate(({BrowserWindow})=>{
    const host=BrowserWindow.getAllWindows()[0];
    host.webContents.send('flowrium:event',{type:'status',status:'disconnected',text:'합성 대화 연결 재시도'});
  });
  await waitForDots({visible:true});await waitForAttached(1);
  assert.equal(await page.locator('.dots-native-host').count(),1);
  assert.equal(await app.evaluate(({webContents})=>webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots').id),beforeFocus);
  await page.evaluate(()=>window.flowrium.connect());
  proof.focusAndCodexTransferKeepView=true;
  await app.evaluate(({powerMonitor})=>powerMonitor.emit('lock-screen'));
  await waitForDots({available:false,visible:false});await waitForAttached(0);
  await app.evaluate(({powerMonitor})=>powerMonitor.emit('unlock-screen'));
  await waitForDots({visible:true});await waitForAttached(1);
  assert.equal(await app.evaluate(({webContents})=>webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots').id),beforeFocus);
  proof.visibleOsLockRestoresSameView=true;
  assert((await native('document.cookie')).includes(marker));proof.restoredAfterWindowSwitch=true;
  for(const input of [{x:-1,y:0,width:200,height:200},{x:0,y:0,width:99999,height:200},{x:0,y:0,width:200,height:200,extra:'bad'}])assert.equal(await page.evaluate(async bounds=>{try{await window.flowrium.showDotsView(bounds);return false}catch{return true}},input),true);
  await native('document.getElementById("external").click()');await page.getByText('example.com에서 외부 페이지를 열려고 합니다.',{exact:true}).waitFor();assert.equal(await app.evaluate(()=>globalThis.dotsExternal),undefined);await page.getByRole('button',{name:'외부 브라우저에서 열기',exact:true}).click();await expect.poll(()=>app.evaluate(()=>globalThis.dotsExternal),{timeout:10000}).toBe('https://example.com/dots-fixture');assert.equal(await native('document.querySelector("h1").textContent'),'Dots 모의 공식 화면');
  // Only a surface sharing the host's rectangle may detach the view.
  const dialogStart=await page.evaluate(()=>{
   const start=Date.now(),dialog=document.createElement('div');dialog.id='dots-test-dialog';dialog.setAttribute('role','dialog');
   dialog.style.cssText='position:fixed;left:104px;top:120px;width:200px;height:160px;z-index:99999;background:white';
   dialog.innerHTML='<input aria-label="합성 모달 입력">';document.body.append(dialog);dialog.querySelector('input').focus();return start;
  });
  await page.waitForFunction(start=>Date.now()-start>300,dialogStart);await waitForAttached(1);
  const overlapStart=await page.evaluate(()=>{
   const bounds=document.querySelector('.dots-native-host').getBoundingClientRect(),style=document.getElementById('dots-test-dialog').style;
   style.left=bounds.left+12+'px';style.top=bounds.top+12+'px';return Date.now();
  });
  await modalDetached('겹치는 대화 상자',overlapStart);await waitForDots({visible:false});await page.evaluate(()=>document.getElementById('dots-test-dialog').remove());await waitForDots({visible:true});await waitForAttached(1);
  const menuStart=await page.evaluate(()=>{
   const bounds=document.querySelector('.dots-native-host').getBoundingClientRect(),menu=document.createElement('div');menu.className='flow-context-menu';menu.id='dots-test-menu';
   menu.style.cssText=`position:fixed;width:180px;height:120px;left:${bounds.left+12}px;top:${bounds.top+12}px;background:white;z-index:99999`;
   document.body.append(menu);return Date.now();
  });
  await modalDetached('겹치는 메뉴',menuStart);await waitForDots({visible:false});await page.evaluate(()=>document.getElementById('dots-test-menu').remove());await waitForDots({visible:true});
  await page.locator('.settings-button').click();
  const settings=page.getByRole('dialog',{name:'설정',exact:true});
  await settings.waitFor();await checkDialogPosition(settings);
  for(let i=0;i<8;i++){await page.keyboard.press('Tab');assert(await page.evaluate(()=>!!document.activeElement?.closest('[role="dialog"]')));}
  await settings.getByRole('button',{name:'설정 닫기',exact:true}).click();await waitForDots({visible:true});assert((await native('document.cookie')).includes(marker));
  await page.locator('.dock-scope-tabs').getByRole('button',{name:'일반',exact:true}).click();await waitForDots({visible:false});await waitForAttached(0);await open();assert((await native('document.cookie')).includes(marker));assert.equal(await page.locator('.dots-caption').count(),0);proof.introAcknowledgementPersists=true;
  const localId=await page.evaluate(()=>window.flowrium.openGeneralAssistant().then(s=>s.id));
  const initialSessions=await page.evaluate(()=>window.flowrium.bootstrap().then(s=>s.sessions.length));
  // A signed-in workspace may land on the ordinary ChatGPT homepage.
  await app.evaluate(async({webContents})=>{
   const official=webContents.getAllWebContents().find(w=>w.getURL()==='https://chatgpt.com/dots');
   await official.loadURL('https://chatgpt.com/');
  });
  await waitForDots({loginReady:false,loading:false});
  await page.getByRole('button',{name:'Flowrium 기본 비서 열기'}).click();
  await expect(page.locator('.conversation-dock .session-heading h2')).toHaveText('개인 비서');
  const restored=await page.evaluate(()=>window.flowrium.bootstrap().then(s=>({count:s.sessions.length,assistant:s.sessions.find(row=>row.generalAssistant)?.id})));
  assert.deepEqual(restored,{count:initialSessions,assistant:localId});
  await page.locator('.dock-scope-tabs').getByRole('button',{name:'개인 비서 보기',exact:true}).click();
  await waitForDots({visible:true});
  await page.getByRole('button',{name:'Dots 새로고침',exact:true}).click();await waitForNative();
  assert((await native('document.cookie')).includes(marker));proof.localFallbackAndDotsRetry=true;
  await open();await bell.click();await expect(bell).toHaveAttribute('aria-pressed','true');
  await page.locator('.dock-scope-tabs').getByRole('button',{name:'일반',exact:true}).click();
  await app.close();app=null;await launch();
  await waitForNative();await waitForAttached(0);
  assert.equal((await state()).visible,false);
  const previousNotices=(await dotsNotices()).length;
  await native('new Notification("재시작 후 숨은 화면에서 보낸 알림",{tag:"restart"});true');
  await expect.poll(async()=>(await dotsNotices()).length).toBe(previousNotices+1);
  proof.backgroundAfterRestart=true;
  await app.evaluate(({powerMonitor})=>powerMonitor.emit('lock-screen'));
  assert.notEqual(await native('Notification.permission'),'granted');
  await native('new Notification("기기 잠금 중 차단",{tag:"os-locked"});true');
  await app.evaluate(({powerMonitor})=>powerMonitor.emit('unlock-screen'));
  assert.equal((await dotsNotices()).length,previousNotices+1);
  await page.evaluate(()=>window.flowrium.setSecurityPin('','7812'));await page.evaluate(()=>window.flowrium.lockSecurity());assert.equal(await page.evaluate(()=>window.flowrium.securityState().then(s=>s.locked)),true);await waitForAttached(0);
  assert.notEqual(await native('Notification.permission'),'granted');
  await native('new Notification("잠금 중 차단",{tag:"locked"});true');
  await page.evaluate(()=>window.flowrium.unlockSecurity('7812'));assert.equal((await dotsNotices()).length,previousNotices+1);
  proof.passed=true;console.log('Dots 실제 WebContentsView 모의 공식 화면 / 독립 파티션·Node/앱 다리 없음 / 경계 검증 / 외부 이동 명시 요청 / 대화상자·메뉴·설정 포커스 잠금 / 탭 이동·쿠키 유지 / 화면 잠금 통과');
 }finally{await fs.writeFile(path.join(qa,'dots-view-result.json'),JSON.stringify(proof,null,2));if(app)await app.close().catch(()=>{});await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
}
main().catch(e=>{console.error(e);process.exitCode=1});
