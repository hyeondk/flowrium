import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Bell,BellOff,CircleHelp,ExternalLink,LoaderCircle,MessageSquare,RefreshCw} from 'lucide-react';
import type {DotsState} from '../shared/dots';
import './dots-panel.css';

// Electron child views sit above the renderer. Leave an adjacent surface alone
// and detach the child while a renderer window actually crosses its bounds.
const coveringSurfaces='[role="dialog"],dialog[open],.flow-context-menu,.attention-drawer,.workspace-side.is-open';
function visibleOverlap(box:DOMRect,element:HTMLElement){
 const side=element.getBoundingClientRect();
 if(side.right<=box.left||side.left>=box.right||side.bottom<=box.top||side.top>=box.bottom||!side.width||!side.height)return false;
 const style=getComputedStyle(element);
 return style.visibility!=='hidden'&&style.display!=='none';
}
export default function DotsPanel({active=true,blocked=false,onOpenLocalAssistant}:{active?:boolean;blocked?:boolean;onOpenLocalAssistant():void}){
 const host=useRef<HTMLDivElement>(null),generation=useRef(0),[state,setState]=useState<DotsState>(),[error,setError]=useState('');
 const [seenKey,setSeenKey]=useState(''),[showHelp,setShowHelp]=useState(false);
 const noticeKey=state?.noticeKey;
 const [changingNotifications,setChangingNotifications]=useState(false);
 const [compact,setCompact]=useState(false),[occluded,setOccluded]=useState(false);
 useEffect(()=>{setShowHelp(false);if(!noticeKey){setSeenKey('');return;}try{setSeenKey(localStorage.getItem('flowrium.dots.intro.v1:'+noticeKey)==='seen'?noticeKey:'')}catch{setSeenKey('')}},[noticeKey]);
 function acknowledge(){if(noticeKey){try{localStorage.setItem('flowrium.dots.intro.v1:'+noticeKey,'seen')}catch{/* 화면 안내 확인은 저장 실패 시에도 현재 방문에서 유지한다. */}setSeenKey(noticeKey)}setShowHelp(false)}
 useEffect(()=>{if(noticeKey&&state?.loginReady)acknowledge()},[noticeKey,state?.loginReady]);
 const guideVisible=Boolean(noticeKey&&seenKey!==noticeKey)||showHelp;
 const api=window.flowrium;
 useLayoutEffect(()=>{
  const epoch=++generation.current;
  if(!api)return;
  if(!active||blocked){void api.hideDotsView().catch(()=>{});return;}
  let stopped=false,frame=0,last='',suspended=false;
  const update=()=>{if(frame)return;frame=requestAnimationFrame(()=>{
   frame=0;
   const el=host.current;if(stopped||epoch!==generation.current||!el)return;
   const rect=el.getBoundingClientRect(),surfaces=[...document.querySelectorAll<HTMLElement>(coveringSurfaces)];
   // Measure moving surfaces until they settle so a transition cannot pass above a native view.
   if(surfaces.some(surface=>surface.getAnimations().some(animation=>animation.playState==='running')))update();
   const covered=surfaces.some(surface=>!surface.contains(el)&&visibleOverlap(rect,surface));
   setOccluded(covered);
   if(document.documentElement.dataset.dockResizing==='true'||covered||el.closest('[inert],[data-phase="exit"],[hidden],[aria-hidden="true"]')){
    last='';if(!suspended){suspended=true;void api.hideDotsView().catch(()=>{});}return;
   }
   if(document.hidden)return;
   suspended=false;
   const bounds={x:rect.x,y:rect.y,width:rect.width,height:rect.height};
   const tooSmall=rect.width<120||rect.height<120;
   setCompact(tooSmall);
   if(tooSmall){if(last){last='';void api.hideDotsView().catch(()=>{});}return;}
   const signature=JSON.stringify(bounds);if(signature===last)return;last=signature;
   void api.showDotsView(bounds).then(value=>{
    if(stopped||epoch!==generation.current)return;
    setState(value);
    if(value.visible)setError('');
   }).catch(()=>{
    // Bounds, sleep and app overlays may change between the geometry check
    // and the native call. Retry with the next measured rectangle.
    last='';
   });
  });};
  const observer=new ResizeObserver(()=>{last='';update()});if(host.current)observer.observe(host.current);
  const mutations=new MutationObserver(update);mutations.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden','open','inert','data-phase','aria-hidden','role']});
  const focus=()=>{last='';update()},visibility=()=>{if(!document.hidden)focus()};
  const geometry=setInterval(update,250);
  const refresh=()=>{void api.readDotsState().then(value=>{
   if(stopped||epoch!==generation.current)return;
   setState(value);
   // Native dialog and lifecycle handlers may detach without any DOM or geometry change.
   if(!value.visible&&!value.suspended&&!value.recovery&&last){last='';update();}
  }).catch(()=>{});};
  refresh();
  const statePoll=setInterval(refresh,1000);
  window.addEventListener('flowrium-dock-resize-end',focus);window.addEventListener('resize',focus);window.addEventListener('focus',focus);document.addEventListener('visibilitychange',visibility);update();
  return()=>{stopped=true;generation.current++;clearInterval(geometry);clearInterval(statePoll);cancelAnimationFrame(frame);observer.disconnect();mutations.disconnect();window.removeEventListener('flowrium-dock-resize-end',focus);window.removeEventListener('resize',focus);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',visibility);void api.hideDotsView().catch(()=>{});};
 },[api,active,blocked]);
 async function perform(action:()=>Promise<unknown>,resync=false){try{await action();setError('');if(api)setState(await api.readDotsState());if(resync)window.dispatchEvent(new Event('flowrium-dock-resize-end'));}catch(e){setError(e instanceof Error?e.message:String(e))}}
 async function toggleNotifications(){
  if(!api||!noticeKey||changingNotifications)return;
  setChangingNotifications(true);
  try{await perform(()=>api.setDotsNotifications(noticeKey,!state?.notificationsEnabled));}
  finally{setChangingNotifications(false);}
 }
 const reload=()=>void perform(()=>api!.reloadDotsView(),true);
 const openExternal=()=>void perform(()=>api!.openDotsExternal());
 const unavailable=blocked||occluded||!active||!api||state?.available===false;
 const recoveryText=state?.recovery==='blank'?'Dots 화면에 내용이 표시되지 않았습니다.'
  :state?.recovery==='slow'?'Dots 화면을 불러오는 데 시간이 걸리고 있습니다.'
  :state?.error;
 return <section className="dots-panel" aria-label="Dots 공식 화면">
  <header className="dots-toolbar"><div><strong>개인 비서</strong><small>Dots 공식 화면</small></div>
   <button type="button" className="button subtle dots-alternative" aria-label="Flowrium 기본 비서 열기" title="Flowrium 기본 비서 열기" disabled={blocked||!active} onClick={onOpenLocalAssistant}><MessageSquare size={14} aria-hidden="true"/>기본 비서</button>
   <button type="button" className="dock-icon dots-bell" aria-label="Dots 알림 받기" title={state?.notificationsEnabled?'Dots 알림 끄기':'Dots 알림 받기'} aria-pressed={Boolean(state?.notificationsEnabled)} disabled={!noticeKey||changingNotifications||unavailable} onClick={()=>void toggleNotifications()}>{state?.notificationsEnabled?<Bell size={15}/>:<BellOff size={15}/>}</button>
   <button type="button" className="dock-icon" aria-label="Dots 로그인 도움말" aria-expanded={guideVisible} onClick={()=>setShowHelp(value=>!value)}><CircleHelp size={15}/></button><button className="dock-icon" aria-label="Dots 새로고침" disabled={unavailable} onClick={reload}><RefreshCw size={15}/></button><button className="dock-icon" aria-label="Dots 외부 브라우저에서 열기" disabled={unavailable} onClick={openExternal}><ExternalLink size={15}/></button></header>
  {guideVisible&&<div className="dots-caption"><p>Flowrium에 연결한 ChatGPT 계정으로 로그인하세요. Dots 이용 여부는 해당 계정과 워크스페이스에 따라 결정됩니다.</p><p>Dots를 사용할 수 없으면 위의 기본 비서에서 기존 Flowrium 대화를 이어가세요.</p><p>종 버튼을 켜면 이 화면에서 보낸 웹 알림을 Flowrium 알림함에서도 받습니다.</p><button type="button" onClick={acknowledge}>확인했어요</button></div>}
  {state?.externalHost&&<div className="dots-external-request"><span>{state.externalHost}에서 외부 페이지를 열려고 합니다.</span><button type="button" className="button subtle" disabled={blocked||!active} onClick={()=>void perform(()=>api!.openDotsExternal())}>외부 브라우저에서 열기</button></div>}
  {error&&<p className="dots-error" role="status">{error}</p>}
  <div className="dots-native-host" ref={host}>{blocked||occluded||!active?null
    :state?.suspended?<p>Flowrium 창으로 돌아오면 Dots가 다시 표시됩니다.</p>
    :state?.available===false?<p role="status">Dots에 연결되면 화면이 자동으로 표시됩니다.</p>
    :compact?<p>대화 패널을 넓히면 Dots가 표시됩니다.</p>
    :recoveryText?<div className="dots-recovery">
      <p role="status">{recoveryText}</p>
      <div>
        <button type="button" className="button subtle" disabled={unavailable} onClick={reload}><RefreshCw size={14} aria-hidden="true"/>Dots 다시 열기</button>
        <button type="button" className="button subtle" disabled={unavailable} onClick={openExternal}><ExternalLink size={14} aria-hidden="true"/>브라우저에서 열기</button>
      </div>
    </div>
    :!state?.visible||state.loading?<p role="status"><LoaderCircle className="spin" size={16} aria-hidden="true"/>공식 화면을 불러오고 있습니다.</p>:null}</div>
 </section>;
}
