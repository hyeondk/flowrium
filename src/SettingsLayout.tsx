import {createContext,useContext,useEffect,useId,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
import {Check} from 'lucide-react';
import './settings-layout.css';
const groups=[['general','일반'],['categories','카테고리 관리'],['security','보안'],['remote','휴대폰'],['voice','음성'],['account','계정과 모델'],['appearance','화면']] as const;
type GroupId=typeof groups[number][0];
const horizontalTabs='(max-width: 760px)';
const SettingsContext=createContext<{selected:GroupId;prefix:string}|null>(null);
export function useSettingsSection(id:GroupId){
 const state=useContext(SettingsContext);
 return !state || state.selected===id;
}
export function SettingsGroup({id,children}:{id:GroupId;children:ReactNode}){
 const state=useContext(SettingsContext),selected=!state||state.selected===id;
 return <section className="settings-group" data-settings-group={id} data-selected={selected} hidden={!selected} inert={!selected}
  role={state?'tabpanel':undefined} tabIndex={state&&selected?0:undefined}
  id={state?`${state.prefix}-panel-${id}`:undefined} aria-labelledby={state?`${state.prefix}-nav-${id}`:undefined}>
  {state&&<h3 className="settings-group-title">{groups.find(([key])=>key===id)?.[1]}</h3>}
  {children}
 </section>;
}
export default function SettingsLayout({children,initialGroup='general'}:{children:ReactNode;initialGroup?:GroupId}){
 const [selected,setSelected]=useState<GroupId>(initialGroup),[focused,setFocused]=useState<GroupId>(initialGroup);
 const [horizontal,setHorizontal]=useState(()=>matchMedia(horizontalTabs).matches);
 const content=useRef<HTMLDivElement>(null),prefix=useId();
 useEffect(()=>{setSelected(initialGroup);setFocused(initialGroup);},[initialGroup]);
 useEffect(()=>{if(content.current)content.current.scrollTop=0;},[selected]);
 useEffect(()=>{
  const query=matchMedia(horizontalTabs);
  const update=()=>setHorizontal(query.matches);
  query.addEventListener('change',update);
  return()=>query.removeEventListener('change',update);
 },[]);
 useLayoutEffect(()=>{
  const viewport=content.current,layout=viewport?.parentElement,account=viewport?.querySelector<HTMLElement>('[data-settings-group=account]');
  if(!viewport||!layout||!account)return;
  let frame=0,alive=true,lastWidth=0;
  const measure=()=>{
   if(!alive)return;
   const style=getComputedStyle(viewport),width=viewport.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
   if(width<=0)return;
   lastWidth=width;
   const copy=account.cloneNode(true) as HTMLElement;
   copy.removeAttribute('hidden');copy.removeAttribute('id');copy.removeAttribute('data-settings-group');copy.removeAttribute('aria-labelledby');copy.inert=true;
   copy.setAttribute('aria-hidden','true');copy.setAttribute('data-settings-measurement','account');
   for(const child of copy.querySelectorAll('[id]'))child.removeAttribute('id');
   Object.assign(copy.style,{position:'absolute',left:'0',top:'0',width:width+'px',visibility:'hidden',pointerEvents:'none',display:'flex',transition:'none',height:'auto'});
   viewport.append(copy);
   const height=Math.ceil(copy.getBoundingClientRect().height+parseFloat(style.paddingTop)+parseFloat(style.paddingBottom));
   copy.remove();layout.style.setProperty('--settings-reference-height',height+'px');
  };
  const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(measure);};
  measure();
  const resize=new ResizeObserver(()=>{const style=getComputedStyle(viewport),width=viewport.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);if(Math.abs(width-lastWidth)>.5)schedule();});resize.observe(viewport);
  const mutation=new MutationObserver(schedule);mutation.observe(account,{subtree:true,childList:true,characterData:true});
  void document.fonts.ready.then(()=>{if(alive)schedule();});
  return()=>{alive=false;cancelAnimationFrame(frame);resize.disconnect();mutation.disconnect();};
 },[]);
 function moveFocus(event:KeyboardEvent<HTMLElement>){
  if(event.altKey||event.ctrlKey||event.metaKey||event.nativeEvent.isComposing)return;
  const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('.settings-nav-item')],index=buttons.indexOf(event.target as HTMLButtonElement);
  if(index<0)return;
  const forward=horizontal?'ArrowRight':'ArrowDown',backward=horizontal?'ArrowLeft':'ArrowUp';
  const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:event.key===forward?(index+1)%buttons.length:event.key===backward?(index+buttons.length-1)%buttons.length:-1;
  if(next<0)return;
  event.preventDefault();buttons[next].focus({preventScroll:true});buttons[next].scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
 }
 return <SettingsContext.Provider value={{selected,prefix}}><div className="settings-layout settings-tab-layout">
  <div className="settings-nav" role="tablist" aria-label="설정 분류" aria-orientation={horizontal?'horizontal':'vertical'} onKeyDown={moveFocus}
   onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setFocused(selected);}}>
   {groups.map(([id,label])=><button type="button" role="tab" key={id} id={`${prefix}-nav-${id}`} data-settings-target={id} className="settings-nav-item"
    aria-selected={selected===id} aria-controls={`${prefix}-panel-${id}`} tabIndex={focused===id?0:-1}
    onFocus={()=>setFocused(id)} onClick={()=>{setSelected(id);setFocused(id);}}>
    <span>{label}</span><Check size={15} className="settings-nav-check" aria-hidden="true"/>
   </button>)}
  </div>
  <div className="modal-content settings-content" ref={content}>{children}</div>
 </div></SettingsContext.Provider>;
}
