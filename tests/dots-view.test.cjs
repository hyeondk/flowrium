const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{setTimeout:delay}=require('node:timers/promises');
const {DotsView,internalURL,safeURL,checkedBounds,HOME,readinessURL}=require('../electron/dots-view.cjs');
function fixture(t,options={}){
 let owner='a'.repeat(64),revision=0,allowed=true,focused=true,shown=true;const opened=[],views=[],sessions=new Map(),host=new EventEmitter();host.isDestroyed=()=>false;host.isVisible=()=>shown;host.isFocused=()=>focused;host.getContentBounds=()=>({x:999,y:100,width:1200,height:900});const attached=new Set();host.contentView={get children(){return [...attached]},addChildView:v=>attached.add(v),removeChildView:v=>attached.delete(v)};
 class View{constructor(options){this.options=options;this.webContents=new EventEmitter();this.webContents.ipc=new EventEmitter();this.webContents.mainFrame={url:HOME};this.webContents.dead=false;this.webContents.isDestroyed=()=>this.webContents.dead;this.webContents.setAudioMuted=v=>this.muted=v;this.webContents.close=()=>this.webContents.dead=true;this.webContents.loadURL=async url=>this.loaded=url;this.webContents.getURL=()=>this.loaded;this.webContents.executeJavaScript=async script=>{this.readinessScript=script;return {ready:this.ready===true,content:this.content!==false}};this.webContents.reload=()=>this.reloadCount=(this.reloadCount||0)+1;this.zoom=options.webPreferences.zoomFactor;this.webContents.getZoomFactor=()=>this.zoom;this.webContents.setZoomFactor=value=>this.zoom=value;this.webContents.setWindowOpenHandler=fn=>this.popup=fn;views.push(this);}setVisible(v){this.visible=v}setBounds(v){this.bounds=v}}
 const electron={WebContentsView:View,session:{fromPartition:partition=>{if(!sessions.has(partition)){const s=new EventEmitter();s.cookies={flushStore:async()=>s.flushed=true};s.setPermissionRequestHandler=fn=>s.permissionRequest=fn;s.setPermissionCheckHandler=fn=>s.permissionCheck=fn;s.setDevicePermissionHandler=fn=>s.devicePermission=fn;sessions.set(partition,s)}return sessions.get(partition)}}};
 const runtime=new DotsView({electron,getWindow:()=>host,accountRevision:()=>revision,ownerHash:()=>owner,canShow:()=>allowed,openExternal:async url=>opened.push(url),...options});t.after(()=>runtime.shutdown());
 return {runtime,host,views,sessions,attached,opened,owner:v=>owner=v,revision:v=>revision=v,allow:v=>allowed=v,
  focus:value=>{focused=value;host.emit(value?'focus':'blur');},show:value=>{shown=value;host.emit(value?'show':'hide');},bounds:{x:600,y:100,width:590,height:700}};
}
test('공식 ChatGPT/로그인 주소만 내부 허용하고 인증 포함 주소와 다른 프로토콜은 거절한다',()=>{for(const url of [HOME,'https://auth.openai.com/authorize','https://auth.chatgpt.com/login'])assert(internalURL(url));for(const url of ['http://chatgpt.com/dots','https://chatgpt.com.evil.test/dots','https://user:pass@chatgpt.com/dots','https://chatgpt.com:444/dots','javascript:alert(1)','file:///secret'])assert.equal(internalURL(url),false);assert.equal(safeURL('javascript:alert(1)'),null);});
test('표시 좌표는 앱 내용 영역 안의 유한 숫자만 허용한다',t=>{const f=fixture(t);assert.deepEqual(checkedBounds({x:600.5,y:100.2,width:590.3,height:700.3},f.host),{x:600,y:100,width:591,height:701});for(const bounds of [{x:-1,y:0,width:200,height:200},{x:0,y:0,width:Infinity,height:200},{x:0,y:0,width:100,height:200},{x:1100,y:0,width:200,height:200},{x:0,y:0,width:200,height:200,extra:true},{x:'0',y:0,width:200,height:200}])assert.throws(()=>f.runtime.show(bounds));assert.equal(f.views.length,0);});
test('네이티브 화면은 별도 지속 파티션과 샌드박스를 쓰고 전용 알림 수신기만 사용한다',t=>{const f=fixture(t);f.runtime.show(f.bounds);const view=f.views[0],prefs=view.options.webPreferences,session=[...f.sessions.values()][0];assert.match(prefs.partition,/^persist:flowrium-dots-[a-f0-9]{64}$/);assert.equal(prefs.nodeIntegration,false);assert.equal(prefs.sandbox,true);assert.equal(prefs.contextIsolation,true);assert.equal(prefs.webSecurity,true);assert.equal(require('node:path').basename(prefs.preload),'dots-notification-preload.cjs');assert.equal(view.loaded,HOME);assert.equal(view.visible,true);assert.equal(f.attached.size,1);let granted;session.permissionRequest(null,'media',value=>granted=value);assert.equal(granted,false);assert.equal(session.permissionCheck(),false);f.runtime.hide();assert.equal(view.visible,false);assert.equal(view.muted,true);assert.equal(f.attached.size,0);});
test('다른 사이트 이동·팝업·다운로드는 막고 외부 열기 요청에서만 브라우저를 연다',async t=>{const f=fixture(t);f.runtime.show(f.bounds);const view=f.views[0];let prevented=0;view.webContents.emit('will-navigate',{preventDefault:()=>prevented++},'https://example.com/private?token=synthetic');assert.equal(prevented,1);assert.equal(f.opened.length,0);assert.equal(f.runtime.state().externalHost,'example.com');assert(!JSON.stringify(f.runtime.state()).includes('token'));await f.runtime.openExternal();assert.equal(f.opened[0],'https://example.com/private?token=synthetic');assert.deepEqual(view.popup({url:'https://auth.openai.com/login'}),{action:'deny'});assert.equal(view.loaded,'https://auth.openai.com/login');const session=[...f.sessions.values()][0];session.emit('will-download',{preventDefault:()=>prevented++},{getURL:()=> 'https://files.example.com/report'},view.webContents);assert.equal(prevented,2);assert.equal(f.runtime.state().externalHost,'files.example.com');});
test('계정과 세대가 바뀌면 이전 화면을 닫고 쿠키 파티션을 섞지 않는다',t=>{const f=fixture(t);f.runtime.show(f.bounds);const one=f.views[0],partition=one.options.webPreferences.partition;f.owner('b'.repeat(64));f.runtime.show(f.bounds);const two=f.views[1];assert(one.webContents.dead);assert.notEqual(two.options.webPreferences.partition,partition);f.revision(1);f.runtime.invalidate();f.runtime.show(f.bounds);assert(two.webContents.dead);assert.notEqual(f.views[2].options.webPreferences.partition,two.options.webPreferences.partition);assert.equal(f.attached.size,1);});
test('잠금이나 창 숨김이 풀리면 같은 화면을 열고 종료하면 네이티브 화면을 해제한다',async t=>{
 const f=fixture(t);f.runtime.show(f.bounds);f.allow(false);assert.throws(()=>f.runtime.reload());
 await delay(180);assert.equal(f.views[0].visible,false);assert.equal(f.attached.size,0);
 f.allow(true);f.runtime.tick();assert(f.attached.has(f.views[0]));
 f.show(false);assert.equal(f.attached.size,0);
 f.show(true);assert(f.attached.has(f.views[0]));
 f.attached.delete(f.views[0]);f.runtime.tick();assert(f.attached.has(f.views[0]));
 await f.runtime.shutdown();assert(f.views[0].webContents.dead);assert.equal(f.attached.size,0);assert.equal(f.runtime.state().available,false);
 assert.equal(f.runtime.show(f.bounds).available,false);
});

