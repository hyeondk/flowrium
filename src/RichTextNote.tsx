import {useId, useLayoutEffect, useRef, type CSSProperties} from 'react';
import {Bold, Italic, List, ListOrdered} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import {attachComposerMarkdown} from '../electron/mobile/composer-markdown.js';
import '../electron/mobile/composer-markdown.css';
import './rich-text-note.css';

const noteElements = ['p','br','strong','em','ul','ol','li','code','pre','blockquote','hr','h1','h2','h3','h4','h5','h6'];
const noteFormats = [
  {format:'bold', label:'굵게', Icon:Bold},
  {format:'italic', label:'기울임', Icon:Italic},
  {format:'unorderedList', label:'글머리표 목록', Icon:List},
  {format:'orderedList', label:'번호 목록', Icon:ListOrdered},
] as const;

type NoteFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  maxLength: number;
  rows: number;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
};

export function RichTextNoteField({label, value, onChange, onBlur, maxLength, rows, placeholder, disabled, required}: NoteFieldProps) {
  const labelId = useId(), helpId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<ReturnType<typeof attachComposerMarkdown>>(null);

  useLayoutEffect(() => {
    if (!input.current || !host.current) return;
    const instance = attachComposerMarkdown(input.current, host.current);
    editor.current = instance;
    return () => { instance.dispose(); editor.current = null; };
  }, []);
  useLayoutEffect(() => { editor.current?.refresh(); }, [value, disabled, maxLength, placeholder]);

  return <div className="rich-note-field" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) onBlur?.();
  }}>
    <label id={labelId} onClick={() => { if (!disabled) editor.current?.focus(); }}>{label}</label>
    <div className="markdown-input" style={{'--rich-note-rows': rows} as CSSProperties}>
      <textarea ref={input} value={value} rows={rows} maxLength={maxLength} hidden
        placeholder={placeholder} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}/>
      <div className="markdown-editor rich-note-editor" ref={host} aria-labelledby={labelId} aria-describedby={helpId}
        aria-required={required || undefined}/>
    </div>
    <div className="rich-note-toolbar" role="group" aria-label={`${label} 서식`}>
      {noteFormats.map(({format, label, Icon}) => <button key={format} type="button" aria-label={label} title={label}
        disabled={disabled} onPointerDown={event => event.preventDefault()} onClick={() => editor.current?.format(format)}>
        <Icon size={16} aria-hidden="true"/>
      </button>)}
    </div>
    <span id={helpId} className="rich-note-help">
      Command 또는 Control과 B를 누르면 굵게, I를 누르면 기울임으로 표시합니다.
      번호나 별표, 하이픈 뒤에 공백을 입력하면 목록을 시작합니다.
    </span>
  </div>;
}

export function RichTextNoteBody({text, className = '', role}: {text: string; className?: string; role?: 'status' | 'alert'}) {
  return <div className={`rich-note-body ${className}`} role={role}>
    <ReactMarkdown allowedElements={noteElements} unwrapDisallowed>{text}</ReactMarkdown>
  </div>;
}
