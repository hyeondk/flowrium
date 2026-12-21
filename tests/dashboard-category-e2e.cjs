const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { Store } = require('../electron/store.cjs');
const {settledLayout}=require('./shell-test-helpers.cjs');

async function verifyCardReorder(page, cards) {
  const selector = '.pf-project-entries [data-project-sort-id]';
  const ids = await cards.locator('[data-project-sort-id]').evaluateAll(rows=>rows.map(row=>row.dataset.projectSortId));
  const [first,second,third,last]=ids;
  const card=id=>cards.locator('[data-project-sort-id="'+id+'"]');
  const currentOrder=expected=>page.waitForFunction(({selector,expected})=>
    [...document.querySelectorAll(selector)].map(row=>row.dataset.projectSortId).join()===expected.join(),{selector,expected});
  const center=async id=>{
    const box=await card(id).boundingBox();
    assert(box);
    return {x:box.x+box.width/2,y:box.y+box.height/2};
  };
  const held=(id)=>card(id).and(page.locator('[data-project-drag="moving"]')).waitFor();
  const settle=()=>settledLayout(cards);
  await settle();
  await card(last).hover();
  const origin=await center(last), target=await center(first);
  assert(origin.y>target.y,'시작과 대상은 서로 다른 행');
  await page.mouse.move(origin.x,origin.y);
  await page.mouse.down();
  await held(last);
  await page.mouse.move(target.x,target.y,{steps:8});
  await page.waitForFunction(({selector,last,first,target})=>{
    const cards=[...document.querySelectorAll(selector)];
    const box=id=>cards.find(e=>e.dataset.projectSortId===id).getBoundingClientRect();
    const source=box(last), neighbor=box(first);
    return Math.hypot(source.x+source.width/2-target.x,source.y+source.height/2-target.y)<14
      && Math.hypot(neighbor.x+neighbor.width/2-target.x,neighbor.y+neighbor.height/2-target.y)>18;
  },{selector,last,first,target}).catch(async error=>{
    const rows=await cards.locator('[data-project-sort-id]').evaluateAll(nodes=>nodes.map(row=>({
      id:row.dataset.projectSortId,phase:row.dataset.projectDrag,top:row.getBoundingClientRect().top,
      left:row.getBoundingClientRect().left,translate:getComputedStyle(row).translate,
    })));
    throw new Error('드래그 중 카드 위치 '+JSON.stringify({origin,target,rows}),{cause:error});
  });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await currentOrder(ids);
  await settle();
  const canceled=await center(last);
  assert(Math.hypot(canceled.x-origin.x,canceled.y-origin.y)<1,
    '취소하면 원래 자리로 복귀 '+JSON.stringify({origin,canceled}));
  await page.mouse.move(origin.x,origin.y);await page.mouse.down();await held(last);
  await page.mouse.move(target.x+18,target.y+12,{steps:8});await page.mouse.up();
  assert.equal(await card(last).getAttribute('data-project-drag'),'settling');
  await currentOrder([last,first,second,third]);
  await settle();
  const placed=await center(last);
  assert(Math.hypot(placed.x-target.x,placed.y-target.y)<1,'놓으면 대상의 자리에 맞춰짐');
  assert.equal(await page.locator('.pf-portfolio-dashboard').count(),1,'드래그가 프로젝트 열기로 이어지지 않음');

  const client=await page.context().newCDPSession(page);
  try {
    await client.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    const from=await center(last),to=await center(third);
    const touch=(type,point)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:point?[point]:[]});
    await touch('touchStart',from);await held(last);
    await touch('touchMove',{x:(from.x+to.x)/2,y:(from.y+to.y)/2});
    await touch('touchMove',to);await touch('touchEnd');
    await currentOrder(ids);
    await settle();
  } finally {
    await client.send('Emulation.setTouchEmulationEnabled',{enabled:false});
    await client.detach();
  }
  const openButton=card(first).locator('.pf-project-entry');
  await openButton.focus();await page.keyboard.press('Alt+ArrowRight');
  await currentOrder([second,first,third,last]);await settle();
  assert(await openButton.evaluate(node=>node===document.activeElement),'키보드로 이동해도 카드 초점을 유지');
  await page.keyboard.press('Alt+ArrowLeft');await currentOrder(ids);await settle();
  console.log('대시보드 카드 / 2차원 포인터 추종 / 이웃 카드 자리 확보 / Escape 복귀 / 마우스·터치 드롭과 키보드 재정렬 통과');
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-dashboard-categories-'));
  const profile = path.join(temp,'profile');
  let app;
  try {
    const store = new Store(profile);
    await store.load();
    const details={};
    require('../electron/project-details.cjs').registerProjectDetails((name,handler)=>details[name]=handler,store);
    await store.saveSettings({codexPath:path.join(__dirname,'backend-fake-codex.cjs')});
    for (const name of ['산책 안내서','독서 모임','겨울 지도','계절의 기록']) {
      const folder = path.join(temp, name);
      await fs.mkdir(folder);
      const project = await store.addProject(folder);
      if(name==='겨울 지도')await details.updateProjectDetails(project.id,null,{action:'category',category:'현장 조사'});
      if(name==='독서 모임')await details.updateProjectDetails(project.id,null,{action:'details',owner:'이도윤',goal:'하반기 북클럽',dueDate:''});
      await store.createSession(project.id,{title:name+' 초안'});
    }
    const env = {...process.env, FLOWRIUM_USER_DATA:profile, CODEX_HOME:path.join(temp,'codex')};
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    app = await _electron.launch({args:[root], env});
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    await page.setViewportSize({width:1440,height:900});
    await app.evaluate(({app,BrowserWindow})=>{app.focus({steal:true});BrowserWindow.getAllWindows()[0].focus();});
    const cards = page.locator('.pf-project-entries');
    const recent = page.locator('.pf-recent-cards');
    const summary = page.locator('.pf-dashboard-summary');
    const entries=cards.locator('.pf-project-entry');
    await entries.nth(3).waitFor();
    assert.equal(await page.locator('.dashboard-back').count(),0);
    const cols = list => list.evaluate(node=>getComputedStyle(node).gridTemplateColumns.split(' ').length);
    assert.equal(await cols(cards),3);
    assert.equal(await cols(recent),2);
    assert.equal(await cols(summary),3);
    const summaryGeometry = await summary.evaluate(node => ({height:node.getBoundingClientRect().height, rows:[...node.children].map(row => {
      const label=row.querySelector('span').getBoundingClientRect(), value=row.querySelector('strong').getBoundingClientRect();
      return {sameLine:Math.abs(label.top+label.height/2-value.top-value.height/2)<1,numberAtEnd:value.right>label.right};
    })}));
    assert(summaryGeometry.height>=44 && summaryGeometry.height<=50,JSON.stringify(summaryGeometry));
    assert(summaryGeometry.rows.every(row=>row.sameLine && row.numberAtEnd),JSON.stringify(summaryGeometry));
    const recentGeometry = await recent.locator('.pf-row').evaluateAll(nodes=>nodes.map(node=>{
      const style=getComputedStyle(node);
      return {height:node.getBoundingClientRect().height,border:parseFloat(style.borderTopWidth),
        radius:style.borderTopLeftRadius,devicePixel:1/devicePixelRatio};
    }));
    assert(recentGeometry.every(row=>row.height>=46&&row.height<=52&&row.border>=.5&&
      row.border<=Math.max(1,row.devicePixel)+.05&&row.radius==='8px'),JSON.stringify(recentGeometry));
    const geometry = await entries.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top));
    assert.deepEqual(geometry.slice(0,3),[geometry[0],geometry[0],geometry[0]]);
    assert(geometry[3]>geometry[2]);
    const headerGeometry = await cards.locator('.pf-project-card').evaluateAll(nodes=>nodes.map(card=>{
      const phase=card.querySelector('.pf-project-phase');
      const gear=card.querySelector('.pf-project-settings');
      const folder=card.querySelector('.pf-project-symbol');
      const arrow=card.querySelector('.pf-project-card-foot svg');
      const bounds=card.getBoundingClientRect();
      const center=node=>{const box=node.getBoundingClientRect();return box.y+box.height/2;};
      const centerX=node=>{const box=node.getBoundingClientRect();return box.x+box.width/2;};
      return [Math.abs(center(phase)-center(gear)),Number(getComputedStyle(phase).fontWeight),
        Math.abs(centerX(arrow)-centerX(gear)),Math.abs(centerX(folder)+centerX(gear)-bounds.left-bounds.right)];
    }));
    assert(headerGeometry.every(([offset,weight,column,mirrored])=>offset<.5&&weight>=700&&column<1&&mirrored<1),JSON.stringify(headerGeometry));
    assert.deepEqual(await page.locator('.dashboard-heading-actions > button').evaluateAll(nodes=>
      [nodes.map(node=>node.offsetHeight), getComputedStyle(nodes[0].parentElement).columnGap]),
      [[36,36],'8px']);
    await verifyCardReorder(page,cards);
    const search = page.getByRole('textbox',{name:'프로젝트 검색',exact:true});
    assert(await search.evaluate(input=>{
      const style=getComputedStyle(input),context=document.createElement('canvas').getContext('2d');
      context.font=style.font;
      return context.measureText(input.placeholder).width<=input.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
    }),'검색 안내 문구가 전체 표시되어야 합니다.');
    const searchBorders = await search.evaluate(input=>({
      widths:[input,input.parentElement].map(node=>parseFloat(getComputedStyle(node).borderTopWidth)),
      devicePixel:1/devicePixelRatio,
    }));
    const [innerBorder,outerBorder]=searchBorders.widths;
    assert(innerBorder===0&&outerBorder>=.5&&outerBorder<=Math.max(1,searchBorders.devicePixel)+.05,JSON.stringify(searchBorders));
    await search.focus();
    assert.equal(await search.evaluate(n=>getComputedStyle(n).boxShadow),'none');
    assert.equal(await search.evaluate(n=>getComputedStyle(n.parentElement).boxShadow),'none');
    await search.fill('산책');assert.equal(await entries.count(),1);
    assert.equal(await entries.locator('mark').textContent(),'산책');
    await search.fill('산챙 안내서');
    assert.equal(await entries.count(),1);
    assert.match(await entries.first().textContent(),/산책 안내서/);
    await page.getByRole('region',{name:'비슷한 검색어'}).getByRole('button',{name:'산책 안내서',exact:true}).click();
    assert.equal(await entries.locator('mark').textContent(),'산책 안내서');
    await search.fill('이도윤');assert.equal(await entries.count(),1);
    assert.equal(await entries.locator('mark').textContent(),'이도윤');
    assert.match(await entries.first().textContent(),/하반기 북클럽/);
    await search.fill('하반기');assert.equal(await entries.count(),1);
    assert.equal(await entries.locator('mark').textContent(),'하반기');
    await search.fill('아무말그대로');assert.equal(await entries.count(),0);
    await page.getByText('검색 결과가 없습니다. 다른 검색어를 입력해 보세요.',{exact:true}).waitFor();
    await search.fill('');
    await page.getByRole('button',{name:'새 프로젝트',exact:true}).click();
    const scaffold=page.getByRole('checkbox',{name:'규칙과 디자인, 회의록 폴더 만들기'});
    await scaffold.waitFor();
    assert.match(await scaffold.getAttribute('aria-describedby'),/scaffold$/);
    assert.match(await page.locator('.pf-option .pf-field-help').first().textContent(),/docs 아래에 규칙 \/ 디자인 \/ 회의록 폴더/);
    await page.locator('.pf-form').getByRole('button',{name:'취소',exact:true}).click();
    await entries.nth(3).waitFor();
    const card = entries.filter({hasText:'산책 안내서'});
    const settings = cards.getByRole('button',{name:'산책 안내서 프로젝트 설정',exact:true});
    const menu = page.getByRole('menu',{name:'항목 메뉴',exact:true});
    assert.equal(await cards.locator('.pf-project-settings').count(),await entries.count());
    await card.click({button:'right'});
    assert.equal(await menu.count(),0,'보조 클릭은 프로젝트 메뉴를 열지 않음');
    await settings.click();
    await menu.waitFor();
    assert.equal(await settings.getAttribute('aria-expanded'),'true');
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),
      ['프로젝트 열기','카테고리 관리','프로젝트 삭제…','휴지통 열기']);
    await settings.click();
    await menu.waitFor({state:'hidden'});
    await settings.focus();await page.keyboard.press('Space');
    await menu.getByRole('menuitem',{name:'프로젝트 열기',exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
    assert(await settings.evaluate(button=>button===document.activeElement));
    await page.keyboard.press('Enter');
    await menu.waitFor();
    const anchorBounds=await settings.boundingBox(),menuBounds=await menu.boundingBox();
    assert(menuBounds.x>0 && (menuBounds.y>=anchorBounds.y || menuBounds.y+menuBounds.height<=anchorBounds.y+1),
      '키보드로 열어도 버튼에 맞춰 메뉴를 배치');
    await page.getByRole('menuitem',{name:'카테고리 관리'}).click();
    const editor = page.getByRole('region',{name:'프로젝트 카테고리 관리'});
    const input = editor.getByRole('combobox',{name:'카테고리 이름',exact:true});
    assert.equal(await editor.getByRole('button',{name:'저장',exact:true}).count(),0);
    await input.fill('현장 조사');
    await input.press('Enter');
    const hex=editor.getByRole('textbox',{name:'카테고리 색상 코드'});
    await hex.fill('#18354D');
    await hex.press('Enter');
    await editor.getByText('같은 카테고리의 프로젝트 색을 저장했습니다.').waitFor();
    await page.getByRole('button',{name:'설정 닫기',exact:true}).click();
    await card.locator('.pf-category').filter({hasText:'현장 조사'}).waitFor();
    await page.reload();await card.locator('.pf-category').filter({hasText:'현장 조사'}).waitFor();
    for(const title of ['산책 안내서','겨울 지도']){
      const tinted=entries.filter({hasText:title});
      await page.waitForFunction(title=>[...document.querySelectorAll('.pf-project-card[data-project-category=custom]')]
        .some(node=>node.textContent.includes(title)),title);
      assert.equal(await tinted.evaluate(button=>getComputedStyle(button).backgroundColor),'rgb(24, 53, 77)');
      assert.equal(await tinted.locator('.pf-project-name').evaluate(title=>getComputedStyle(title).color),'rgb(255, 255, 255)');
    }
    const categoryGeometry = await card.evaluate(node=>{
      const category=node.querySelector('.pf-category'), title=node.querySelector('.pf-project-name');
      return {front:category.getBoundingClientRect().bottom<=title.getBoundingClientRect().top,font:parseFloat(getComputedStyle(category).fontSize),weight:Number(getComputedStyle(category).fontWeight),wrap:getComputedStyle(category).wordBreak};
    });
    assert(categoryGeometry.front && categoryGeometry.font>=12 && categoryGeometry.font<=13 && categoryGeometry.weight>=700 && categoryGeometry.wrap==='keep-all',JSON.stringify(categoryGeometry));
    await page.setViewportSize({width:1024,height:900});
    assert.equal(await cols(summary),3);
    assert(await summary.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    await page.setViewportSize({width:1440,height:900});
    if (process.env.FLOWRIUM_DASHBOARD_SCREENSHOT) {
      await page.evaluate(() => document.fonts.ready);
      await summary.evaluate(node => node.closest('.pf-page').scrollTo({top:0,behavior:'instant'}));
      await page.mouse.move(0,0);
      await page.waitForTimeout(260);
      const shot = await app.evaluate(async ({BrowserWindow}) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
      await fs.writeFile(process.env.FLOWRIUM_DASHBOARD_SCREENSHOT, Buffer.from(shot, 'base64'));
    }
    await card.click();
    const back = page.locator('.project-document-toolbar').getByRole('button',{name:'대시보드로 돌아가기',exact:true});
    await back.waitFor();
    const backGeometry = await back.evaluate(button=>{
      const style=getComputedStyle(button);
      const center=element=>{const rect=element.getBoundingClientRect();return rect.y+rect.height/2;};
      return {border:parseFloat(style.borderTopWidth),radius:parseFloat(style.borderTopLeftRadius),delta:Math.abs(center(button.querySelector('svg'))-center(button.querySelector('span')))};
    });
    assert(backGeometry.border>0&&backGeometry.radius>=7&&backGeometry.delta<1,JSON.stringify(backGeometry));
    await back.click();
    await card.waitFor();
    assert.equal(await page.locator('.dashboard-back').count(),0);
    await card.click();
    await page.getByRole('button',{name:'프로젝트 메뉴',exact:true}).click();
    await page.getByRole('navigation',{name:'프로젝트 상세 탭'}).getByRole('button',{name:'프로젝트 설정'}).click();
    await page.getByRole('button',{name:/현장 조사 \/ 카테고리 관리/}).click();
    assert.equal(await input.inputValue(),'현장 조사');
    await input.fill('');
    const categoryOptions=editor.getByRole('listbox',{name:'카테고리 이름',exact:true});
    await categoryOptions.waitFor();
    await input.press('Escape');assert.equal(await categoryOptions.count(),0);assert(await input.evaluate(node=>node===document.activeElement));
    await input.press('ArrowDown');await categoryOptions.waitFor();
    await input.press('Tab');assert.equal(await categoryOptions.count(),0);
    await page.getByRole('button',{name:'설정 닫기',exact:true}).click();
    await page.getByRole('button',{name:/미분류 \/ 카테고리 관리/}).waitFor();
    console.log('대시보드 실제 앱 확인 / 한 줄 요약 '+summaryGeometry.height+'px / 프로젝트 3열 / 최근 업무 2열 테두리 '+recentGeometry[0].height+'px / 검색 외곽선과 초점 및 필터 / 앞쪽 카테고리 배지 / 좁은 화면 넘침 없음 / 우클릭 메뉴 제거 / 프로젝트 설정 버튼과 키보드 조작 / 카테고리 저장 및 재실행 보존 통과');
  } finally {
    await app?.close();
    await fs.rm(temp,{recursive:true,force:true,maxRetries:3});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
