const assert=require('node:assert/strict');

const {editorValue}=require('./shell-test-helpers.cjs');

async function pasteEditor(input,source) {
  return input.evaluate((surface,value)=>{
    surface.focus();
    document.getSelection().selectAllChildren(surface);
    const backing=surface.parentElement.querySelector('textarea');
    if(backing.dataset.draftWindowed)surface.dispatchEvent(new KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true}));
    const transfer=new DataTransfer();
    transfer.setData('text/plain',value);
    const before=performance.now();
    const unhandled=surface.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
    if(unhandled)throw Error('붙여넣기 이벤트를 처리하지 않았습니다.');
    return performance.now()-before;
  },source);
}

async function editorDigest(input) {
  return input.evaluate(async surface=>{
    const backing=surface.parentElement.querySelector('textarea');
    let raw=backing.value;
    if(backing.dataset.draftWindowed) {
      const copy=new DataTransfer();
      surface.dispatchEvent(new KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true}));
      surface.dispatchEvent(new ClipboardEvent('copy',{clipboardData:copy,bubbles:true,cancelable:true}));
      raw=copy.getData('text/plain');
      surface.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    }
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw));
    return {length:raw.length,hash:Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')};
  });
}

async function checkInlineDraft(page,input,draft) {
  const shortcut=process.platform==='darwin'?'Meta':'Control';
  const value=()=>editorValue(input);
  const select=()=>input.evaluate(surface=>document.getSelection().selectAllChildren(surface));
  async function hasFormatting(selector,text) {
    const formatted=input.locator(selector);
    assert.equal(await formatted.first().textContent(),text);
    assert.equal(await formatted.first().isVisible(),true);
    const visible=await input.textContent();
    assert(!visible.includes('**'),'편집 영역에 굵게 문자가 존재하지 않습니다.');
    assert.equal(await input.locator('.md-marker').count(),0,'편집 영역에는 숨김 기호도 없습니다.');
  }
  assert.equal(await input.getAttribute('contenteditable'),'true');
  assert.equal(await input.locator('..').locator('textarea').isVisible(),false);
  assert.equal(await page.getByRole('group',{name:'입력 서식'}).count(),0);

  await input.fill('현장 자료');
  await select();
  await input.press(shortcut+'+b');
  await hasFormatting('strong','현장 자료');
  assert.equal(await value(),'**현장 자료**');
  assert(await input.evaluate(surface=>{
    const first=surface.querySelector('strong'),range=document.createRange();
    range.selectNodeContents(first);
    return Math.abs(range.getBoundingClientRect().left-surface.getBoundingClientRect().left-parseFloat(getComputedStyle(surface).paddingLeft))<=1;
  }),'첫 줄 시작에서 굵게 기호가 들여쓰기 폭을 만들지 않음');
  await input.press(shortcut+'+i');
  await hasFormatting('strong em, em strong','현장 자료');
  await input.press(shortcut+'+i');
  await hasFormatting('strong','현장 자료');
  assert.equal(await input.locator('em').count(),0);
  await input.press(shortcut+'+z');
  await hasFormatting('strong em, em strong','현장 자료');

  await input.fill('');
  await input.press(shortcut+'+b');
  assert.equal(await input.textContent(),'','단축키를 누른 직후에도 편집 영역은 비어 있습니다.');
  await page.keyboard.insertText('굵게 입력');
  await hasFormatting('strong','굵게 입력');
  await input.press('Space');
  await page.keyboard.insertText('이어서');
  await hasFormatting('strong','굵게 입력 이어서');
  await input.press('Space');
  await input.press(shortcut+'+b');
  await page.keyboard.insertText('보통 입력');
  assert.match(await value(),/\*\*굵게 입력 이어서\s*\*\*\s*보통 입력/);
  assert.equal((await input.locator('strong').textContent()).trimEnd(),'굵게 입력 이어서');
  await input.fill('');
  await input.press(shortcut+'+i');
  await page.keyboard.insertText('기울여 입력');
  await hasFormatting('em','기울여 입력');

  await input.fill('');
  await page.keyboard.type('*');
  assert.equal(await input.textContent(),'','별표를 완성하기 전에도 화면에 기호가 없습니다.');
  await page.keyboard.type('*');
  assert.equal(await input.textContent(),'','직접 친 여는 별표 두 개가 편집 영역에 나타나지 않습니다.');
  await page.keyboard.insertText('직접 굵게');
  await page.keyboard.type('**');
  await hasFormatting('strong','직접 굵게');
  assert.equal(await value(),'**직접 굵게**');

  for(const delimiter of ['*','_']){
    await input.fill('');
    await page.keyboard.type(delimiter);
    assert.equal(await input.textContent(),'','기울임을 시작하는 기호가 보이지 않습니다.');
    await page.keyboard.insertText('직접 기울임');
    await hasFormatting('em','직접 기울임');
    await page.keyboard.type(delimiter);
    assert.equal(await input.textContent(),'직접 기울임');
  }

  await input.fill('');
  const beforeBullet=await input.evaluate(surface=>{
    const selection=document.getSelection();
    return {html:surface.innerHTML,anchor:selection.anchorNode?.nodeName,offset:selection.anchorOffset};
  });
  await page.keyboard.type('-');
  assert.equal(await input.textContent(),'','목록을 시작하는 문자가 보이지 않습니다. '+JSON.stringify(beforeBullet));
  await input.press('Space');
  assert.equal(await input.locator('ul li').count(),1);
  assert.equal((await input.textContent()).trim(),'');
  await page.keyboard.insertText('목록');
  await input.press('Shift+Enter');
  assert.deepEqual(await input.locator('ul li').allTextContents(),['목록','']);
  await input.press('Shift+Enter');
  assert.deepEqual(await input.locator('ul li').allTextContents(),['목록']);
  await input.fill('');
  await page.keyboard.type('1');
  const numberEntry=await input.evaluate(surface=>{
    const selection=document.getSelection();
    return {html:surface.innerHTML,anchor:selection.anchorNode?.nodeName,offset:selection.anchorOffset};
  });
  await input.press('Period');
  assert(!((await input.textContent()).includes('1.')),'번호 목록을 확정하기 전에 구문이 보이지 않습니다. '+JSON.stringify(numberEntry));
  await input.press('Space');
  assert.equal(await input.locator('ol li').count(),1);
  await page.keyboard.insertText('첫 항목');
  await input.press('Shift+Enter');
  await page.keyboard.insertText('둘째 항목');
  assert.deepEqual(await input.locator('ol li').allTextContents(),['첫 항목','둘째 항목']);
  assert.equal(await value(),'1. 첫 항목\n2. 둘째 항목');
  await select();
  await input.press(shortcut+'+Shift+Digit8');
  assert.deepEqual(await input.locator('ul li').allTextContents(),['첫 항목','둘째 항목']);
  await input.press(shortcut+'+Shift+Digit7');
  assert.deepEqual(await input.locator('ol li').allTextContents(),['첫 항목','둘째 항목']);

  const dividerDraft='**강조**\n====\n\n——\n\n----\n\n1. 목록';
  await pasteEditor(input,dividerDraft);
  const renderedDividers=await input.innerText();
  for(const divider of ['====','——','----'])assert(renderedDividers.includes(divider),divider+' 구분 문자 표시');
  await hasFormatting('strong','강조');
  assert.equal(await value(),dividerDraft);
  await pasteEditor(input,draft);
  assert.equal(await page.getByText('서식 미리보기',{exact:true}).count(),0);
  await hasFormatting('strong','강조');
  assert.equal(await input.locator('code').first().textContent(),'코드');
  assert.equal(await value(),draft);

  const longLine='한글로 이어지는 문장 '.repeat(36)+'**강조** 직접 수정';
  await pasteEditor(input,longLine);
  await input.evaluate(surface=>{surface.scrollTop=surface.scrollHeight;});
  const point=await input.locator('strong').evaluate(word=>{
    const range=document.createRange();range.setStart(word.firstChild,1);range.setEnd(word.firstChild,2);
    const box=range.getBoundingClientRect();return {x:box.x+box.width*.12,y:box.y+box.height*.55};
  });
  await page.mouse.click(point.x,point.y);
  await page.keyboard.press('Shift+ArrowRight');
  assert.equal(await input.evaluate(()=>document.getSelection().toString()),'조');
  await page.keyboard.insertText('한');
  assert.equal(await value(),longLine.replace('강조','강한'));
  await input.press(shortcut+'+z');
  assert.equal(await value(),longLine);

  const ime=await page.context().newCDPSession(page);
  try {
    await pasteEditor(input,'**한글** ');
    await ime.send('Input.imeSetComposition',{text:'ㄱ',selectionStart:1,selectionEnd:1});
    await hasFormatting('strong','한글');
    assert.match(await input.textContent(),/ㄱ$/);
    await ime.send('Input.imeSetComposition',{text:'가',selectionStart:1,selectionEnd:1});
    await ime.send('Input.insertText',{text:'각'});
    await page.waitForFunction(()=>document.querySelector('.composer-input[contenteditable], .chat-compose [contenteditable]')?.textContent.endsWith('각'));
    assert.equal(await value(),'**한글** 각');
  }finally{await ime.detach();}

  const bulk='# 긴 문서\n'+('긴 본문 '.repeat(100)+'\n').repeat(400)+'\n**끝**';
  const elapsed=await pasteEditor(input,bulk);
  assert(elapsed<500,'대량 붙여넣기의 동기 처리 시간 '+elapsed);
  assert.equal(await value(),bulk);
  await hasFormatting('strong','끝');
  const shortLines='합성 줄\n'.repeat(8500);
  const hiddenLine=shortLines+'가'.repeat(60_000)+'🚦\n'+shortLines.repeat(2);
  await pasteEditor(input,hiddenLine);
  assert.equal(await input.locator('..').locator('textarea').getAttribute('data-draft-windowed'),'true');
  assert.equal((await editorDigest(input)).hash,require('node:crypto').createHash('sha256').update(hiddenLine).digest('hex'));
  await input.press(shortcut+'+a');
  await input.press('Backspace');
  await pasteEditor(input,draft);
  console.log('실제 편집 DOM에서 굵게·기울임·번호·글머리표, 구분선, 실행 취소, 한글 조합, 긴 초안 검증');
}
async function checkLargeDraft(page,input,verifyFailedSend,send,folder,{verifyLargeFailure=false}={}) {
  const {createHash}=require('node:crypto');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const head='  [원문 시작]\n',middle='[검증용 가운데]',tail='\n[원문 끝]  ';
  const line='줄바꿈과  공백이 있는 **강조** 입력 / 문맥 보존 확인.\n';
  const fill=count=>line.repeat(Math.ceil(count/line.length)).slice(0,count);
  const block=head+fill(1_000_000-head.length)+middle;
  const exact=block+fill(2_000_000-block.length-tail.length)+tail;
  const pasted=exact+'!';
  const original=await editorValue(input);
  const elapsed=await pasteEditor(input,pasted);
  async function persisted(value) {
    const actual=await editorDigest(input);
    assert.equal(actual.length,value.length);
    assert.equal(actual.hash,hash(value),'처음·가운데·끝과 공백을 포함한 전체 원문 보존');
    assert(await input.isVisible());
    assert.equal(await input.getAttribute('contenteditable'),'true','대형 초안도 실제 서식 편집 가능');
    assert(!((await input.textContent()).includes('**')),'현재 편집 페이지에 굵게 기호가 나타나지 않음');
  }
  await input.press(process.platform==='darwin'?'Meta+z':'Control+z');
  assert.equal(await editorValue(input),original);
  await input.press(process.platform==='darwin'?'Meta+Shift+z':'Control+Shift+z');
  await persisted(exact+'!');
  await input.press(process.platform==='darwin'?'Meta+ArrowDown':'Control+End');
  await input.press('Shift+ArrowLeft');
  await input.press('Backspace');
  await persisted(exact);
  await verifyFailedSend(exact);
  await persisted(exact);
  await pasteEditor(input,pasted);
  const originals=page.locator('.messages article.message.user, .mobile-timeline article.message[data-role="user"]').getByText(/^긴 요청 원문 \([\d.,]+MB\)$/);
  await send.click();
  await originals.first().waitFor();
  await page.waitForFunction(()=>document.querySelector('.markdown-input textarea')?.value==='');
  const fs=require('node:fs/promises'),path=require('node:path');
  const attachments=path.join(folder,'.flowrium','attachments');
  const {createReadStream} = require('node:fs');
  async function sourceCount(expected) {
    const sizes=Buffer.byteLength(expected), expectedHash=hash(expected);
    let matches=0;
    for (const dir of await fs.readdir(attachments)) {
      const file=path.join(attachments,dir,'request.txt');
      const stat=await fs.stat(file).catch(()=>null);
      if (stat?.size!==sizes) continue;
      const digest=createHash('sha256');
      for await (const chunk of createReadStream(file)) digest.update(chunk);
      if (digest.digest('hex')===expectedHash) matches++;
    }
    return matches;
  }
  assert.equal(await sourceCount(pasted),1,'실제 전송에서 전체 원문이 UTF-8 한 파일로 보존');
  const bytes=20*1024*1024+1,unit='한글 원문 '.repeat(25)+'\n';
  const oversized=unit.repeat(Math.floor(bytes/Buffer.byteLength(unit)))+'!'.repeat(bytes%Buffer.byteLength(unit));
  await send.waitFor();
  const before=await originals.count();
  await pasteEditor(input,oversized);
  await persisted(oversized);
  if (verifyLargeFailure) {
    await verifyFailedSend(oversized);
    await persisted(oversized);
    assert.equal(await sourceCount(oversized),0);
  }
  await send.click();
  await originals.nth(before).waitFor({timeout:45000});
  await page.waitForFunction(()=>document.querySelector('.markdown-input textarea')?.value==='');
  assert.equal(await originals.count(),before+1,'긴 요청은 대화 내 한 건으로 표시');
  assert.equal(await sourceCount(oversized),1,'20MiB를 넘는 원문 해시와 크기 일치');
  console.log('2,000,001자 붙여넣기',elapsed,'밀리초 / 실행 취소·다시 실행 / 2,000,000자 실패 복원 / 2,000,001자 정상 전송 및 첨부 해시 일치 / 20MiB + 1바이트 단일 메시지 전송 및 전체 SHA-256 일치');
}
module.exports={checkInlineDraft,checkLargeDraft,editorDigest,pasteEditor};