test('다른 앱을 써도 같은 Dots 화면이 붙어 있으며 잠금·탭 닫기는 계속 차단한다',async t=>{
 const f=fixture(t);f.runtime.show(f.bounds);const original=f.views[0];
 f.focus(false);assert.equal(f.attached.size,1);assert.equal(original.muted,true);
 const background=f.runtime.show(f.bounds);assert.equal(background.visible,true);assert.equal(background.error,undefined);
 original.ready=true;await f.runtime.inspectReadiness();assert.equal(f.runtime.state().loginReady,true);
 f.focus(true);assert.equal(f.runtime.state().visible,true);assert.equal(f.views.length,1);
 assert(f.attached.has(original));assert.equal(original.muted,false);
 f.host.emit('sheet-begin');assert.equal(f.runtime.show(f.bounds).suspended,true);assert.equal(f.attached.size,0);
 f.host.emit('sheet-end');assert(f.attached.has(original));
 f.focus(false);f.runtime.hide();f.focus(true);assert.equal(f.attached.size,0);
 f.runtime.show(f.bounds);f.focus(false);f.allow(false);f.runtime.tick();f.focus(true);assert.equal(f.attached.size,0);
 assert.equal(f.runtime.show(f.bounds).available,false);
});
test('Codex가 재연결하는 동안 현재 계정의 Dots 화면은 계속 사용할 수 있다',t=>{
 let connected=false;
 const f=fixture(t,{canStart:()=>connected});
 assert.equal(f.runtime.show(f.bounds).available,false);assert.equal(f.views.length,0);
 connected=true;f.runtime.show(f.bounds);const original=f.views[0];
 connected=false;f.runtime.tick();
 assert.equal(f.runtime.show(f.bounds).visible,true);assert(f.attached.has(original));
 f.owner('b'.repeat(64));f.runtime.tick();
 assert.equal(f.runtime.show(f.bounds).available,false);assert(original.webContents.dead);assert.equal(f.attached.size,0);
});
test('87%와 사용자 확대에서 Dots의 CSS 영역을 실제 창 좌표로 변환한다',t=>{
 const f=fixture(t);let zoom=.87;f.host.webContents={getZoomFactor:()=>zoom};
 assert.deepEqual(checkedBounds({x:1000,y:100,width:360,height:800},f.host),{x:870,y:87,width:314,height:696});
 f.runtime.show({x:1000,y:100,width:360,height:800});assert.equal(f.views[0].options.webPreferences.zoomFactor,.9);
 f.views[0].webContents.setZoomFactor=value=>f.views[0].zoom=value;
 zoom=1.25;f.runtime.show({x:600,y:50,width:350,height:650});assert.deepEqual(f.views[0].bounds,{x:750,y:62,width:438,height:813});assert.equal(f.views[0].zoom,.9);
 f.runtime.resetZoom(.87);assert.equal(f.views[0].zoom,.9);
 assert.throws(()=>checkedBounds({x:1000,y:100,width:360,height:800},f.host));
 zoom=NaN;assert.throws(()=>checkedBounds(f.bounds,f.host));
});

 test('Dots 안내 구분키는 인증 정보 없이 계정과 로그인 세대를 구분한다',t=>{const f=fixture(t),first=f.runtime.state().noticeKey;assert.match(first,/^[a-f0-9]{64}$/);f.runtime.show(f.bounds);f.runtime.hide();assert.equal(f.runtime.state().noticeKey,first);f.revision(1);assert.notEqual(f.runtime.state().noticeKey,first);const second=f.runtime.state().noticeKey;f.owner('b'.repeat(64));assert.notEqual(f.runtime.state().noticeKey,second);});
 test('Dots 새 페이지와 새로고침에서도 내장 배율은 90%로 복원한다',t=>{const f=fixture(t);f.runtime.show(f.bounds);const view=f.views[0];view.zoom=1.3;view.webContents.emit('did-finish-load');assert.equal(view.zoom,.9);view.zoom=.75;view.webContents.emit('did-finish-load');assert.equal(view.zoom,.9);});

