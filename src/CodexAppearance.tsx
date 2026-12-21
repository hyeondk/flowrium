import {useRef,useState,type ChangeEvent} from 'react';
import {ExternalLink,ImagePlus} from 'lucide-react';
import codexAvatar from '../electron/mobile/chatgpt.svg?no-inline';
import {codexCharacters,defaultCodexAppearance,type CodexAppearance} from '../electron/mobile/codex-appearance.js';
import '../electron/mobile/codex-appearance.css';
import './codex-appearance-settings.css';

export function CodexAvatar({value=defaultCodexAppearance}:{value?:CodexAppearance}) {
  const image=value.avatar==='image'?value.image:undefined;
  if(value.avatar!=='codex'&&value.avatar!=='image')return <span className="codex-character" data-character={value.avatar} aria-hidden="true"/>;
  return <img className="codex-avatar" data-custom-image={Boolean(image)||undefined}
    src={image||codexAvatar} width="24" height="24" alt="" draggable={false}/>;
}

async function imagePreview(file:File) {
  if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>4*1024*1024)throw Error('4MB 이하의 PNG, JPG 또는 WebP 이미지를 선택해 주세요.');
  const url=await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(Error('이미지를 읽을 수 없습니다.'));
    reader.readAsDataURL(file);
  });
  const image=new Image();
  image.src=url;
  await image.decode().catch(()=>{throw Error('이미지를 열 수 없습니다. 다른 파일을 선택해 주세요.');});
  const width=image.naturalWidth,height=image.naturalHeight,size=Math.min(width,height);
  if(!size||width*height>16_000_000)throw Error('이미지의 가로 또는 세로 크기를 줄여 주세요.');
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=80;
  const context=canvas.getContext('2d');
  if(!context)throw Error('이미지 미리보기를 만들 수 없습니다.');
  context.drawImage(image,(width-size)/2,(height-size)/2,size,size,0,0,80,80);
  return canvas.toDataURL('image/png');
}

export function CodexAppearanceSettings({value,onSave,onOpenDots}:{value?:CodexAppearance;onSave(value:CodexAppearance):Promise<void>;onOpenDots():void}) {
  const [appearance,setAppearance]=useState(value||defaultCodexAppearance);
  const [error,setError]=useState('');
  const draft=useRef(appearance),selection=useRef(0);
  function change(patch:Partial<CodexAppearance>) {
    const next={...draft.current,...patch};
    draft.current=next;
    setAppearance(next);
    setError('');
    void onSave(next);
  }
  async function chooseFile(event:ChangeEvent<HTMLInputElement>) {
    const file=event.currentTarget.files?.[0];
    event.currentTarget.value='';
    if(!file)return;
    const request=++selection.current;
    try {
      const image=await imagePreview(file);
      if(request===selection.current)change({avatar:'image',image});
    } catch(err) {
      if(request===selection.current)setError(err instanceof Error?err.message:'이미지를 읽을 수 없습니다.');
    }
  }
  return <section className="settings-section codex-appearance-settings" aria-label="Codex 채팅 에이전트">
    <div className="codex-appearance-heading"><h3>Codex 채팅 에이전트</h3><span className="codex-appearance-preview"><CodexAvatar value={appearance}/></span></div>
    <label>채팅에 표시할 이름<input maxLength={32} value={appearance.name} placeholder="Codex" onChange={event=>change({name:event.target.value})}/></label>
    <div className="codex-appearance-icons" role="group" aria-label="채팅 아이콘">
      {codexCharacters.map(([avatar,title])=><button key={avatar} type="button" aria-pressed={appearance.avatar===avatar}
        onClick={()=>{selection.current++;change({avatar});}}><span><CodexAvatar value={{...appearance,avatar}}/></span>{title}</button>)}
      {appearance.image&&<button type="button" aria-pressed={appearance.avatar==='image'} onClick={()=>{selection.current++;change({avatar:'image'});}}>
        <span><CodexAvatar value={{...appearance,avatar:'image'}}/></span>내 이미지
      </button>}
    </div>
    <div className="codex-appearance-actions">
      <label className="button subtle"><ImagePlus size={15} aria-hidden="true"/>이미지 추가
        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={event=>void chooseFile(event)}/>
      </label>
      <button type="button" className="button subtle" onClick={onOpenDots}><ExternalLink size={14} aria-hidden="true"/>Dots에서 아이콘 꾸미기</button>
    </div>
    <p>Dots에서 사용 중인 아이콘은 이미지 파일로 추가할 수 있습니다.</p>
    {error&&<p role="alert">{error}</p>}
  </section>;
}
