const {createHash}=require('node:crypto');
const path = require('node:path');
const HOME='https://chatgpt.com/dots';
const DOTS_ZOOM=.9;
const BLANK_GRACE_MS=3500;
const LOADING_GRACE_MS=12000;
// Return only readiness and visible-content booleans. Inspect text bounds
// without reading any string, credential, input value, or account information.
const READINESS_SCRIPT=`(()=>{
 const shown=element=>{if(!element||element.closest('[inert],[hidden],[aria-hidden="true"]'))return false;const box=element.getBoundingClientRect(),style=getComputedStyle(element);return box.width>0&&box.height>0&&box.bottom>0&&box.right>0&&box.top<innerHeight&&box.left<innerWidth&&style.visibility==='visible'&&style.display!=='none'&&Number(style.opacity)>0;};
 const login=[...document.querySelectorAll('[data-testid="login-button"],a[href*="/auth/login"],button[aria-label="Log in" i],button[aria-label="Sign in" i],button[aria-label="로그인"],button[aria-label="로그인하기"]')].some(shown);
 const composer=[...document.querySelectorAll('#prompt-textarea,textarea[data-testid="composer-input"],textarea[placeholder*="message" i],textarea[placeholder*="메시지"],[contenteditable="true"][role="textbox"][aria-label*="message" i],[contenteditable="true"][role="textbox"][aria-label*="메시지"]')].some(element=>shown(element)&&!element.disabled&&!element.readOnly&&element.getAttribute('aria-disabled')!=='true'&&(element.matches('textarea,input')||element.isContentEditable));
 const ready=composer&&!login;
 if(login||composer||[...document.querySelectorAll('button,a[href],input,textarea,[contenteditable="true"],canvas,video,img')].some(shown))return {ready,content:true};
 if(document.body){
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  const range=document.createRange();
  for(let count=0,node;count<400&&(node=walker.nextNode());count++){
   if(!shown(node.parentElement))continue;
   range.selectNodeContents(node);
   const box=range.getBoundingClientRect();
   if(box.width>0&&box.height>0&&box.bottom>0&&box.right>0&&box.top<innerHeight&&box.left<innerWidth)return {ready,content:true};
  }
 }
 return {ready,content:false};
})()`;
function readinessURL(value){const url=safeURL(value);return !!url&&['chatgpt.com','www.chatgpt.com'].includes(url.hostname)&&(url.pathname==='/dots'||url.pathname.startsWith('/dots/'));}
const INTERNAL=new Set(['chatgpt.com','www.chatgpt.com','auth.chatgpt.com','auth.openai.com','auth0.openai.com','accounts.openai.com']);
function safeURL(value){
 if(typeof value!=='string'||value.length>16000)return null;
 try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&!url.port?url:null}catch{return null}
}
function internalURL(value){const url=safeURL(value);return !!url&&INTERNAL.has(url.hostname.toLowerCase());}
function hostZoom(window){
 const zoom=window.webContents?.getZoomFactor?.()??1;
 if(!Number.isFinite(zoom)||zoom<=0)throw Error('화면 배율을 확인해 주세요.');
 return zoom;
}
function checkedBounds(value,window){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==4||Object.keys(value).some(k=>!['x','y','width','height'].includes(k))||
  Object.values(value).some(v=>typeof v!=='number'||!Number.isFinite(v)))throw Error('Dots 화면 위치를 확인해 주세요.');
 const {width,height}=window.getContentBounds(),zoom=hostZoom(window);
 // 렌더러는 CSS 좌표, 네이티브 자식 화면은 기기 독립 픽셀을 사용한다.
 const scaled={x:value.x*zoom,y:value.y*zoom,width:value.width*zoom,height:value.height*zoom};
 if(value.x<0||value.y<0||value.width<120||value.height<120||scaled.x+scaled.width>width+1||scaled.y+scaled.height>height+1||value.width>32768||value.height>32768)throw Error('Dots 화면은 앱 안의 표시 영역에만 열 수 있습니다.');
 const x=Math.floor(scaled.x),y=Math.floor(scaled.y);
 return {x,y,width:Math.min(Math.ceil(scaled.width),width-x),height:Math.min(Math.ceil(scaled.height),height-y)};
}
class DotsView {
 constructor(options){
  this.options=options;this.electron=options.electron||require('electron');this.view=null;this.host=null;this.attached=false;this.visible=false;this.loading=false;this.error='';this.external=null;this.owner='';this.closed=false;this.sessions=new Map();this.listeners=[];this.loginReady=false;this.readinessFlight=null;this.lastReadiness=0;
  this.requested=null;this.sheet=false;this.resizeTimer=null;this.backgroundOwner=null;
  this.recovery=null;this.blankSince=0;this.loadStarted=0;this.retriedBlankEntry=false;this.pageHadContent=false;
  this.watchdog=setInterval(()=>{try{this.tick()}catch{this.hide()}},150);this.watchdog.unref?.();
 }
 tick(){
  if(this.view&&this.owner!==this.identity()){this.destroy();return;}
  if(!this.view){this.prepareNotifications();return;}
  if(!this.presentable()){if(this.visible)this.suspend();return;}
  if(!this.requested)return;
  if(this.loading&&!this.recovery&&Date.now()-this.loadStarted>=LOADING_GRACE_MS){
   this.recovery='slow';this.suspend();
  }
  if((!this.visible||!this.isAttached())&&!this.recovery)this.restore();
  if(this.focused()&&(this.visible||this.recovery==='blank')&&Date.now()-this.lastReadiness>=1000)void this.inspectReadiness();
 }
 identity(){const revision=this.options.accountRevision?.()??0,owner=this.options.ownerHash?.()||'signed-out';
  if(!Number.isSafeInteger(revision)||revision<0||typeof owner!=='string'||owner.length>200)throw Error('Dots 계정 구분을 확인해 주세요.');
  return createHash('sha256').update('flowrium-dots-v1:'+owner+'\0'+revision).digest('hex');
 }
 hasCurrentView(win){
  return Boolean(this.view&&this.host===win&&!this.view.webContents.isDestroyed()&&this.owner===this.identity());
 }
 allowed(){
  const win=this.options.getWindow();
  return !this.closed&&!!win&&!win.isDestroyed()&&this.options.canShow?.()!==false&&
   (this.options.canStart?.()!==false||this.hasCurrentView(win));
 }
 focused(){return this.options.getWindow()?.isFocused?.()!==false;}
 presentable(){const win=this.options.getWindow();return this.allowed()&&win.isVisible()&&!win.isMinimized?.()&&!this.sheet;}
 isAttached(){
  if(!this.attached||!this.host||this.host.isDestroyed())return false;
  const children=this.host.contentView.children;
  return !Array.isArray(children)||children.includes(this.view);
 }
 state(){
  const available=this.allowed(),presentable=available&&this.presentable();
  return {available,visible:this.visible&&presentable&&this.isAttached(),suspended:!!this.requested&&available&&!presentable,
   loading:this.loading,recovery:this.recovery||undefined,error:this.error||undefined,externalHost:this.external?safeURL(this.external.url)?.hostname:undefined,
   noticeKey:this.identity(),loginReady:this.loginReady,notificationsEnabled:available&&this.options.notificationsEnabled?.()===true};
 }
 async inspectReadiness(){
  const view=this.view;if(!view||this.readinessFlight||(!this.visible&&this.recovery!=='blank')||!this.requested||!this.focused()||!this.presentable()||view.webContents.isDestroyed())return;
  this.lastReadiness=Date.now();const url=view.webContents.getURL?.();
  if(!readinessURL(url)){this.loginReady=false;return;}
  const flight={view,owner:this.owner,url};this.readinessFlight=flight;let timer;
  try{
   const result=await Promise.race([view.webContents.executeJavaScript(READINESS_SCRIPT,false),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1200)})]);
   if(this.readinessFlight!==flight||this.owner!==this.identity()||!this.requested||!this.focused()||!this.presentable()||view.webContents.isDestroyed()||view.webContents.getURL()!==url||!result)return;
   this.loginReady=result.ready===true;
   if(result.content===true){
    this.blankSince=0;this.pageHadContent=true;
    if(this.recovery==='blank'){this.recovery=null;this.restore();}
   }else if(result.content===false&&!this.loading&&!this.recovery){
    this.blankSince||=Date.now();
    if(Date.now()-this.blankSince>=BLANK_GRACE_MS)this.recoverBlankEntry(view,url);
   }
  }catch{/* 공식 화면이 바뀌거나 로드 중이면 수동 안내 확인을 유지한다. */}
  finally{clearTimeout(timer);if(this.readinessFlight===flight)this.readinessFlight=null;}
 }
 recoverBlankEntry(view,url){
  if(url===HOME&&!this.pageHadContent&&!this.retriedBlankEntry){
   this.retriedBlankEntry=true;
   this.blankSince=0;
   view.webContents.reload();
   return;
  }
  this.recovery='blank';this.suspend();
 }
 guard(){if(!this.allowed())throw Error('Dots 연결을 확인하는 중입니다. 잠시 뒤 다시 시도해 주세요.');}
 listen(target,event,callback){target.on(event,callback);this.listeners.push(()=>target.removeListener(event,callback));}
 destroy(){
  const view=this.view;this.hide();this.view=null;this.host=null;this.owner='';this.backgroundOwner=null;this.sheet=false;this.loading=false;this.external=null;this.error='';this.loginReady=false;this.readinessFlight=null;this.recovery=null;this.blankSince=0;this.retriedBlankEntry=false;this.pageHadContent=false;for(const remove of this.listeners.splice(0))remove();
  if(view&&!view.webContents.isDestroyed())view.webContents.close({waitForBeforeUnload:false});
 }
 invalidate(){this.destroy();this.backgroundOwner=null;}
 prepareNotifications(){
  if(this.view||this.options.notificationsEnabled?.()!==true||!this.allowed())return;
  const owner=this.identity();
  if(this.backgroundOwner===owner)return;
  this.backgroundOwner=owner;
  this.ensure(); // The account's existing view stays hidden until the user opens the panel.
 }
 suspend(){
  if(this.view){
   const {webContents}=this.view;
   if(!webContents.isDestroyed()){this.view.setVisible(false);webContents.setAudioMuted(true);}
   if(this.isAttached())this.host.contentView.removeChildView(this.view);
  }
  this.attached=false;this.visible=false;return this.state();
 }
 hide(){this.requested=null;clearTimeout(this.resizeTimer);return this.suspend();}
 externalRequest(value){const url=safeURL(value);if(!url)return;this.external={url:url.href,owner:this.owner};}
 ensure(){
  this.guard();const owner=this.identity(),host=this.options.getWindow();
  if(this.view&&(owner!==this.owner||host!==this.host||this.view.webContents.isDestroyed()))this.destroy();
  if(this.view)return this.view;
  const partition='persist:flowrium-dots-'+owner,session=this.electron.session.fromPartition(partition,{cache:true});this.sessions.set(partition,session);
  session.setDevicePermissionHandler?.(()=>false);
  const view=new this.electron.WebContentsView({webPreferences:{partition,preload:path.join(__dirname,'dots-notification-preload.cjs'),zoomFactor:DOTS_ZOOM,sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:false,webSecurity:true,webviewTag:false,allowRunningInsecureContent:false,backgroundThrottling:true}});
  this.view=view;this.host=host;this.owner=owner;this.loading=true;this.loadStarted=Date.now();this.error='';
  view.setVisible(false);view.webContents.setAudioMuted(true);view.setBackgroundColor?.('#f5f7fa');
  const own=()=>this.view===view&&!this.closed;
  const currentNotificationSource=()=>own()&&this.allowed()&&this.owner===this.identity()&&
    this.options.notificationsEnabled?.()===true&&!view.webContents.isDestroyed()&&readinessURL(view.webContents.getURL());
  const canNotify=(contents,permission,details)=>permission==='notifications'&&contents===view.webContents&&
    details?.isMainFrame===true&&readinessURL(details.requestingUrl)&&currentNotificationSource();
  session.setPermissionRequestHandler((contents,permission,callback,details)=>callback(canNotify(contents,permission,details)));
  session.setPermissionCheckHandler((contents,permission,origin,details)=>canNotify(contents,permission,details)&&safeURL(origin)?.origin===new URL(view.webContents.getURL()).origin);
  if(view.webContents.ipc)this.listen(view.webContents.ipc,'flowrium:dots-web-notification',(event,key)=>{
    if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key)||!currentNotificationSource())return;
    const frame=event.senderFrame;
    const current=()=>currentNotificationSource()&&frame&&frame===view.webContents.mainFrame&&readinessURL(frame.url);
    if(event.sender!==view.webContents||!current())return;
    void this.options.receiveNotification?.(key,current)?.catch(error=>this.options.onError?.(error));
  });
  this.listen(view.webContents,'before-input-event',(event,input)=>{
   if(!own()||!this.visible||!this.focused()||!this.presentable()||!internalURL(view.webContents.getURL()))return;
   const modifier=process.platform==='darwin'?input.meta&&!input.control:input.control&&!input.meta;
   if(input.type!=='keyDown'||input.isAutoRepeat||input.isComposing||!modifier||input.alt||input.shift||(input.code!=='KeyK'&&input.key?.toLowerCase()!=='k'))return;
   event.preventDefault();
   host.webContents.focus();
   host.webContents.send('flowrium:open-command-center');
  });
  this.listen(view.webContents,'did-finish-load',()=>{if(own()&&!view.webContents.isDestroyed()){view.webContents.setZoomFactor(DOTS_ZOOM);void this.inspectReadiness().catch(()=>{});}});
  const navigate=(event,value)=>{const url=typeof value==='string'?value:value?.url;if(!internalURL(url)){event.preventDefault();if(own())this.externalRequest(url);}};
  this.listen(view.webContents,'will-navigate',navigate);this.listen(view.webContents,'will-redirect',navigate);
  view.webContents.setWindowOpenHandler(({url})=>{if(own()&&internalURL(url))view.webContents.loadURL(url).catch(()=>{});else if(own())this.externalRequest(url);return {action:'deny'};});
  this.listen(view.webContents,'did-start-loading',()=>{if(own()){
   this.loading=true;this.error='';this.loadStarted=Date.now();this.blankSince=0;this.readinessFlight=null;
  }});
  this.listen(view.webContents,'did-stop-loading',()=>{if(own()){
   this.loading=false;
   if(this.recovery==='slow'){this.recovery=null;this.restore();}
   void this.inspectReadiness();
  }});
  const fail=message=>{if(own()){this.loading=false;this.error=message;this.recovery='failed';this.suspend();}};
  this.listen(view.webContents,'did-fail-load',(_event,code,_description,_url,mainFrame)=>{
   if(code!==-3&&mainFrame!==false)fail('공식 Dots 화면을 열지 못했습니다.');
  });
  this.listen(view.webContents,'render-process-gone',()=>fail('Dots 화면이 종료됐습니다.'));
  const restore=()=>this.restore();
  // A child view follows its parent window in the OS compositor. Changing
  // apps can mute it without tearing down the visible Dots surface.
  this.listen(host,'blur',()=>{if(!view.webContents.isDestroyed())view.webContents.setAudioMuted(true);});
  for(const event of ['hide','minimize'])this.listen(host,event,()=>this.suspend());
  for(const event of ['focus','show','restore'])this.listen(host,event,restore);
  this.listen(host,'resize',()=>{this.suspend();clearTimeout(this.resizeTimer);this.resizeTimer=setTimeout(restore,120);});
  this.listen(host,'sheet-begin',()=>{this.sheet=true;this.suspend();});
  this.listen(host,'sheet-end',()=>{this.sheet=false;this.restore();});
  this.listen(host,'closed',()=>this.destroy());
  const download=(event,item,contents)=>{if(contents===view.webContents){event.preventDefault();if(own())this.externalRequest(item.getURL());}};
  this.listen(session,'will-download',download);
  view.webContents.loadURL(HOME).catch(error=>{if(error?.code!=='ERR_ABORTED')fail('공식 Dots 화면에 연결하지 못했습니다.');});
  return view;
 }
 restore(){
  if(!this.requested||this.recovery||!this.presentable()||this.requested.owner!==this.identity()||this.requested.host!==this.options.getWindow())return this.state();
  const requested=this.requested;
  let bounds;
  try{bounds=checkedBounds(requested.input,requested.host);}catch{return this.suspend();}
  const view=this.ensure();
  if(!this.presentable()||this.owner!==requested.owner)return this.suspend();
  if(view.webContents.getZoomFactor?.()!==DOTS_ZOOM)view.webContents.setZoomFactor(DOTS_ZOOM);
  view.setBounds(bounds);
  const reattached=!this.isAttached();
  if(reattached){this.host.contentView.addChildView(view);this.attached=true;}
  if(reattached||!this.visible)view.setVisible(true);
  view.webContents.setAudioMuted(!this.focused());this.visible=true;return this.state();
 }
 show(input){
  if(!this.allowed())return this.state();
  const host=this.options.getWindow(),owner=this.identity();checkedBounds(input,host);
  if(this.view&&(this.owner!==owner||this.host!==host||this.view.webContents.isDestroyed()))this.destroy();
  this.requested={host,owner,input:{...input}};
  if(!this.presentable())return this.suspend();
  return this.restore();
 }
 async setNotifications(key,enabled){
  this.guard();
  if(key!==this.identity()||typeof enabled!=='boolean')throw Error('현재 Dots 계정의 알림 설정을 확인해 주세요.');
  await this.options.setNotifications(enabled,()=>this.allowed()&&this.identity()===key);
  return this.state();
 }
 resetZoom(){if(this.view&&!this.view.webContents.isDestroyed())this.view.webContents.setZoomFactor(DOTS_ZOOM);}
 reload(){
  this.guard();if(!this.view||this.owner!==this.identity())throw Error('Dots 탭을 먼저 열어 주세요.');
  const recovering=Boolean(this.recovery);
  this.recovery=null;this.blankSince=0;this.readinessFlight=null;
  this.error='';this.external=null;
  const contents=this.view.webContents,url=safeURL(contents.getURL());
  const chatGptHome=url&&['chatgpt.com','www.chatgpt.com'].includes(url.hostname)&&url.pathname==='/'&&!url.search;
  if(!url||(recovering&&readinessURL(url.href))||chatGptHome)
   return contents.loadURL(HOME).then(()=>this.state());
  contents.reload();return this.state();
 }
 async openExternal(){this.guard();const owner=this.identity(),url=this.external?.owner===owner?this.external.url:HOME;if(!safeURL(url))throw Error('외부 주소를 확인해 주세요.');await this.options.openExternal(url);if(owner!==this.identity())throw Error('계정이 바뀌었습니다.');this.external=null;return {opened:true};}
 async shutdown(){if(this.closed)return;clearInterval(this.watchdog);this.closed=true;this.destroy();await Promise.allSettled([...this.sessions.values()].map(s=>s.cookies?.flushStore?.()));this.sessions.clear();}
}
function registerDotsView(register,options){const runtime=new DotsView(options);register('readDotsState',()=>runtime.state());register('setDotsNotifications',(key,enabled)=>runtime.setNotifications(key,enabled));register('showDotsView',bounds=>runtime.show(bounds));register('hideDotsView',()=>runtime.hide());register('reloadDotsView',()=>runtime.reload());register('openDotsExternal',()=>runtime.openExternal());return runtime;}
module.exports={DotsView,registerDotsView,checkedBounds,internalURL,safeURL,HOME,DOTS_ZOOM,readinessURL};
