const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {_electron}=require('playwright'),{Store}=require('../electron/store.cjs');
const {editorValue,openConversation,leaveConversation,composer,selectExistingProjectFolder}=require('./shell-test-helpers.cjs');
async function main(){
 const base=path.resolve(__dirname,'../.flowrium-tmp/qa-261115_03');await fs.mkdir(base,{recursive:true});const temporary=await fs.mkdtemp(path.join(base,'trash-screen-')),profile=path.join(temporary,'profile');let app,page,passed=false;
  async function closeApp(){let child;try{child=app.process();}catch{return;}if(child.exitCode!==null||child.signalCode)return;let timer;try{await app.evaluate(()=>{globalThis.stopProbe=true;});await Promise.race([app.close(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('정상 앱 종료가 15초 안에 완료되지 않았습니다.')),15000);})]);}catch(error){console.error('종료 진단',await fs.readFile(path.join(temporary,'shutdown.log'),'utf8').catch(()=>''));child.kill('SIGKILL');throw error;}finally{clearTimeout(timer);}}
 try{
  const store=new Store(profile);await store.load();const first=path.join(temporary,'삭제 복원 프로젝트'),second=path.join(temporary,'유지할 프로젝트');await fs.mkdir(first);await fs.mkdir(second);await fs.writeFile(path.join(first,'원본.txt'),'원래 작업 파일');const a=await store.addProject(first),b=await store.addProject(second),conversation=await store.createSession(a.id,{title:'합성 삭제 대화'}),kept=await store.createSession(b.id,{title:'유지할 우측 대화'});await store.saveSettings({codexPath:path.join(__dirname,'backend-fake-codex.cjs')});
  const probe=path.join(temporary,'startup-probe.cjs');await fs.writeFile(probe,`const {app,dialog,ipcMain}=require('electron'),fs=require('node:fs');const output=${JSON.stringify(path.join(temporary,'shutdown.log'))};const transfer=require(${JSON.stringify(require.resolve('../electron/codex-transfer.cjs'))}).CodexTransfer;const captureContext=transfer.prototype.context;transfer.prototype.context=function(){globalThis.testTransfer=this;transfer.prototype.context=captureContext;return captureContext.call(this);};const log=value=>fs.appendFileSync(output,JSON.stringify({at:Date.now(),pid:process.pid,...value})+'\\n');log({stage:'probe-loaded'});const handle=ipcMain.handle.bind(ipcMain);ipcMain.handle=(name,listener)=>handle(name,async(...args)=>{const traced=['flowrium:readAccountUsage','flowrium:connect','flowrium:readDrafts','flowrium:writeDrafts'].includes(name);if(traced)log({stage:'ipc-start',name});try{return await listener(...args);}finally{if(traced)log({stage:'ipc-done',name});}});dialog.showErrorBox=(title,message)=>log({stage:'startup-error',title,message});const native=Promise.allSettled;Promise.allSettled=function(values){const items=[...values];if(globalThis.stopProbe&&[10,11].includes(items.length)){log({stage:'shutdown-start',count:items.length});return native.call(this,items.map((value,index)=>Promise.resolve(value).then(result=>{log({stage:'shutdown-done',index});return result;},error=>{log({stage:'shutdown-error',index,error:String(error)});throw error;}))).then(result=>{log({stage:'shutdown-all-done'});return result;});}return native.call(this,items);};app.on('before-quit',()=>{globalThis.stopProbe=true;log({stage:'before-quit'});});app.on('will-quit',()=>log({stage:'will-quit'}));`);
  const env={...process.env,FLOWRIUM_USER_DATA:profile,CODEX_HOME:path.join(temporary,'codex')};delete env.ELECTRON_RUN_AS_NODE;delete env.ELECTRON_RENDERER_URL;

  async function launch(){app=await _electron.launch({args:['-r',probe,path.resolve(__dirname,'..')],env,timeout:45000});page=await app.firstWindow();await page.setViewportSize({width:1440,height:1000});await page.bringToFront();page.setDefaultTimeout(16000);await page.locator('.workspace-side').waitFor();await page.waitForFunction(()=>!document.querySelector('.loading-page'));}
  const button=name=>page.getByRole('button',{name,exact:true}),snapshot=()=>page.evaluate(()=>window.flowrium.bootstrap());
  async function until(check){for(let i=0;i<150;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('삭제·복원 화면 상태 대기 시간 초과');}
  async function projectMenu(name){await page.locator('.workspace-side').hover();const project=page.locator('.workspace-side .side-project').getByText(name,{exact:true});await project.click({button:'right'});await page.getByRole('menu',{name:'항목 메뉴'}).waitFor();}
  async function openTrash(){await projectMenu(b.name);await page.getByRole('menuitem',{name:'휴지통 열기',exact:true}).click();await page.getByRole('dialog',{name:'휴지통',exact:true}).waitFor();}
  async function closeTrash(){await button('휴지통 닫기').click();await page.getByRole('dialog',{name:'휴지통',exact:true}).waitFor({state:'hidden'});}
  await launch();console.log('합성 앱 시작');
  await page.evaluate(()=>window.flowrium.codexTransferAction({action:'receipts'}));
  await app.evaluate(({dialog},folder)=>{
    const runtime=globalThis.testTransfer;
    const end=runtime.beginRefresh(),picker=dialog.showOpenDialog;
    globalThis.probePickCount=0;
    runtime.busy=true;
    dialog.showOpenDialog=async()=>{globalThis.probePickCount++;return {canceled:false,filePaths:[folder]};};
    globalThis.releaseProbeRefresh=()=>{runtime.busy=false;end();dialog.showOpenDialog=picker;};
  },b.path);
  try{
    await button('프로젝트 추가').click();
    const create=await selectExistingProjectFolder(page);
    await until(()=>app.evaluate(()=>globalThis.probePickCount===1));
    await create.click();
    await until(()=>app.evaluate(()=>globalThis.testTransfer.options.foregroundBusy()));
  }finally{await app.evaluate(()=>globalThis.releaseProbeRefresh());}
  await until(()=>app.evaluate(()=>!globalThis.testTransfer.options.foregroundBusy()));
  assert.equal((await snapshot()).projects.filter(p=>p.id===b.id).length,1);
  console.log('동기화 중 기존 폴더 연결 버튼 / 즉시 선택창 / 저장 차례 후 한 번만 연결');
  await openConversation(page,kept.title);await composer(page).fill('옆에서 보존할 미전송 초안');
  // The backend of the isolated profile changes first, as it does for a
  // remote deletion. Only the real main-to-renderer event can update this window.
  async function catalogEvent(event){
    await app.evaluate(({BrowserWindow},payload)=>BrowserWindow.getAllWindows()[0].webContents.send('flowrium:event',payload),event);
  }
  const removedProject=await page.evaluate(async id=>{
    const plan=await window.flowrium.trashAction({action:'preview',kind:'project',id});
    return window.flowrium.trashAction({action:'delete',token:plan.token,native:'keep'});
  },a.id);
  const projectLabel=page.locator('.workspace-side .side-project').getByText(a.name,{exact:true});
  await catalogEvent({type:'sessionList',projectsChanged:true,removedSessionIds:[conversation.id]});
  await projectLabel.waitFor({state:'detached'});
  assert.equal(await editorValue(composer(page)),'옆에서 보존할 미전송 초안');
  await page.evaluate(id=>window.flowrium.trashAction({action:'restore',id}),removedProject.entry.id);
  await catalogEvent({type:'sessionList',projectsChanged:true,restoredProjectIds:[a.id]});
  await projectLabel.waitFor({state:'attached'});
  await page.locator('.conversation-dock').getByRole('heading',{name:kept.title,exact:true}).waitFor();
  assert.equal(await editorValue(composer(page)),'옆에서 보존할 미전송 초안');
  console.log('외부 삭제·복원 이벤트의 프로젝트 목록 즉시 반영 / 우측 선택과 초안 보존');
  await projectMenu(a.name);await page.keyboard.press('ArrowDown');assert.equal(await page.getByRole('menuitem',{name:'카테고리 관리',exact:true}).evaluate(node=>node===document.activeElement),true);await page.keyboard.press('ArrowDown');assert.equal(await page.getByRole('menuitem',{name:'프로젝트 삭제…',exact:true}).evaluate(node=>node===document.activeElement),true);await page.keyboard.press('Escape');await page.getByRole('menu',{name:'항목 메뉴'}).waitFor({state:'hidden'});assert.equal((await snapshot()).projects.length,2);
  await projectMenu(a.name);await page.getByRole('menuitem',{name:'프로젝트 삭제…',exact:true}).click();let deletion=page.getByRole('dialog',{name:'삭제 범위 확인',exact:true});await deletion.getByRole('radio',{name:/Flowrium 항목만 휴지통/}).waitFor();assert.equal(await deletion.getByRole('radio',{name:/Flowrium 항목만 휴지통/}).isChecked(),true);await deletion.getByRole('button',{name:'휴지통으로 이동',exact:true}).click();await deletion.waitFor({state:'hidden'});await until(async()=>!(await snapshot()).projects.some(p=>p.id===a.id));
  assert.equal(await editorValue(composer(page)),'옆에서 보존할 미전송 초안');await page.locator('.conversation-dock').getByRole('heading',{name:kept.title,exact:true}).waitFor();assert.equal(await fs.readFile(path.join(first,'원본.txt'),'utf8'),'원래 작업 파일');
  await openTrash();let row=page.locator('.trash-entry-list article').filter({hasText:a.name});await row.getByRole('button',{name:'복원',exact:true}).click();await until(async()=>(await snapshot()).projects.some(p=>p.id===a.id));await closeTrash();assert.equal(await editorValue(composer(page)),'옆에서 보존할 미전송 초안');
  const chatDeletion=()=>page.getByRole('dialog',{name:'정말로 삭제하시겠어요?',exact:true});
  async function openChatDeletionFromList(){await page.getByRole('combobox',{name:'대화함 프로젝트 선택',exact:true}).click();await page.getByRole('listbox',{name:'대화함 프로젝트 선택',exact:true}).getByRole('option').filter({hasText:a.name}).click();await page.locator('.dock-session').filter({has:page.getByText(conversation.title,{exact:true})}).click({button:'right'});await page.getByRole('menuitem',{name:'대화 삭제…',exact:true}).click();}
  console.log('프로젝트 삭제·복원과 우측 초안 보존 확인');await openConversation(page,conversation.title);await composer(page).fill('복원 후 돌아올 초안');await leaveConversation(page);await openChatDeletionFromList();
  await chatDeletion().getByRole('heading',{name:'정말로 삭제하시겠어요?',exact:true}).waitFor();
  assert.equal(await chatDeletion().getByRole('textbox').count(),0);
  await chatDeletion().getByRole('button',{name:'삭제',exact:true}).click();await chatDeletion().waitFor({state:'hidden'});await until(async()=>!(await snapshot()).sessions.some(s=>s.id===conversation.id));
  await openTrash();row=page.locator('.trash-entry-list article').filter({hasText:conversation.title});await row.getByRole('button',{name:'복원',exact:true}).click();await until(async()=>(await snapshot()).sessions.some(s=>s.id===conversation.id));await closeTrash();await openConversation(page,conversation.title);assert.equal(await editorValue(composer(page)),'복원 후 돌아올 초안');
  await button('대화 관리').click();await page.getByRole('dialog',{name:'대화 관리',exact:true}).getByRole('button',{name:'대화 삭제',exact:true}).click();await chatDeletion().waitFor();
  const cancel=chatDeletion().getByRole('button',{name:'취소',exact:true});
  await until(()=>cancel.evaluate(node=>node===document.activeElement));
  await page.keyboard.press('Enter');await chatDeletion().waitFor({state:'hidden'});
  assert((await snapshot()).sessions.some(s=>s.id===conversation.id));assert.equal(await editorValue(composer(page)),'복원 후 돌아올 초안');
  console.log('대화 복원과 관리 창 확인 / 첫 앱 정상 종료 시작');await closeApp();app=null;console.log('첫 앱 정상 종료 완료');await launch();await openConversation(page,conversation.title);assert.equal(await editorValue(composer(page)),'복원 후 돌아올 초안');assert.equal((await page.evaluate(()=>window.flowrium.trashAction({action:'list'}))).length,0);
  // 아래 원본 처리 UI는 합성 IPC로만 검사한다. 실제 Codex 대화를 삭제하거나 보관하지 않는다.
  await app.evaluate(({ipcMain},target)=>{globalThis.trashUiCalls=[];ipcMain.removeHandler('flowrium:trashAction');ipcMain.handle('flowrium:trashAction',(_,input)=>{globalThis.trashUiCalls.push(input);if(input.action==='preview')return{token:'합성 확인',kind:'session',id:target.id,title:target.title,projectName:'합성 프로젝트',conversations:1,notice:'합성 삭제 확인',native:{available:true,roots:[{id:'synthetic-root',title:'합성 원래 대화',archived:false,active:false}],descendants:[{id:'synthetic-child',title:'합성 하위 작업 대화',parentId:'synthetic-root',archived:false,active:false}],notice:'합성 원본과 하위 작업의 영구 삭제는 되돌릴 수 없습니다.'}};if(input.action==='delete')return{entry:{id:'synthetic-trash',kind:'session',title:target.title,projectName:'합성 프로젝트',deletedAt:new Date().toISOString(),native:input.native,nativeStatus:'completed'},notice:'합성 원본 삭제 확인'};return[];});},conversation);
  await leaveConversation(page);await openChatDeletionFromList();await chatDeletion().getByRole('radio',{name:/원래 Codex 대화도 보관/}).waitFor();
  assert.equal(await chatDeletion().getByRole('radio',{name:/원래 Codex 대화도 보관/}).isChecked(),true);
  await chatDeletion().getByRole('radio',{name:/원래 Codex 대화도 영구 삭제/}).check();
  await chatDeletion().locator('.delete-impact li').filter({hasText:'합성 하위 작업 대화'}).waitFor();
  assert.equal(await chatDeletion().getByRole('textbox').count(),0);
  assert.equal(await chatDeletion().getByRole('checkbox').count(),0);
  await chatDeletion().getByText('원래 Codex 대화와 위 하위 작업 대화가 영구 삭제됩니다.',{exact:false}).waitFor();
  assert.equal(await app.evaluate(()=>globalThis.trashUiCalls.filter(input=>input.action==='delete').length),0);
  await chatDeletion().getByRole('button',{name:'원래 대화 영구 삭제',exact:true}).click();await chatDeletion().waitFor({state:'hidden'});
  const mutations=await app.evaluate(()=>globalThis.trashUiCalls.filter(input=>input.action==='delete'));
  assert.equal(mutations.length,1);assert.equal(mutations[0].native,'delete');assert.equal(mutations[0].confirmTitle,conversation.title);assert.equal(await fs.readFile(path.join(first,'원본.txt'),'utf8'),'원래 작업 파일');
  passed=true;console.log('실제 앱 우클릭 메뉴 / 키보드·취소 / 우측 대화·초안 유지 / 프로젝트 연결 삭제·복원과 원본 보존 / 대화 휴지통·초안·재시작 복원 / 대화 관리 삭제 / 합성 원본·하위 작업 영향과 영구 삭제 확인 통과');
 }catch(error){console.error('원래 검사 오류',error.stack||error);console.error('시작·종료 기록',await fs.readFile(path.join(temporary,'shutdown.log'),'utf8').catch(()=>''));if(page&&!page.isClosed())console.error('삭제 화면 진단',await Promise.race([page.locator('body').innerText().catch(()=>''),new Promise(resolve=>setTimeout(()=>resolve('화면 응답 지연'),2000))]));throw error;}finally{if(app)await closeApp();const trace=await fs.readFile(path.join(temporary,'shutdown.log'),'utf8').catch(()=>'');if(trace){await fs.writeFile(path.join(base,passed?'trash-shutdown-final.jsonl':'trash-shutdown-error.jsonl'),trace);if(passed){const rows=trace.trim().split('\n').map(line=>JSON.parse(line));const starts=rows.filter(row=>row.stage==='shutdown-start');assert.equal(starts.length,2);for(const start of starts){assert.equal(new Set(rows.filter(row=>row.pid===start.pid&&row.stage==='shutdown-done').map(row=>row.index)).size,start.count);assert(rows.some(row=>row.pid===start.pid&&row.stage==='shutdown-all-done'));assert(rows.some(row=>row.pid===start.pid&&row.stage==='will-quit'));}}}await fs.rm(temporary,{recursive:true,force:true,maxRetries:5,retryDelay:150});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