test('공식 홈페이지로 돌아간 뒤 새로고침은 Dots로 재진입하고 로그인 중에는 현재 화면을 유지한다',async t=>{
 const f=fixture(t);f.runtime.show(f.bounds);const view=f.views[0];
 view.loaded='https://chatgpt.com/';await f.runtime.reload();assert.equal(view.loaded,HOME);
 view.loaded='https://auth.openai.com/login';await f.runtime.reload();
 assert.equal(view.reloadCount,1);assert.equal(view.loaded,'https://auth.openai.com/login');
});

test('비어 있는 첫 Dots 진입은 한 번 복구하고 계속 비면 화면을 분리한다',async t=>{
 const f=fixture(t);f.runtime.show(f.bounds);const view=f.views[0];
 f.runtime.recoverBlankEntry(view,HOME);assert.equal(view.reloadCount,1);assert(f.attached.has(view));
 f.runtime.recoverBlankEntry(view,HOME);assert.equal(view.reloadCount,1);
 assert.equal(f.runtime.state().recovery,'blank');assert.equal(f.attached.size,0);
 f.runtime.restore();assert.equal(f.attached.size,0);
 await f.runtime.reload();f.runtime.restore();
 assert.equal(view.loaded,HOME);assert(f.attached.has(view));
});

test('Dots에 포커스가 있을 때 전역 검색 단축키를 Flowrium으로 보낸다',t=>{
 const f=fixture(t),events=[];
 f.host.webContents={
  focus:()=>events.push('focus'),
  send:event=>events.push(event)
 };
 f.runtime.show(f.bounds);const {webContents}=f.views[0];
 const shortcut={type:'keyDown',key:'k',code:'KeyK',meta:process.platform==='darwin',control:process.platform!=='darwin'};
 const emit=input=>webContents.emit('before-input-event',{preventDefault:()=>events.push('prevent')},input);
 for(const extra of [{isComposing:true},{isAutoRepeat:true},{shift:true},{alt:true},{code:'KeyQ',key:'q'},{type:'keyUp'}])emit({...shortcut,...extra});
 assert.deepEqual(events,[]);
 emit(shortcut);
 assert.deepEqual(events,['prevent','focus','flowrium:open-command-center']);
 f.focus(false);emit(shortcut);assert.equal(events.length,3);
});

 test('로그인 안내 자동 숨김은 공식 Dots 최상위 URL과 준비 Boolean만 사용한다',async t=>{const f=fixture(t);f.runtime.show(f.bounds);const view=f.views[0];view.ready=true;await f.runtime.inspectReadiness();assert.equal(f.runtime.state().loginReady,true);assert.doesNotMatch(view.readinessScript,/document\.cookie|localStorage|sessionStorage|\.value|textContent|innerText|document\.title/);view.ready=false;await f.runtime.inspectReadiness();assert.equal(f.runtime.state().loginReady,false);view.loaded='https://auth.openai.com/login';view.ready=true;await f.runtime.inspectReadiness();assert.equal(f.runtime.state().loginReady,false);assert.equal(readinessURL('https://chatgpt.com/dots/new'),true);assert.equal(readinessURL('https://chatgpt.com/'),false);assert.equal(readinessURL('https://chatgpt.com.evil.test/dots'),false);});
 test('이전 계정의 늦은 준비 응답과 이동한 페이지 결과를 버린다',async t=>{const f=fixture(t);f.runtime.show(f.bounds);const old=f.views[0];let finish;old.webContents.executeJavaScript=()=>new Promise(resolve=>finish=resolve);const first=f.runtime.inspectReadiness();f.owner('b'.repeat(64));f.runtime.show(f.bounds);finish(true);await first;assert.equal(f.runtime.state().loginReady,false);const current=f.views[1];current.webContents.executeJavaScript=()=>new Promise(resolve=>finish=resolve);const second=f.runtime.inspectReadiness();current.loaded='https://auth.openai.com/login';finish(true);await second;assert.equal(f.runtime.state().loginReady,false);});

