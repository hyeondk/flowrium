import MarkdownIt from './markdown-engine.js';

const parser=new MarkdownIt({html:false});
const attached=new WeakMap();
const undoByScope=new WeakMap();
const listPrefix=/^([ \t]*)(?:(\d{1,9})([.)])|([-+*]))[ \t]+/;
const startMarker=/^ {0,3}(?:(\d{1,9})[.)]|[-+*])$/;
const blockTags=new Set(['DIV','P','H1','H2','H3','H4','H5','H6','BLOCKQUOTE','PRE']);
const marks={STRONG:'**',B:'**',EM:'*',I:'*',S:'~~',DEL:'~~',STRIKE:'~~',CODE:'`'};
const formatting={bold:'bold',italic:'italic',orderedList:'insertOrderedList',unorderedList:'insertUnorderedList'};
const editorAttributes=['aria-label','aria-labelledby','aria-describedby','aria-controls','aria-activedescendant','data-field','spellcheck','autocapitalize','autocomplete','autocorrect','enterkeyhint','inputmode'];

export function editorFor(input) {return input&&attached.get(input);}
export function focusComposer(input,options) {
  (editorFor(input)?.view||input)?.focus(options);
}

function element(tag, text) {
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  return node;
}

function renderInline(source, target) {
  if(!source)return;
  if(!/[*_`~\[\\&<]/.test(source)){target.append(source);return;}
  let parent=target;
  for(const token of parser.parseInline(source,{})[0].children) {
    switch(token.type) {
      case 'text': parent.append(token.content);break;
      case 'strong_open':
      case 'em_open':
      case 's_open': {
        const child=element(token.tag);
        parent.append(child);parent=child;
        break;
      }
      case 'strong_close':
      case 'em_close':
      case 's_close': parent=parent.parentElement;break;
      case 'code_inline': parent.append(element('code',token.content));break;
      case 'link_open': {
        const label=element('span');
        label.dataset.markdownLink=token.attrGet('href')||'';
        const title=token.attrGet('title');
        if(title)label.dataset.markdownTitle=title;
        parent.append(label);parent=label;
        break;
      }
      case 'link_close': parent=parent.parentElement;break;
      case 'image': parent.append('!['+token.content+']('+token.attrGet('src')+')');break;
      default: parent.append(token.content||token.markup||'');
    }
  }
}

function renderLines(source, originals) {
  const result=document.createDocumentFragment();
  let list, lastItem, continuation, fenced;
  for(const raw of source.split('\n')) {
    const fence=/^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
    if(fence||fenced){
      const start=!fenced;
      if(start)fenced=fence;
      else if(fence?.startsWith(fenced))fenced=undefined;
      const line=element('div',raw);
      line.dataset.markdownLiteral='';
      result.append(line);list=lastItem=continuation=undefined;
      continue;
    }
    const prefix=listPrefix.exec(raw), ordered=Boolean(prefix?.[2]);
    let row, leading='', body=raw;
    if(prefix && !/^[ \t]*(?:([-+*])\s*){3,}$/.test(raw)){
      const tag=ordered?'OL':'UL';
      const indentation=prefix[1].replace(/\t/g,'    ').length;
      while(list && indentation<list.indentation)list=list.parent;
      if(!list || list.node.tagName!==tag || indentation!==list.indentation) {
        const container=element(tag);
        if(ordered && Number(prefix[2])!==1)container.start=Number(prefix[2]);
        const nested=list && indentation>list.indentation && lastItem;
        (nested ? lastItem : list?.node.parentNode||result).append(container);
        list={node:container,indentation,parent:nested?list:list?.parent};
      }
      row=element('li');list.node.append(row);lastItem=row;
      leading=prefix[0];body=raw.slice(leading.length);continuation=list.indentation+2;
    }else if(list && lastItem && raw.trim() && raw.search(/\S/)>=continuation) {
      row=element('div');row.dataset.markdownContinuation='';
      lastItem.append(row);
      leading=raw.match(/^[ \t]+/)[0];body=raw.slice(leading.length);
    }else{
      list=lastItem=continuation=undefined;
      const heading=/^ {0,3}(#{1,6})[ \t]+/.exec(raw);
      row=element(heading?'h'+heading[1].length:'div');
      if(heading){leading=heading[0];body=raw.slice(leading.length);}
      result.append(row);
    }
    const literal=/^ *(?:-{3,}|={3,}|—{2,}) *$/.test(body);
    if(literal)row.append(body);
    else renderInline(body,row);
    if(!row.hasChildNodes())row.append(element('br'));
    originals.set(row,{raw,leading,html:row.innerHTML});
  }
  return result;
}

// Markdown coordinates remain available to existing command menus, draft paging,
// and storage. Only text nodes contribute visible character positions.
function readEditor(view, originals) {
  let value='', lines=0;
  const offsets=new Map(), locations=[];
  function point(node,index) {
    const positions=offsets.get(node)||[];
    positions[index]=value.length;
    offsets.set(node,positions);
    locations.push({node,index,at:value.length});
  }
  function startLine() {if(lines++)value+='\n';}
  function appendText(node) {
    const start=value.length;
    value+=node.data.replace(/\u00a0/g,' ');
    locations.push({node,start,end:value.length});
    offsets.set(node,start);
  }
  function content(node,literal=false) {
    if(node.nodeType===Node.TEXT_NODE){appendText(node);return;}
    if(node.nodeType!==Node.ELEMENT_NODE)return;
    if(node.tagName==='BR'){
      if(node.parentNode.childNodes.length>1)value+='\n';
      return;
    }
    const heading=/^H([1-6])$/.exec(node.tagName);
    const mark=!literal&&marks[node.tagName]||'';
    const link=!literal&&node.dataset.markdownLink;
    const from=value.length;
    if(heading)value+='#'.repeat(Number(heading[1]))+' ';
    if(link!==undefined&&link!==false)value+='[';
    value+=mark;
    const positions=locations.length, bodyStart=value.length;
    children(node,literal||node.hasAttribute('data-markdown-literal'));
    if(mark){
      const body=value.slice(bodyStart);
      if(!body.trim()){
        value=value.slice(0,from)+body;
        moveLocations(positions,position=>Math.max(from,position-mark.length));
      }else if(node.tagName==='CODE'){
        value+=mark;
      }else{
        const leading=/^[ \t]+/.exec(body)?.[0]||'', trailing=/[ \t]+$/.exec(body)?.[0]||'';
        const core=body.slice(leading.length,body.length-trailing.length), bodyEnd=value.length;
        value=value.slice(0,from)+leading+mark+core+mark+trailing;
        if(leading||trailing)moveLocations(positions,position=>position<bodyStart+leading.length?
          position-mark.length:position>bodyEnd-trailing.length?position+mark.length:position);
      }
    }
    if(link!==undefined&&link!==false){
      const title=node.dataset.markdownTitle;
      value+=']('+link+(title?' "'+title+'"':'')+')';
    }
  }
  function children(node,literal=false) {
    for(let i=0;i<node.childNodes.length;i++){
      point(node,i);content(node.childNodes[i],literal);
    }
    point(node,node.childNodes.length);
  }
  function moveLocations(from,adjust) {
    for(let i=from;i<locations.length;i++){
      const location=locations[i];
      if(location.at!==undefined){
        location.at=adjust(location.at);
        offsets.get(location.node)[location.index]=location.at;
      }else{
        location.start=adjust(location.start);location.end=adjust(location.end);
        offsets.set(location.node,location.start);
      }
    }
  }
  function row(node,prefix='',excludeBlocks=false) {
    startLine();
    const from=value.length, changes=locations.length, previous=originals.get(node);
    const boundary=excludeBlocks?[...node.childNodes].findIndex(child=>child.nodeType===Node.ELEMENT_NODE &&
      (child.tagName==='UL'||child.tagName==='OL'||child.hasAttribute('data-markdown-continuation'))):-1;
    if(previous?.leading && prefix && (previous.leading.trim()===prefix.trim() ||
      /^[-+*]$/.test(previous.leading.trim()) && prefix.trim()==='-'))prefix=previous.leading;
    value+=prefix;
    if(boundary>=0){
      for(let i=0;i<boundary;i++){point(node,i);content(node.childNodes[i]);}
      point(node,boundary);
    }else content(node);
    if(previous && boundary<0 && value.slice(from)!==previous.raw
      && (prefix||'')===(previous.leading||'').replace(/^ {0,3}#{1,6}[ \t]+$/,'') && previous.html===node.innerHTML){
      const canonical=value.slice(from), raw=previous.raw;
      let front=0, end=0;
      while(front<Math.min(raw.length,canonical.length)&&raw[front]===canonical[front])front++;
      while(end<Math.min(raw.length,canonical.length)-front&&raw.at(-1-end)===canonical.at(-1-end))end++;
      const adjust=position=>position<=from+front?position:position>=from+canonical.length-end?
        position+raw.length-canonical.length:from+Math.min(raw.length-end,position-from);
      moveLocations(changes,adjust);
      value=value.slice(0,from)+raw;
    }
    return boundary;
  }
  function visitList(node,depth) {
    const firstItem=node.firstElementChild;
    if(!depth && firstItem && !originals.has(firstItem) &&
      (node.tagName==='OL' && node.start!==1 || !firstItem.textContent.trim()) &&
      value.slice(value.lastIndexOf('\n')+1).trim())startLine();
    let number=node.start||1;
    [...node.childNodes].forEach((item,index)=>{
      if(item.nodeType!==Node.ELEMENT_NODE||item.tagName!=='LI')return;
      point(node,index);
      const start='  '.repeat(depth)+(node.tagName==='OL'?number++ +'. ':'- ');
      const boundary=row(item,start,true);
      if(boundary<0)return;
      [...item.childNodes].slice(boundary).forEach(child=>{
        if(child.tagName==='UL'||child.tagName==='OL')visitList(child,depth+1);
        else if(child.nodeType===Node.ELEMENT_NODE)row(child,'  '.repeat(depth+1));
      });
    });
    point(node,node.childNodes.length);
  }
  let inline=false;
  [...view.childNodes].forEach((node,index)=>{
    point(view,index);
    if(node.tagName==='OL'||node.tagName==='UL'){visitList(node,0);inline=false;}
    else if(blockTags.has(node.tagName)){row(node);inline=false;}
    else{
      if(!inline)startLine();
      content(node);inline=true;
    }
  });
  point(view,view.childNodes.length);
  return {value,offsets,locations};
}

function offsetFrom(snapshot,node,offset) {
  const at=snapshot.offsets.get(node);
  return Array.isArray(at)?(at[offset]??at.at(-1)??0):typeof at==='number'?at+offset:0;
}

function locate(snapshot,at,view) {
  let closest={node:view,index:0,distance:Infinity};
  for(const record of snapshot.locations) {
    if(record.start!==undefined){
      if(record.start<=at && at<=record.end)
        return [record.node,Math.min(record.node.length,at-record.start)];
      const start=at<record.start;
      const distance=start?record.start-at:at-record.end;
      if(distance<=closest.distance)
        closest={node:record.node,index:start?0:record.node.length,distance};
    }else{
      const distance=Math.abs(record.at-at);
      if(distance<closest.distance||distance===closest.distance&&
        closest.node!==record.node&&closest.node.contains(record.node))
        closest={...record,distance};
    }
  }
  return [closest.node,closest.index];
}

function replaceNativeMarks(view) {
  const selection=view.ownerDocument.getSelection();
  for(const native of view.querySelectorAll('b,i,strike')){
    const tag={B:'strong',I:'em',STRIKE:'s'}[native.tagName];
    const formatted=element(tag);
    const anchor=selection.anchorNode===native, focus=selection.focusNode===native;
    const {anchorNode,anchorOffset,focusNode,focusOffset}=selection;
    while(native.firstChild)formatted.append(native.firstChild);
    native.replaceWith(formatted);
    if(anchorNode&&focusNode&&view.contains(anchor?formatted:anchorNode)&&view.contains(focus?formatted:focusNode))
      selection.setBaseAndExtent(anchor?formatted:anchorNode,anchorOffset,focus?formatted:focusNode,focusOffset);
  }
}

function cleanPaste(html) {
  const destination=element('div');
  const allowed=new Set([...blockTags,'UL','OL','LI','BR','STRONG','B','EM','I','S','DEL','STRIKE','CODE']);
  const visit=(source,target)=>{
    for(const node of source.childNodes){
      if(node.nodeType===Node.TEXT_NODE){target.append(node.data);continue;}
      if(node.nodeType!==Node.ELEMENT_NODE||['SCRIPT','STYLE','IFRAME','OBJECT','SVG','TEMPLATE'].includes(node.tagName))continue;
      if(!allowed.has(node.tagName)){visit(node,target);continue;}
      const next=element(({B:'strong',I:'em',STRIKE:'s',DEL:'s'})[node.tagName]||node.tagName.toLowerCase());
      if(node.tagName==='OL'&&node.start!==1)next.start=node.start;
      visit(node,next);target.append(next);
    }
  };
  visit(new DOMParser().parseFromString(html,'text/html').body,destination);
  return destination.innerHTML;
}

function copyKeyboard(event) {
  return new KeyboardEvent('keydown',{
    bubbles:true,cancelable:true,key:event.key,code:event.code,location:event.location,
    repeat:event.repeat,isComposing:event.isComposing,keyCode:event.keyCode,
    metaKey:event.metaKey,ctrlKey:event.ctrlKey,shiftKey:event.shiftKey,altKey:event.altKey,
  });
}

export function attachComposerMarkdown(input, view, scope=input) {
  const frame=view.parentElement;
  const controller=new AbortController();
  const {signal}=controller;
  const originalAttributes=new Set([...view.attributes].map(attribute=>attribute.name));
  const setValue=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;
  const edits=undoByScope.get(scope)||{items:[],index:-1};
  let originals=new WeakMap(),snapshot,source,composing=false,transacting=false,notifying=false;
  let savedSelection,previousInput,pendingMarker,manualItalic,replacingAll=false;
  view.classList.add('markdown-editor');
  view.removeAttribute('aria-hidden');
  view.setAttribute('role','textbox');
  view.setAttribute('aria-multiline','true');
  frame.dataset.richEditor='true';
  input.tabIndex=-1;

  // A keydown, its beforeinput and selection events often use the same DOM.
  const contentChanged=records=>records.some(record=>record.type!=='attributes'||record.target!==view);
  const contentObserver=new MutationObserver(records=>{if(contentChanged(records))snapshot=undefined;});
  contentObserver.observe(view,{subtree:true,childList:true,characterData:true,attributes:true});
  function editorSnapshot() {
    if(contentChanged(contentObserver.takeRecords()))snapshot=undefined;
    return snapshot??=readEditor(view,originals);
  }

  function attributes() {
    for(const name of editorAttributes){
      if(originalAttributes.has(name)|| (name.startsWith('aria-')&&view.hasAttribute(name)&&!input.hasAttribute(name)))continue;
      const value=input.getAttribute(name);
      if(view.getAttribute(name)===value)continue;
      if(value===null)view.removeAttribute(name);else view.setAttribute(name,value);
    }
    if(!originalAttributes.has('data-placeholder'))view.dataset.placeholder=input.placeholder;
    if(input.disabled)view.setAttribute('aria-disabled','true');else view.removeAttribute('aria-disabled');
    if(input.readOnly)view.setAttribute('aria-readonly','true');else view.removeAttribute('aria-readonly');
    const editable=String(!input.disabled&&!input.readOnly), tabindex=input.disabled?-1:0;
    if(view.contentEditable!==editable)view.contentEditable=editable;
    if(view.tabIndex!==tabindex)view.tabIndex=tabindex;
  }

  function selection(snapshot=editorSnapshot()) {
    const range=view.ownerDocument.getSelection();
    if(!range.rangeCount||!view.contains(range.anchorNode)||!view.contains(range.focusNode))
      return savedSelection||{start:input.selectionStart,end:input.selectionEnd};
    const anchor=offsetFrom(snapshot,range.anchorNode,range.anchorOffset);
    const focus=offsetFrom(snapshot,range.focusNode,range.focusOffset);
    return {start:Math.min(anchor,focus),end:Math.max(anchor,focus)};
  }

  function setSelectionRange(start,end=start) {
    const snapshot=editorSnapshot();
    const [left,i]=locate(snapshot,start,view),[right,j]=locate(snapshot,end,view);
    view.ownerDocument.getSelection().setBaseAndExtent(left,i,right,j);
    input.setSelectionRange(start,end);
    savedSelection={start,end};
  }

  function paint(value,range) {
    originals=new WeakMap();
    snapshot=undefined;
    view.replaceChildren(renderLines(value,originals));
    if(range&&view.ownerDocument.activeElement===view)setSelectionRange(range.start,range.end);
    view.toggleAttribute('data-empty',!value);
    if(!value)resetTypingStyle();
  }

  function resetTypingStyle() {
    if(view.ownerDocument.activeElement!==view)return;
    transacting=true;
    try {
      for(const mark of ['bold','italic'])
        if(document.queryCommandState(mark))document.execCommand(mark);
    } finally {transacting=false;}
  }

  function refresh() {
    attributes();
    if(composing||notifying)return;
    const next=input.value;
    if(source===next)return;
    pendingMarker=manualItalic=undefined;
    const range={start:input.selectionStart,end:input.selectionEnd};
    source=next;paint(next,range);savedSelection=range;
    previousInput=undefined;
    if(edits.items[edits.index]?.source!==next){edits.items=[{source:next,range}];edits.index=0;}
  }

  function syncSelection(snapshot) {
    const range=selection(snapshot);
    savedSelection=range;
    if(input.selectionStart!==range.start || input.selectionEnd!==range.end)
      input.setSelectionRange(range.start,range.end);
    return range;
  }

  function notify(value,range,inputType) {
    if(value===input.value){
      source=value;
      return;
    }
    source=value;
    setValue.call(input,value);
    input.setSelectionRange(range.start,range.end);
    notifying=true;
    try{input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType,isComposing:composing}));}
    finally{notifying=false;}
    if(input.value!==value&&!composing)refresh();
  }

  function addHistory(value,range,inputType) {
    if(edits.items[edits.index]?.source===value)return;
    const now=performance.now();
    const merge=!composing&&previousInput?.type===inputType&&/^(insertText|deleteContentBackward|deleteContentForward)$/.test(inputType)
      && now-previousInput.at<450&&edits.index>0&&edits.index===edits.items.length-1;
    edits.items.splice(edits.index+(merge?0:1));
    edits.items.push({source:value,range});
    while(edits.items.length>32||edits.items.reduce((total,entry)=>total+entry.source.length,0)>1600000)edits.items.shift();
    edits.index=edits.items.length-1;
    previousInput={at:now,type:inputType};
  }

  function readChange(inputType='insertText',data) {
    if(transacting)return;
    if(!composing){
      replaceNativeMarks(view);
      if(!view.textContent && (replacingAll || view.querySelector('strong,em,s') &&
        !view.querySelector('li') && view.querySelectorAll('br').length<=1))
        paint('',{start:0,end:0});
    }
    replacingAll=false;
    const snapshot=editorSnapshot();
    const range=syncSelection(snapshot);
    let value=snapshot.value;
    if(input.maxLength>=0&&value.length>input.maxLength){
      if(!composing)paint(source,savedSelection);
      return;
    }
    if(!composing&&!value&&source){
      pendingMarker=manualItalic=undefined;
      resetTypingStyle();
    }
    view.toggleAttribute('data-empty',!value);
    if(!composing&&inputType==='insertText'&&data&&/(?:[\n]|[*_`~]$)/.test(data)
      && !(data==='*'&&document.queryCommandState('bold'))){
      paint(value,range);
      value=editorSnapshot().value;
    }
    if(!composing)addHistory(value,range,inputType);
    notify(value,range,inputType);
  }

  function transaction(command,value,inputType='format') {
    transacting=true;
    try{document.execCommand(command,false,value);}
    finally{transacting=false;}
    readChange(inputType);
  }

  function format(kind) {
    if(composing||input.disabled||input.readOnly||!formatting[kind])return;
    if(kind==='italic')manualItalic=undefined;
    const range=selection();
    if(view.ownerDocument.activeElement!==view){
      view.focus({preventScroll:true});setSelectionRange(range.start,range.end);
    }
    transaction(formatting[kind]);
  }

  function history(redo) {
    const next=edits.items[edits.index+(redo?1:-1)];
    if(!next)return;
    edits.index+=redo?1:-1;previousInput=undefined;
    paint(next.source,next.range);
    notify(next.source,next.range,redo?'historyRedo':'historyUndo');
  }

  function forward(event,copy) {
    syncSelection();
    input.dispatchEvent(copy);
    if(copy.defaultPrevented){
      event.preventDefault();
      refresh();
      if(view.ownerDocument.activeElement===view)setSelectionRange(input.selectionStart,input.selectionEnd);
      return false;
    }
    return true;
  }

  function caretElement() {
    const node=document.getSelection()?.anchorNode;
    return node?.nodeType===Node.ELEMENT_NODE?node:node?.parentElement;
  }

  function allSelected(caret=document.getSelection()) {
    if(!caret||caret.isCollapsed)return false;
    const visible=text=>text.replace(/[\r\n]/g,'').replace(/\u00a0/g,' ');
    return visible(caret.toString())===visible(view.textContent);
  }

  function flushPendingMarker() {
    if(!pendingMarker)return;
    const {character,range}=pendingMarker;
    pendingMarker=undefined;
    if(view.ownerDocument.activeElement===view){transaction('insertText',character,'insertText');return;}
    const snapshot=editorSnapshot();
    const [node,index]=locate(snapshot,range.start,view);
    const insertion=document.createRange();
    insertion.setStart(node,index);
    insertion.insertNode(document.createTextNode(character));
    readChange('insertText');
  }

  function makeList(line,number) {
    const caret=document.getSelection();
    caret.selectAllChildren(line);
    transacting=true;
    try {
      document.execCommand('delete');
      document.execCommand(number?'insertOrderedList':'insertUnorderedList');
      if(number){
        const inserted=caretElement()?.closest('ol');
        if(inserted)inserted.start=Number(number);
      }
    } finally {transacting=false;}
    readChange('format');
  }

  function typeMarker(event) {
    if(event.inputType!=='insertText'||!event.data||!event.cancelable)return;
    const data=event.data;
    if(!pendingMarker && !/^(?:[.)*+_-]|\*\*|__)$/.test(data))return;
    const caret=document.getSelection(), selected=caretElement();
    if(!caret?.isCollapsed||!selected||selected.closest('code,[data-markdown-literal]')){
      flushPendingMarker();return;
    }
    let row=selected===view?view:selected.closest('div,p,li,h1,h2,h3,h4,h5,h6');
    if(row===view){
      const child=view.childNodes[caret.anchorOffset]||view.lastElementChild;
      if(blockTags.has(child?.tagName)&&!child.textContent)row=child;
    }
    let before='';
    if(row?.contains(caret.anchorNode)){
      const prefix=document.createRange();
      prefix.selectNodeContents(row);prefix.setEnd(caret.anchorNode,caret.anchorOffset);
      before=prefix.toString();
    }
    const inList=Boolean(selected.closest('li'));
    if(manualItalic===data){
      event.preventDefault();format('italic');return;
    }
    if(pendingMarker){
      const old=pendingMarker;
      if(data===old.character&&old.inline){
        pendingMarker=undefined;event.preventDefault();format('bold');return;
      }
      if(data===' '&&old.line&&view.contains(old.line)){
        pendingMarker=undefined;event.preventDefault();makeList(old.line,old.number);return;
      }
      if(old.italic&&!/^\s/u.test(data)&&!/^\p{P}/u.test(data)){
        pendingMarker=undefined;format('italic');manualItalic=old.character;return;
      }
      flushPendingMarker();
      return;
    }
    if(data==='**'||data==='__'){event.preventDefault();format('bold');return;}
    const canStartList=!inList&&row&&view.contains(row)&&
      (row!==view||!view.querySelector('div,p,ol,ul,h1,h2,h3,h4,h5,h6'));
    const ordered=canStartList&&/^(\d{1,9})$/.test(row.textContent)&&row.textContent===before&&/^[.)]$/.test(data);
    const bullet=canStartList&&!row.textContent.trim()&&/^[*+-]$/.test(data);
    const italic=/^\s*$/.test(before)||/[\s([{>]$/u.test(before);
    const inline=(data==='*'||data==='_'&&italic)&&!/(?:^|[^\\])(?:\\\\)*\\$/.test(before);
    if(!ordered&&!bullet&&!inline)return;
    event.preventDefault();
    pendingMarker={character:data,inline,italic:inline&&italic,range:selection(),line:ordered||bullet?row:undefined,number:ordered?row.textContent:undefined};
  }

  view.addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229||composing)return;
    if(pendingMarker){
      if(event.key==='Backspace'||event.key==='Escape'){
        pendingMarker=undefined;event.preventDefault();event.stopPropagation();return;
      }
      if(event.key.length!==1&&event.key!=='Shift'&&event.key!=='Control'&&event.key!=='Meta'&&event.key!=='Alt')flushPendingMarker();
    }
    event.stopPropagation();
    if(!forward(event,copyKeyboard(event)))return;
    if(event.key==='Enter'&&event.shiftKey&&!event.ctrlKey&&!event.metaKey&&caretElement()?.closest('li')){
      event.preventDefault();transaction('insertParagraph',undefined,'insertParagraph');return;
    }
    if(!(event.metaKey||event.ctrlKey)||event.altKey)return;
    const key=event.key.toLowerCase();
    if(key==='z'||(key==='y'&&!event.shiftKey)){
      event.preventDefault();history(key==='y'||event.shiftKey);return;
    }
    const kind=event.shiftKey?{Digit7:'orderedList',Digit8:'unorderedList'}[event.code]:{b:'bold',i:'italic'}[key];
    if(kind){event.preventDefault();format(kind);}
  },{signal});
  view.addEventListener('beforeinput',event=>{
    if(composing||event.isComposing||transacting)return;
    const caret=document.getSelection();
    replacingAll=allSelected(caret);
    const relay=new InputEvent('beforeinput',{bubbles:true,cancelable:event.cancelable,inputType:event.inputType,data:event.data});
    if(!forward(event,relay)){replacingAll=false;return;}
    if(event.inputType==='historyUndo'||event.inputType==='historyRedo'){
      event.preventDefault();history(event.inputType==='historyRedo');return;
    }
    if(event.inputType==='insertLineBreak'&&event.cancelable&&caretElement()?.closest('li')){
      event.preventDefault();transaction('insertParagraph',undefined,'insertParagraph');return;
    }
    typeMarker(event);
    if(event.defaultPrevented)return;
    if(event.inputType!=='insertText'||event.data!==' '||!event.cancelable)return;
    if(!caret?.isCollapsed)return;
    const line=caretElement()?.closest('div,p');
    if(!line||!view.contains(line)||line.closest('li,[data-markdown-literal]'))return;
    const match=startMarker.exec(line.textContent);
    if(!match)return;
    const prefix=document.createRange();prefix.selectNodeContents(line);prefix.setEnd(caret.anchorNode,caret.anchorOffset);
    if(prefix.toString()!==line.textContent)return;
    event.preventDefault();
    makeList(line,match[1]);
  },{signal});
  view.addEventListener('input',event=>{
    event.stopPropagation();readChange(event.inputType,event.data);
  },{signal});
  view.addEventListener('compositionstart',event=>{
    event.stopPropagation();
    if(pendingMarker?.italic){
      const {character}=pendingMarker;
      pendingMarker=undefined;format('italic');manualItalic=character;
    }else flushPendingMarker();
    syncSelection();composing=true;
    input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:event.data}));
  },{signal});
  view.addEventListener('compositionend',event=>{
    event.stopPropagation();composing=false;
    input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:event.data}));
    readChange('insertCompositionText');
    if(input.value!==source)refresh();
  },{signal});
  view.addEventListener('paste',event=>{
    if(event.defaultPrevented||!event.clipboardData||event.clipboardData.files.length)return;
    flushPendingMarker();
    event.stopPropagation();
    const relay=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:event.clipboardData});
    if(!forward(event,relay))return;
    const text=event.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n');
    const html=event.clipboardData.getData('text/html');
    if(!text&&!html)return;
    event.preventDefault();
    const paste=element('div');
    const rich=html&&cleanPaste(html);
    const current=selection();
    if(!source || current.start===0&&current.end===source.length ||
      allSelected()){
      if(rich)paste.innerHTML=rich;
      const value=rich?readEditor(paste,new WeakMap()).value:text;
      if(input.maxLength>=0&&value.length>input.maxLength)return;
      const next={start:value.length,end:value.length};
      paint(value,next);addHistory(value,next,'insertFromPaste');notify(value,next,'insertFromPaste');
      return;
    }
    if(text&&!rich)paste.append(renderLines(text,new WeakMap()));
    transaction('insertHTML',rich||paste.innerHTML,'insertFromPaste');
  },{signal});
  for(const type of ['copy','cut'])view.addEventListener(type,event=>{
    if(!event.clipboardData)return;
    forward(event,new ClipboardEvent(type,{bubbles:false,cancelable:true,clipboardData:event.clipboardData}));
  },{signal});
  view.addEventListener('pointerdown',()=>{flushPendingMarker();previousInput=manualItalic=undefined;input.dispatchEvent(new Event('pointerdown'));},{signal});
  view.addEventListener('blur',()=>{flushPendingMarker();previousInput=manualItalic=undefined;input.dispatchEvent(new FocusEvent('blur'));},{signal});
  document.addEventListener('selectionchange',()=>{
    const caret=view.ownerDocument.getSelection();
    if(view.ownerDocument.activeElement===view&&view.contains(caret?.anchorNode)){
      const firstLine=view.firstElementChild;
      if(frame.hasAttribute('data-composer-surface') && !composing && !source && firstLine &&
        caret.isCollapsed && caret.anchorNode===view)caret.collapse(firstLine,0);
      syncSelection();
      input.dispatchEvent(new Event('select',{bubbles:true}));
    }
  },{signal});
  input.addEventListener('input',refresh,{signal});
  input.addEventListener('flowrium-draft-window',refresh,{signal});
  const observer=new MutationObserver(attributes);
  observer.observe(input,{attributes:true,attributeFilter:[...editorAttributes,'placeholder','readonly','disabled']});
  const result={view,refresh,selection,setSelectionRange,format,focus:options=>view.focus(options),dispose(){
    controller.abort();observer.disconnect();contentObserver.disconnect();
    if(edits.items.length>1)undoByScope.set(scope,edits);else undoByScope.delete(scope);
    attached.delete(input);delete frame.dataset.richEditor;
  }};
  attached.set(input,result);
  refresh();
  return result;
}
