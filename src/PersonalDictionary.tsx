import {useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode} from 'react';
import {BookOpen, ChevronDown, ChevronLeft, ChevronRight, FolderCog, Pencil, Plus, RefreshCw, Search, Trash2} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import {attachComposerMarkdown} from '../electron/mobile/composer-markdown.js';
import '../electron/mobile/composer-markdown.css';
import {dictionaryLimits, type DictionaryAction, type DictionaryCategory, type DictionaryEntry, type DictionaryQuery, type DictionaryState} from '../shared/dictionary';
import LoadingProgress from './LoadingProgress';
import {AnimatedSwitch, CloseButton, MotionOverlay} from './ui-motion';
import './personal-dictionary.css';

const dictionaryDate = new Intl.DateTimeFormat('ko-KR', {year:'numeric', month:'2-digit', day:'2-digit'});
const numberFormat = new Intl.NumberFormat('ko-KR');
const uncategorized = '__uncategorized__';
const noteElements = ['p','br','strong','em','ul','ol','li','code','pre','blockquote','hr','h1','h2','h3','h4','h5','h6'];
type EntryDraft = {term:string; categoryId:string|null; definition:string};
type Editor = {kind:'edit'; entry:DictionaryEntry; draft:EntryDraft}
  | {kind:'delete'; entry:DictionaryEntry}
  | {kind:'categories'}
  | {kind:'category-delete'; category:DictionaryCategory};
type Changes = { [Action in DictionaryAction as Action['action']]: Omit<Action, 'revision'> };
type Change = Changes[keyof Changes];
type QueryResult = {request:DictionaryQuery; state:DictionaryState};
const emptyDraft:EntryDraft = {term:'',categoryId:null,definition:''};

function cleanError(error:unknown, fallback:string) {
  if (!(error instanceof Error)) return fallback;
  return error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') || fallback;
}

function DictionaryPage({children}: {children:ReactNode}) {
  return <div className="page-scroll">
    <section className="page-inner personal-dictionary" aria-label="개인 사전">
      <header className="dictionary-heading"><h1><BookOpen size={22} aria-hidden="true"/>개인 사전</h1></header>
      {children}
    </section>
  </div>;
}

function DefinitionField({value,onChange,disabled}: {value:string; onChange:(value:string)=>void; disabled:boolean}) {
  const id=useId(), helpId=useId();
  const input=useRef<HTMLTextAreaElement>(null);
  const ink=useRef<HTMLSpanElement>(null);
  const editor=useRef<ReturnType<typeof attachComposerMarkdown>>(null);
  useLayoutEffect(()=>{
    if (!input.current || !ink.current) return;
    const instance=attachComposerMarkdown(input.current,ink.current);
    editor.current=instance;
    return ()=>{instance.dispose();editor.current=null;};
  },[]);
  useLayoutEffect(()=>{editor.current?.refresh();},[value]);
  return <div className="dictionary-field">
    <label htmlFor={id}>정의</label>
    <div className="markdown-input">
      <textarea id={id} ref={input} value={value} rows={3} maxLength={dictionaryLimits.definition}
        aria-describedby={helpId} placeholder="정의나 메모를 입력하세요" disabled={disabled}
        onChange={event=>onChange(event.currentTarget.value)}/>
      <span ref={ink} className="markdown-input-ink" aria-hidden="true"/>
    </div>
    <span id={helpId} className="dictionary-visually-hidden">
      Command 또는 Control과 B를 누르면 굵게, I를 누르면 기울임으로 표시합니다.
      번호나 하이픈 뒤에 공백을 입력하면 목록을 시작합니다.
    </span>
  </div>;
}