test('Dots 수신은 허용한 계정의 공식 상위 화면만 사용하고 창이 숨겨져도 한 번만 준비한다',async t=>{
 let enabled=false;const relayed=[];
 const f=fixture(t,{notificationsEnabled:()=>enabled,receiveNotification:async(key,current)=>{if(current())relayed.push(key);}});
 f.runtime.prepareNotifications();assert.equal(f.views.length,0);
 enabled=true;f.runtime.prepareNotifications();f.runtime.prepareNotifications();assert.equal(f.views.length,1);
 assert.equal(f.views[0].visible,false);assert.equal(f.attached.size,0);
 const contents=f.views[0].webContents,session=[...f.sessions.values()][0],frame=contents.mainFrame;
 const details={requestingUrl:HOME,isMainFrame:true},key='1'.repeat(64);
 assert.equal(session.permissionCheck(contents,'notifications','https://chatgpt.com/',details),true);
 for(const [origin,source] of [
  ['https://chatgpt.com/',{...details,isMainFrame:false}],
  ['https://auth.openai.com/',details],
  ['https://chatgpt.com/',{...details,requestingUrl:'https://chatgpt.com/c/123'}],
 ])assert.equal(session.permissionCheck(contents,'notifications',origin,source),false);
 const emit=(sender,senderFrame,value=key)=>contents.ipc.emit('flowrium:dots-web-notification',{sender,senderFrame},value);
 emit(contents,{url:HOME});emit(null,frame);emit(contents,frame,'broken');assert.equal(relayed.length,0);
 emit(contents,frame);assert.deepEqual(relayed,[key]);
 f.allow(false);emit(contents,frame);f.allow(true);f.owner('b'.repeat(64));emit(contents,frame);assert.equal(relayed.length,1);
 assert.equal(session.permissionCheck(contents,'notifications','https://chatgpt.com/',details),false);
});
