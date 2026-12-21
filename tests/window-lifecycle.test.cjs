const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const source=fs.readFileSync(path.join(__dirname,'../electron/main.cjs'),'utf8');
function fixture({diagnostics=false,reentrant=false}={}){
 const windows=[],logs=[],scheduled=[],app=new EventEmitter();let ready=false;
 Object.assign(app,{setName(){},quitCalls:0,quit(){this.quitCalls++},isPackaged:false,isReady:()=>ready,requestSingleInstanceLock:()=>true,whenReady:()=>new Promise(()=>{})});
 class Window extends EventEmitter{
  static getAllWindows(){return windows.filter(row=>!row.destroyed)}
  constructor(options){super();this.options=options;this.destroyed=false;this.visible=true;this.minimized=false;this.focuses=0;this.enabled=true;let zoom=options.webPreferences.zoomFactor;this.webContents=Object.assign(new EventEmitter(),{isDestroyed:()=>this.destroyed,getZoomFactor:()=>zoom,setZoomFactor:value=>zoom=value,session:{setPermissionRequestHandler(){},setPermissionCheckHandler(){}},setWindowOpenHandler(){}});windows.push(this);if(reentrant)app.emit('activate');}
  isDestroyed(){return this.destroyed}isMinimized(){return this.minimized}restore(){this.minimized=false}show(){this.visible=true}focus(){this.focuses++}setEnabled(value){this.enabled=value}setTitle(){}loadURL(){return Promise.resolve()}close(){this.destroyed=true;this.emit('closed')}
 }
 const modules={electron:{app,BrowserWindow:Window,ipcMain:{handle(){},on(){}},nativeImage:{createFromPath:file=>({file,isEmpty:()=>false})}},'./store.cjs':{},'./controller.cjs':{},'./errors.cjs':{},'./version.cjs':{},'./updater.cjs':{},'./workbench.cjs':{},'./desktop-zoom.cjs':require('../electron/desktop-zoom.cjs')};
 const context=vm.createContext({require:name=>name==='node:fs'?{writeSync:(_,value)=>logs.push(value)}:Object.hasOwn(modules,name)?modules[name]:require(name),process:{env:diagnostics?{FLOWRIUM_LIFECYCLE_DIAGNOSTICS:'1'}:{},platform:'darwin'},__dirname:path.join(__dirname,'../electron'),setImmediate:callback=>scheduled.push(callback)});
 vm.runInContext(source+`\nsecurity={state:()=>({hasPin:false})};drafts={beginMigration(){}};globalThis.probe={ensure:ensureWindow,complete(){launchComplete=true},quit(){quitting=true},pending:()=>windowRequestPending,current:()=>window,prepareQuit(shutdown,flush,draftQueue,settingsQueue,appearanceQueue){controller={shutdown,store:{settingsQueue,codexAppearance:{queue:appearanceQueue}}};teamRuntime={flush};drafts.queue=draftQueue},prepareInvocation(transfer,guard){codexTransfer=transfer;security.guard=guard},invoke:invokeRegistered};`,context,{filename:'main-lifecycle-fixture.cjs'});
 return{app,windows,logs,scheduled,api:context.probe,ready:()=>ready=true};
}
test('준비와 초기 등록이 끝나기 전 창 요청은 대기하고 완료 후 하나만 만든다',()=>{
 const f=fixture();assert.equal(f.api.ensure(),null);assert.equal(f.api.pending(),true);f.ready();f.app.emit('second-instance');assert.equal(f.windows.length,0);f.api.complete();f.api.ensure();assert.equal(f.windows.length,1);assert.equal(f.api.pending(),false);
});
test('창 생성 중 재진입과 반복 실행은 기존 창만 복원한다',()=>{
 const f=fixture({reentrant:true});f.ready();f.api.complete();f.api.ensure();assert.equal(f.windows.length,1);const first=f.api.current();first.minimized=true;first.visible=false;for(let i=0;i<3;i++)f.app.emit('second-instance');assert.equal(f.windows.length,1);assert.equal(first.minimized,false);assert.equal(first.visible,true);assert.equal(first.focuses,4);
});
test('마지막 창을 닫은 뒤 두 번째 실행과 활성화는 창을 다시 하나만 만든다',()=>{
 const f=fixture();f.ready();f.api.complete();f.api.ensure();f.api.current().close();assert.equal(f.api.current(),null);f.app.emit('second-instance');f.app.emit('activate');assert.equal(f.windows.length,2);assert.equal(f.windows.filter(row=>!row.destroyed).length,1);
});
test('종료를 시작한 뒤 활성화와 두 번째 실행은 새 창을 만들지 않는다',()=>{
 const f=fixture();f.ready();f.api.complete();f.api.ensure();f.api.current().close();f.api.quit();f.app.emit('activate');f.app.emit('second-instance');assert.equal(f.api.ensure(),null);assert.equal(f.windows.length,1);
});
test('선택 진단은 기본으로 꺼져 있고 단계와 창 상태만 출력한다',()=>{
 const off=fixture();off.ready();off.api.complete();off.api.ensure();assert.deepEqual(off.logs,[]);
 const on=fixture({diagnostics:true});on.api.ensure();on.ready();on.api.complete();on.api.ensure();const allowed=['creatingWindow','launchComplete','phase','quitting','ready','windowRequestPending','windows'].sort();assert(on.logs.length>0);for(const line of on.logs){assert(line.startsWith('[FlowriumLifecycle] '));const value=JSON.parse(line.slice('[FlowriumLifecycle] '.length));assert.deepEqual(Object.keys(value).sort(),allowed);assert.equal(typeof value.phase,'string');assert.equal(typeof value.windows,'number');for(const key of allowed.filter(key=>!['phase','windows'].includes(key)))assert.equal(typeof value[key],'boolean');}
});