function EntryFields({draft,categories,onChange,disabled,editing=false}: {
  draft:EntryDraft; categories:DictionaryCategory[]; onChange:(draft:EntryDraft)=>void; disabled:boolean; editing?:boolean;
}) {
  return <div className="dictionary-entry-fields">
    <div className="dictionary-field-row">
      <label className="dictionary-field">단어
        <input name={editing?'term':undefined} aria-label="단어 입력" placeholder="기록할 단어"
          value={draft.term} required disabled={disabled} maxLength={dictionaryLimits.term}
          onChange={event=>onChange({...draft,term:event.currentTarget.value})}/>
      </label>
      <label className="dictionary-field">카테고리
        <select aria-label="단어 카테고리" value={draft.categoryId??''} disabled={disabled}
          onChange={event=>onChange({...draft,categoryId:event.currentTarget.value||null})}>
          <option value="">미분류</option>
          {categories.map(category=><option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
      </label>
    </div>
    <DefinitionField value={draft.definition} onChange={definition=>onChange({...draft,definition})} disabled={disabled}/>
  </div>;
}

function CategoryFields({categories,draft,busy,onDraft,onDelete,onSubmit}: {
  categories:DictionaryCategory[]; draft:Partial<DictionaryCategory>; busy:boolean; onDraft:(draft:Partial<DictionaryCategory>)=>void;
  onDelete:(category:DictionaryCategory)=>void; onSubmit:(event:FormEvent<HTMLFormElement>)=>void;
}) {
  const categoryInput=useRef<HTMLInputElement>(null);
  return <>
    <form className="dictionary-category-form" onSubmit={onSubmit}>
      <input ref={categoryInput} name="category" aria-label="카테고리 이름" value={draft.name??''} disabled={busy}
        placeholder="카테고리 이름" required maxLength={dictionaryLimits.category}
        onChange={event=>onDraft({...draft,name:event.currentTarget.value})}/>
      {draft.id&&<button className="button secondary" type="button" disabled={busy} onClick={()=>onDraft({})}>취소</button>}
      <button className="button primary" type="submit" disabled={busy||!draft.name?.trim()}>
        {draft.id?<Pencil size={14} aria-hidden="true"/>:<Plus size={14} aria-hidden="true"/>}{draft.id?'저장':'추가'}
      </button>
    </form>
    {categories.length?<ul className="dictionary-category-list" aria-label="저장한 카테고리">
      {categories.map(category=><li key={category.id}>
        <span>{category.name}</span>
        <div className="dictionary-entry-actions">
          <button type="button" aria-label={category.name+' 카테고리 수정'} disabled={busy}
            onClick={()=>{onDraft(category);categoryInput.current?.focus();}}>
            <Pencil size={14} aria-hidden="true"/>수정
          </button>
          <button type="button" aria-label={category.name+' 카테고리 삭제'} disabled={busy} onClick={()=>onDelete(category)}>
            <Trash2 size={14} aria-hidden="true"/>삭제
          </button>
        </div>
      </li>)}
    </ul>:<p className="dictionary-muted">디자인, 모델링, 분석 등 원하는 카테고리를 추가하세요.</p>}
  </>;
}

function ConnectedDictionary({api}: {api:NonNullable<typeof window.flowrium>}) {
  const [result,setResult]=useState<QueryResult>();
  const [loadError,setLoadError]=useState<{request:DictionaryQuery; message:string}>();
  const [retry,setRetry]=useState(0);
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState<string>();
  const [offset,setOffset]=useState(0);
  const [draft,setDraft]=useState<EntryDraft>(emptyDraft);
  const [categoryDraft,setCategoryDraft]=useState<Partial<DictionaryCategory>>({});
  const [expanded,setExpanded]=useState<string>();
  const [editor,setEditor]=useState<Editor>();
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const writing=useRef(false);
  const helpId=useId();

  const request=useMemo<DictionaryQuery>(()=>({
    search:query, categoryId:filter===uncategorized?null:filter, offset,
  }),[query,filter,offset]);
  const state=result?.state;
  const ready=result?.request===request;
  const requestError=loadError?.request===request?loadError.message:'';
  const names=useMemo(()=>new Map(state?.categories.map(category=>[category.id,category.name])),[state?.categories]);

  useEffect(()=>{
    let current=true;
    const timer=setTimeout(()=>{
      api.dictionaryState(request).then(value=>{
        if (!current) return;
        if (offset && !value.entries.length) setOffset(0);
        else setResult({request,state:value});
      }).catch(reason=>{
        if (current) setLoadError({request,message:cleanError(reason,'사전을 불러오지 못했습니다.')});
      });
    },request.search?100:0);
    return ()=>{current=false;clearTimeout(timer);};
  },[api,request,offset,retry]);

  async function mutate(change:Change, message:string) {
    if (!state || !ready || writing.current) return false;
    writing.current=true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const deletingFilter=change.action==='category-delete'&&filter===change.id;
      const view=deletingFilter?{...request,categoryId:undefined,offset:0}:request;
      const next=await api.dictionaryAction({...change,revision:state.revision},view);
      setResult({request:view,state:next});
      if (deletingFilter) {
        setFilter(undefined);
        setOffset(0);
      } else if (offset && !next.entries.length) setOffset(0);
      if (change.action==='category-delete') {
        setDraft(previous=>previous.categoryId===change.id?{...previous,categoryId:null}:previous);
      }
      setNotice(message);
      return true;
    } catch(reason) {
      setError(cleanError(reason,'사전을 변경하지 못했습니다.'));
      // 다른 곳에서 바뀐 목록을 다시 읽고 작성 중인 입력을 보존합니다.
      await api.dictionaryState(request).then(next=>setResult({request,state:next})).catch(()=>{});
      return false;
    } finally {
      writing.current=false;
      setBusy(false);
    }
  }

  async function submitNew(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term=draft.term.trim();
    if (term && await mutate({action:'save',entry:{...draft,term}},'단어를 저장했습니다.')) {
      setDraft({...emptyDraft,categoryId:draft.categoryId});
    }
  }

  async function submitEdit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editor?.kind!=='edit' || !editor.draft.term.trim()) return;
    const entry={...editor.draft,id:editor.entry.id,term:editor.draft.term.trim()};
    if (await mutate({action:'save',entry},'단어를 저장했습니다.')) setEditor(undefined);
  }

  async function submitCategory(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name=categoryDraft.name?.trim();
    if (!name) return;
    if (await mutate({action:'category-save',category:{id:categoryDraft.id,name}},'카테고리를 저장했습니다.')) setCategoryDraft({});
  }

  function begin(change:Editor) {
    setError('');
    setNotice('');
    setEditor(change);
  }

  function goTo(next:number) {
    setOffset(next);
    setExpanded(undefined);
  }

  function retryList() {
    setLoadError(undefined);
    setRetry(count=>count+1);
  }

  const rows=ready?state?.entries??[]:[];
  const dialogTitle=editor?.kind==='delete'?'단어를 삭제할까요?':
    editor?.kind==='category-delete'?'카테고리를 삭제할까요?':
    editor?.kind==='categories'?'카테고리 관리':'단어 수정';
  const initialFocus=editor?.kind==='edit'?'input[name="term"]':
    editor?.kind==='categories'?'input[name="category"]':'.dictionary-cancel';

  return <DictionaryPage>
    {state?<>
      <label className="dictionary-chat-setting">
        <span><strong>대화에서 사전 참고</strong><small id={helpId}>요청과 일치하는 단어와 정의를 선택한 AI에 참고 자료로 전달합니다.</small></span>
        <AnimatedSwitch aria-label="대화에서 사전 참고" aria-describedby={helpId} checked={state.includeInChat} disabled={busy||!ready}
          onChange={event=>void mutate({action:'settings',includeInChat:event.currentTarget.checked},'')}/>
      </label>

      <form className="dictionary-add-form" onSubmit={submitNew}>
        <EntryFields draft={draft} categories={state.categories} onChange={setDraft} disabled={busy}/>
        <footer><button type="submit" className="button primary" disabled={busy||!ready||!draft.term.trim()}>
          <Plus size={15} aria-hidden="true"/>추가
        </button></footer>
      </form>

      <div className="dictionary-filters">
        <label className="dictionary-search"><Search size={16} aria-hidden="true"/>
          <input type="search" aria-label="사전 검색" placeholder="단어와 정의 검색" value={query} disabled={busy} maxLength={dictionaryLimits.search}
            onChange={event=>{setQuery(event.currentTarget.value);goTo(0);}}/>
        </label>
        <select aria-label="카테고리로 검색" value={filter??''} disabled={busy}
          onChange={event=>{setFilter(event.currentTarget.value||undefined);goTo(0);}}>
          <option value="">모든 카테고리</option>
          <option value={uncategorized}>미분류</option>
          {state.categories.map(category=><option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
        <button type="button" className="button secondary" disabled={busy||!ready}
          onClick={()=>{setCategoryDraft({});begin({kind:'categories'});}}>
          <FolderCog size={15} aria-hidden="true"/>카테고리 관리
        </button>
      </div>

      {error&&!editor&&<p className="dictionary-error" role="alert">{error}</p>}
      {notice&&!editor&&<p className="dictionary-notice" role="status">{notice}</p>}
      {requestError?<div className="dictionary-empty" role="alert"><p>{requestError}</p>
        <button type="button" className="button secondary" onClick={retryList}><RefreshCw size={15} aria-hidden="true"/>다시 불러오기</button>
      </div>:!ready?<p className="dictionary-muted" role="status">사전을 불러오는 중입니다.</p>:
        rows.length?<section className="dictionary-list" aria-label="기록한 단어">
          {rows.map(entry=><article className="dictionary-entry" key={entry.id} aria-label={entry.term}>
            <div className="dictionary-entry-content">
              <h2>{entry.term}</h2>
              <div className="dictionary-entry-meta">
                {entry.categoryId&&names.has(entry.categoryId)&&<span>{names.get(entry.categoryId)}</span>}
                <time dateTime={entry.createdAt}>{dictionaryDate.format(new Date(entry.createdAt))}</time>
              </div>
            </div>
            <footer className="dictionary-entry-actions">
              {entry.definition&&<button type="button" aria-expanded={expanded===entry.id}
                onClick={()=>setExpanded(previous=>previous===entry.id?undefined:entry.id)}>
                <ChevronDown size={14} aria-hidden="true"/>{expanded===entry.id?'정의 접기':'정의 보기'}
              </button>}
              <button type="button" disabled={busy} onClick={()=>begin({kind:'edit',entry,draft:{
                term:entry.term,categoryId:entry.categoryId??null,definition:entry.definition??'',
              }})}><Pencil size={14} aria-hidden="true"/>수정</button>
              <button type="button" disabled={busy} onClick={()=>begin({kind:'delete',entry})}><Trash2 size={14} aria-hidden="true"/>삭제</button>
            </footer>
            {entry.definition&&expanded===entry.id&&<div className="dictionary-note">
              <ReactMarkdown allowedElements={noteElements} unwrapDisallowed skipHtml>{entry.definition}</ReactMarkdown>
            </div>}
          </article>)}
        </section>:<p className="dictionary-empty">{query.trim()||filter?'검색 조건에 맞는 단어가 없습니다.':'기록한 단어가 없습니다.'}</p>}
      {ready&&(offset>0||state.nextOffset!==undefined)&&<nav className="dictionary-pagination" aria-label="사전 페이지">
        <button type="button" className="button secondary" disabled={busy||!offset}
          onClick={()=>goTo(Math.max(0,offset-dictionaryLimits.pageSize))}><ChevronLeft size={15} aria-hidden="true"/>이전</button>
        <p role="status">{numberFormat.format(offset+1)}–{numberFormat.format(offset+rows.length)} / {numberFormat.format(state.total)}개</p>
        <button type="button" className="button secondary" disabled={busy||state.nextOffset===undefined}
          onClick={()=>{if(state.nextOffset!==undefined)goTo(state.nextOffset);}}>다음<ChevronRight size={15} aria-hidden="true"/></button>
      </nav>}
    </>:requestError?<div className="dictionary-empty" role="alert"><p>{requestError}</p>
      <button type="button" className="button secondary" onClick={retryList}><RefreshCw size={15} aria-hidden="true"/>다시 불러오기</button>
    </div>:<LoadingProgress label="사전을 불러오는 중입니다."/>}

    <MotionOverlay open={Boolean(editor)} onClose={busy?undefined:()=>setEditor(undefined)} label={dialogTitle}
      className="personal-dictionary-dialog" initialFocus={initialFocus}>
      <header className="dictionary-dialog-head"><h2>{dialogTitle}</h2><CloseButton disabled={busy} onClick={()=>setEditor(undefined)}/></header>
      {editor?.kind==='edit'&&<form className="dictionary-form" onSubmit={submitEdit}>
        <EntryFields editing draft={editor.draft} categories={state?.categories??[]}
          onChange={draft=>setEditor({...editor,draft})} disabled={busy}/>
        {error&&<p className="dictionary-error" role="alert">{error}</p>}
        <footer className="dictionary-dialog-actions">
          <button type="button" className="button secondary dictionary-cancel" disabled={busy} onClick={()=>setEditor(undefined)}>취소</button>
          <button type="submit" className="button primary" disabled={busy||!ready||!editor.draft.term.trim()}>{busy?'저장 중':'저장'}</button>
        </footer>
      </form>}
      {editor?.kind==='categories'&&<>
        <CategoryFields categories={state?.categories??[]} draft={categoryDraft} busy={busy||!ready}
          onDraft={setCategoryDraft} onDelete={category=>begin({kind:'category-delete',category})} onSubmit={submitCategory}/>
        {error&&<p className="dictionary-error" role="alert">{error}</p>}
        {notice&&<p className="dictionary-notice" role="status">{notice}</p>}
      </>}
      {(editor?.kind==='delete'||editor?.kind==='category-delete')&&<>
        <p className="dictionary-delete-text">{editor.kind==='delete'?<>‘{editor.entry.term}’ 단어를 사전에서 삭제합니다.</>:
          <>‘{editor.category.name}’ 카테고리를 삭제합니다. 포함된 단어는 미분류로 이동합니다.</>}</p>
        {error&&<p className="dictionary-error" role="alert">{error}</p>}
        <footer className="dictionary-dialog-actions">
          <button type="button" className="button secondary dictionary-cancel" disabled={busy}
            onClick={()=>setEditor(editor.kind==='category-delete'?{kind:'categories'}:undefined)}>취소</button>
          <button type="button" className="dictionary-delete" disabled={busy||!ready} onClick={async()=>{
            if (editor.kind==='category-delete') {
              if (await mutate({action:'category-delete',id:editor.category.id},'카테고리를 삭제했습니다.')) {
                setCategoryDraft({});
                setEditor({kind:'categories'});
              }
            } else if (await mutate({action:'delete',id:editor.entry.id},'단어를 삭제했습니다.')) setEditor(undefined);
          }}><Trash2 size={14} aria-hidden="true"/>{busy?'삭제 중':'삭제'}</button>
        </footer>
      </>}
    </MotionOverlay>
  </DictionaryPage>;
}

export default function PersonalDictionary({authenticated}: {authenticated:boolean}) {
  const api=window.flowrium;
  if (!authenticated || !api) return <DictionaryPage>
    <p className="dictionary-empty">{api?'ChatGPT 계정을 연결하면 사전을 사용할 수 있습니다.':'Flowrium 데스크톱에서 사전을 사용할 수 있습니다.'}</p>
  </DictionaryPage>;
  return <ConnectedDictionary api={api}/>;
}