test('정리·팀·초안·설정·채팅 외형 저장을 기다린 뒤 다음 이벤트 차례에서 정상 종료한다',async()=>{
 const f=fixture();f.ready();f.api.complete();f.api.ensure();const window=f.api.current();let finishServices,finishTeams,finishDrafts,finishSettings,finishAppearance,prevented=false;
 const services=new Promise(resolve=>finishServices=resolve),teams=new Promise(resolve=>finishTeams=resolve),drafts=new Promise(resolve=>finishDrafts=resolve),settings=new Promise(resolve=>finishSettings=resolve),appearance=new Promise(resolve=>finishAppearance=resolve),tick=()=>new Promise(resolve=>setImmediate(resolve));
 f.api.prepareQuit(()=>services,()=>teams,drafts,settings,appearance);f.app.emit('before-quit',{preventDefault(){prevented=true}});assert(prevented);assert.equal(window.enabled,false);assert.equal(f.app.quitCalls,0);
 finishServices();await tick();assert.equal(f.scheduled.length,0);finishTeams();await tick();assert.equal(f.scheduled.length,0);finishDrafts();await tick();assert.equal(f.scheduled.length,0);
 finishSettings();await tick();assert.equal(f.scheduled.length,0);finishAppearance();await tick();assert.equal(f.scheduled.length,1);assert.equal(f.app.quitCalls,0);assert.equal(window.enabled,false);
 f.scheduled[0]();assert.equal(window.enabled,true);assert.equal(f.app.quitCalls,1);
});

test('환경설정은 대화 동기화 중에도 저장하며 실행 파일·프로젝트 변경은 기존 작업을 기다린다',async()=>{
 const f=fixture();
 const {promise:sync,resolve:finishSync}=Promise.withResolvers();
 const handled=[];
 let approved=0;
 f.api.prepareInvocation({syncMonitor:{flight:sync},context:()=>({}),guard(){}},(_,run)=>{approved++;return run();});
 const independent=[
  ['saveSettings',{accentColor:'green'}],
  ['saveCodexAppearance',{name:'한울',avatar:'sprout'}],
  ['setSecurityPreferences',{idleMinutes:10}],
  ['configureVoicePreferences',{silenceMs:1200}],
  ['webPushAction',{action:'preferences',kinds:['decision']}],
 ];
 const settings=independent.map(([name,patch])=>f.api.invoke(name,()=>handled.push(name),[patch]));
 const executable=f.api.invoke('saveSettings',()=>handled.push('실행 파일'),[{codexPath:'/test/codex'}]);
 const project=f.api.invoke('updateProjectDetails',()=>handled.push('프로젝트'),['test',1,{action:'category',category:'검증'}]);
 try{
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(handled.slice(),independent.map(([name])=>name));
  assert.equal(approved,independent.length);
 }finally{
  finishSync();
  await Promise.all([...settings,executable,project]);
 }
 assert.deepEqual(handled.slice(independent.length).sort(),['실행 파일','프로젝트'].sort());
});

test('실제 창 생성 경로에 87%를 적용하고 재생성 후에도 기본 배율을 유지한다',()=>{
 const f=fixture();f.ready();f.api.complete();f.api.ensure();const first=f.api.current();
 assert.equal(first.options.webPreferences.zoomFactor,.87);first.webContents.setZoomFactor(1);first.webContents.emit('did-finish-load');assert.equal(first.webContents.getZoomFactor(),.87);
 first.webContents.setZoomFactor(1.25);first.webContents.emit('did-finish-load');assert.equal(first.webContents.getZoomFactor(),1.25);
 first.close();f.app.emit('activate');assert.equal(f.api.current().webContents.getZoomFactor(),.87);
});
