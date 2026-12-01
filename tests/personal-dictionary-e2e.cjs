const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { expect } = require('playwright/test');
const { Store } = require('../electron/store.cjs');
const { addTrustedFixtureProject, backendFixtureAccount, setFixtureAccountLinked } = require('./project-trust-fixture.cjs');
const { closeSettings, composer, openConversation, settledLayout } = require('./shell-test-helpers.cjs');
const { closeInstalledApp } = require('./update-installed-ui.cjs');

const development = '합성배포관문';
const design = '합성기준격자';
const analysis = '합성잔존율';
const renamed = '합성재방문율';
const legacy = '예전 합성 용어';
const legacyDate = '2024-01-01T00:00:00.000Z';
const legacyText = '예전 메모도 보존합니다.';
const legacyNote = `${legacyText}\n\n<img src=x onerror="document.body.dataset.dictionaryImageRan=1">`;
const richDefinition = '**출시 기준**\n*설치 후보*\n\n1. 파일 확인\n2. 간격 확인\n\n- 해시 일치';
const oldCount = 5205;
const pin = '7913';
const firstPrompt = `${development}을 기준으로 이 배포 요청을 확인해줘. 사전 검사 켜짐.`;
const secondPrompt = `${development}을 기준으로 이 배포 요청을 확인해줘. 사전 검사 꺼짐.`;
const unrelatedPrompt = '회의실 예약 가능 시각을 확인해줘. 사전 일치 없음 검사.';
const fakeEngine = path.join(__dirname, 'backend-fake-codex.cjs');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const label = (scope, name) => scope.getByLabel(name, { exact: true });

async function recordModelRequests(application) {
  // 격리 앱에서 실제 전송 직전의 합성 요청만 기록하고, 원래 RPC는 그대로 실행한다.
  await application.evaluate(({ app }) => {
    const module = process.getBuiltinModule('node:module');
    const path = process.getBuiltinModule('node:path');
    const load = module.createRequire(path.join(app.getAppPath(), 'package.json'));
    const { CodexClient } = load('./electron/codex.cjs');
    const original = CodexClient.prototype.rawRequest;
    globalThis.dictionaryTestRequests = [];
    CodexClient.prototype.rawRequest = function (method, params, ...options) {
      if (method === 'turn/start') globalThis.dictionaryTestRequests.push(structuredClone(params));
      return original.call(this, method, params, ...options);
    };
  });
}

async function readRequest(application, prompt) {
  const matching = await application.evaluate((_, requested) => globalThis.dictionaryTestRequests
    .filter(request => request.input?.some(item => item.type === 'text' && item.text === requested)), prompt);
  assert.equal(matching.length, 1, '지정한 사용자 요청이 엔진에 한 번만 전달되어야 합니다.');
  return matching[0];
}

async function captureDictionary(app, panel, destination) {
  const bounds = await panel.evaluate(element => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return { left, top, right, bottom, width: innerWidth, height: innerHeight };
  });
  const png = await app.evaluate(async ({ BrowserWindow }, box) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
    const size = image.getSize();
    const scaleX = size.width / box.width;
    const scaleY = size.height / box.height;
    const x = Math.max(0, Math.floor(box.left * scaleX));
    const y = Math.max(0, Math.floor(box.top * scaleY));
    const right = Math.min(size.width, Math.ceil(box.right * scaleX));
    const bottom = Math.min(size.height, Math.ceil(box.bottom * scaleY));
    return image.crop({ x, y, width: right - x, height: bottom - y }).toPNG().toString('base64');
  }, bounds);
  await fs.writeFile(destination, Buffer.from(png, 'base64'));
}

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-dictionary-screen-'));
  let app;
  let page;
  try {
    const profile = path.join(temp, 'profile');
    const folder = path.join(temp, '사전 시험 프로젝트');
    await fs.mkdir(folder);
    const store = new Store(profile);
    await store.load();
    const project = await addTrustedFixtureProject(store, folder, { account: backendFixtureAccount });
    const session = await store.createSession(project.id, { title: '관련 단어 전달 확인' });
    await store.saveSettings({ codexPath: fakeEngine, theme: 'light' });
    await setFixtureAccountLinked(profile);
    const owner = createHash('sha256').update('flowrium-account:' + backendFixtureAccount.trim().toLowerCase()).digest('hex');
    const previousFile = path.join(profile, 'dictionary-' + owner + '-v1.json');
    const updatedFile = path.join(profile, 'dictionary-' + owner + '-v2.json');
    await fs.writeFile(previousFile, JSON.stringify({
      version:1, revision:2, includeInChat:true,
      entries:[{id:randomUUID(),term:legacy,memo:legacyNote,createdAt:legacyDate}],
    }));
    const env = { ...process.env, FLOWRIUM_USER_DATA: profile, CODEX_HOME: path.join(temp, 'codex') };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;

    async function launch() {
      app = await _electron.launch({ args: [path.resolve(__dirname, '..')], env, timeout: 45000 });
      page = await app.firstWindow();
      page.setDefaultTimeout(18000);
      await page.setViewportSize({ width: 1440, height: 1000 });
    }

    async function close() {
      await closeInstalledApp(app, '개인 사전 검사 앱 종료');
      app = null;
    }

    const side = () => page.locator('.workspace-side');
    async function sidebarAction(name) {
      await side().hover();
      await button(side(), name).click();
    }

    const title = () => page.getByRole('heading', { name: '개인 사전', exact: true });
    const card = (term) => page.getByRole('article', { name: term, exact: true });
    const search = () => label(page, '사전 검색');
    const reference = () => page.getByRole('switch', { name: '대화에서 사전 참고', exact: true });
    const filters = () => label(page, '카테고리로 검색');

    async function openDictionary() {
      if (!await title().isVisible()) await sidebarAction('사전');
      await title().waitFor();
      await search().waitFor();
      await label(page, '단어 입력').waitFor();
    }

    const entryDate = (term) => card(term).locator('time').getAttribute('datetime');
    async function addWord(term, {enter=false, category='미분류', definition=''} = {}) {
      const before = Date.now();
      const field = label(page, '단어 입력');
      const form = field.locator('xpath=ancestor::form');
      await label(form, '단어 카테고리').selectOption({label:category});
      if (definition) await label(form, '정의').fill(definition);
      await field.fill(term);
      if (enter) await field.press('Enter');
      else await button(page, '추가').click();
      await card(term).waitFor();
      assert.equal(await field.inputValue(), '', '단어를 추가한 직후 다음 단어를 입력할 수 있어야 합니다.');
      const date = await entryDate(term);
      const stamp = Date.parse(date);
      assert(stamp >= before && stamp <= Date.now(), '처음 추가한 날짜를 표시해야 합니다.');
      assert((await card(term).locator('time').innerText()).trim(), '추가 날짜를 화면에서 읽을 수 있어야 합니다.');
      return date;
    }

    async function manageCategories() {
      await button(page, '카테고리 관리').click();
      const dialog=page.getByRole('dialog',{name:'카테고리 관리',exact:true});
      await dialog.waitFor();
      return dialog;
    }

    async function addCategory(dialog, name) {
      const input=label(dialog,'카테고리 이름');
      await input.fill(name);
      await button(dialog,'추가').click();
      await button(dialog,name+' 카테고리 수정').waitFor();
    }

    async function setReference(enabled) {
      if ((await reference().isChecked()) !== enabled) await reference().click();
      await page.waitForFunction(expected => {
        const toggle = document.querySelector('[role=switch][aria-label="대화에서 사전 참고"]');
        return toggle?.checked === expected && !toggle.disabled;
      }, enabled);
    }

    async function send(prompt) {
      await openConversation(page, session.title);
      const stored = await page.evaluate(async id => (await window.flowrium.bootstrap())
        .sessions.find(item => item.id === id).messages.filter(message => message.role === 'assistant').length, session.id);
      await composer(page).fill(prompt);
      await composer(page).press('Enter');
      await expect.poll(() => page.evaluate(async ({ id, prompt, stored }) => {
        const messages = (await window.flowrium.bootstrap()).sessions.find(item => item.id === id).messages;
        return messages.some(message => message.role === 'user' && message.text === prompt)
          && messages.filter(message => message.role === 'assistant' && message.text.includes('확인한 결과입니다.')).length > stored;
      }, { id: session.id, prompt, stored }), { timeout: 18000 }).toBe(true);
      return readRequest(app, prompt);
    }

    await launch();
    await recordModelRequests(app);
    await button(side(), '로그아웃').waitFor();
    await openDictionary();
    await card(legacy).waitFor();
    assert.equal(await entryDate(legacy),legacyDate);
    await button(card(legacy),'정의 보기').click();
    await card(legacy).getByText(legacyText).waitFor();
    assert.equal(await card(legacy).locator('.dictionary-note img').count(),0,'기존 정의의 HTML은 실행되지 않아야 합니다.');
    let categories=await manageCategories();
    for (const name of ['개발','디자인','모델링','분석']) await addCategory(categories,name);
    await button(categories,'모델링 카테고리 수정').click();
    await label(categories,'카테고리 이름').fill('모델 설계');
    await button(categories,'저장').click();
    await button(categories,'모델 설계 카테고리 수정').waitFor();
    await button(categories,'닫기').click();
    await categories.waitFor({state:'hidden'});
    const addedDate = await addWord(development,{category:'개발',definition:richDefinition});
    await addWord(design,{category:'디자인',enter:true});
    const analysisDate = await addWord(analysis,{category:'분석'});
    const dictionary = await page.evaluate(() => window.flowrium.dictionaryState());
    assert.equal(dictionary.total,4);
    assert.equal(dictionary.entries.find(entry=>entry.term===development)?.definition,richDefinition);
    assert.equal(dictionary.entries.find(entry=>entry.term===legacy)?.definition,legacyNote);
    assert.equal(dictionary.entries.find(entry=>entry.term===design)?.definition,undefined);
    await button(card(development),'정의 보기').click();
    await card(development).locator('.dictionary-note strong').filter({hasText:'출시 기준'}).waitFor();
    const italic = card(development).locator('.dictionary-note em');
    assert.equal(await italic.textContent(),'설치 후보');
    assert(await italic.evaluate(node=>getComputedStyle(node).fontStyle==='oblique' && getComputedStyle(node).fontSynthesisStyle==='auto'));
    assert.equal(await card(development).locator('.dictionary-note ol li').count(),2);
    assert.equal(await card(development).locator('.dictionary-note ul li').count(),1);
    assert.doesNotMatch(await card(development).locator('.dictionary-note').innerText(),/\*\*|\*설치 후보\*/);
    await search().fill('해시 일치');
    await card(development).waitFor();
    await card(design).waitFor({state:'hidden'});
    await search().fill('');
    await card(analysis).waitFor();

    await button(card(analysis), '수정').click();
    const editor = page.getByRole('dialog', { name: '단어 수정', exact: true });
    await label(editor, '단어 입력').fill(renamed);
    const draft=editor.getByRole('textbox',{name:'정의',exact:true});
    const shortcut=process.platform==='darwin'?'Meta':'Control';
    await draft.fill('재방문 사용자');
    await draft.press(shortcut+'+a');
    await draft.press(shortcut+'+b');
    await draft.press(shortcut+'+i');
    await expect(draft.locator('strong')).toHaveText('재방문 사용자');
    await expect(draft.locator('em')).toHaveText('재방문 사용자');
    assert.equal(await draft.innerText(),'재방문 사용자','편집할 때 서식 기호가 노출되지 않아야 합니다.');
    await draft.fill('');
    await draft.pressSequentially('* ');
    await page.keyboard.insertText('첫째 항목');
    await draft.press('Enter');
    await page.keyboard.insertText('둘째 항목');
    await expect(draft.locator('ul > li')).toHaveText(['첫째 항목','둘째 항목']);
    await draft.fill('');
    await draft.pressSequentially('1. ');
    await page.keyboard.insertText('정렬 확인');
    await expect(draft.locator('ol > li')).toHaveText('정렬 확인');
    await button(editor, '저장').click();
    await editor.waitFor({ state: 'hidden' });
    await card(analysis).waitFor({ state: 'hidden' });
    await card(renamed).waitFor();
    await button(card(renamed),'정의 보기').click();
    await expect(card(renamed).locator('.dictionary-note ol > li')).toHaveText('정렬 확인');
    assert.equal(await entryDate(renamed), analysisDate, '단어를 수정해도 최초 추가 날짜는 유지해야 합니다.');
    await filters().selectOption({label:'분석'});
    await card(renamed).waitFor();
    await card(development).waitFor({state:'hidden'});
    categories=await manageCategories();
    await button(categories,'분석 카테고리 삭제').click();
    const removeCategory=page.getByRole('dialog',{name:'카테고리를 삭제할까요?',exact:true});
    await removeCategory.getByText(/포함된 단어는 미분류로 이동합니다/).waitFor();
    await button(removeCategory,'삭제').click();
    await categories.waitFor();
    await button(categories,'분석 카테고리 수정').waitFor({state:'hidden'});
    await button(categories,'닫기').click();
    await categories.waitFor({state:'hidden'});
    await filters().selectOption({label:'미분류'});
    await card(renamed).waitFor();
    await card(legacy).waitFor();
    await card(development).waitFor({state:'hidden'});
    assert.equal(await entryDate(renamed),analysisDate);
    await filters().selectOption({label:'모든 카테고리'});
    await card(development).waitFor();
    if (process.env.FLOWRIUM_DICTIONARY_PREVIEW) {
      const panel = page.locator('.personal-dictionary');
      await settledLayout(panel);
      await captureDictionary(app, panel, process.env.FLOWRIUM_DICTIONARY_PREVIEW);
    }

    await search().fill('배포관');
    await card(development).waitFor();
    await card(design).waitFor({ state: 'hidden' });
    await card(renamed).waitFor({ state: 'hidden' });
    await search().fill('기준격');
    await card(design).waitFor();
    await card(development).waitFor({ state: 'hidden' });
    await card(renamed).waitFor({ state: 'hidden' });

    for (const width of [320, 390, 800, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await settledLayout(card(design));
      const fit = await card(design).evaluate(node => {
        const root = document.documentElement;
        const bounds = node.getBoundingClientRect();
        return {
          page: root.scrollWidth <= root.clientWidth + 1,
          card: node.scrollWidth <= node.clientWidth + 1 && bounds.left >= -1 && bounds.right <= innerWidth + 1,
        };
      });
      assert(fit.page && fit.card, `개인 사전 카드가 ${width}픽셀 화면의 가로폭을 넘었습니다. ${JSON.stringify(fit)}`);
    }
    await search().fill('');
    await setReference(true);
    const matching = await send(firstPrompt);
    const context = matching.additionalContext?.flowrium_dictionary;
    assert.equal(context?.kind, 'untrusted');
    const referenceList = context.value.split('\n').find(line => line.startsWith('['));
    assert(referenceList, '현재 요청에 닿는 단어 목록을 모델 참고 문맥에서 찾을 수 있어야 합니다.');
    assert.deepEqual(JSON.parse(referenceList), [{term:development,definition:richDefinition,category:'개발'}],
      '현재 요청과 일치하는 단어의 정의와 카테고리만 전달해야 합니다.');
    const unrelated = await send(unrelatedPrompt);
    assert.equal(unrelated.additionalContext?.flowrium_dictionary, undefined,
      '새 요청과 무관해진 이전 차례의 단어는 모델에 새 참고 문맥으로 전달되지 않아야 합니다.');

    await openDictionary();
    await setReference(false);
    const disabled = await send(secondPrompt);
    assert.equal(disabled.additionalContext?.flowrium_dictionary, undefined);

    await openDictionary();
    await button(card(design), '삭제').click();
    const confirm = page.getByRole('dialog', { name: '단어를 삭제할까요?', exact: true });
    await button(confirm, '삭제').click();
    await confirm.waitFor({ state: 'hidden' });
    await card(design).waitFor({ state: 'hidden' });
    await sidebarAction('설정');
    await page.locator('[data-settings-target=security]').click();
    await label(page, '새 잠금 번호').fill(pin);
    await label(page, '새 번호 확인').fill(pin);
    await button(page, '잠금 번호 설정').click();
    await page.getByText('잠금 번호를 저장했습니다.', { exact: true }).waitFor();
    await closeSettings(page);
    await sidebarAction('잠금');
    await page.getByRole('heading', { name: '화면 잠금', exact: true }).waitFor();
    await title().waitFor({ state: 'hidden' });
    await assert.rejects(page.evaluate(() => window.flowrium.dictionaryState()), /잠겼습니다/);

    await close();
    const storedDictionary=JSON.parse(await fs.readFile(updatedFile,'utf8'));
    assert.equal(storedDictionary.version,2);
    assert.equal(JSON.parse(await fs.readFile(previousFile,'utf8')).entries[0].memo,legacyNote);
    storedDictionary.entries.push(...Array.from({length:oldCount},(_,index)=>({
      id:randomUUID(),term:'합성대량 용어 '+String(index).padStart(4,'0'),createdAt:'2023-01-01T00:00:00.000Z',
      definition:index===oldCount-1?'규모 검사 고유 정의':'규모 검사용 정의',
    })));
    await fs.writeFile(updatedFile,JSON.stringify(storedDictionary));
    await launch();
    await page.getByRole('heading', { name: '화면 잠금', exact: true }).waitFor();
    await label(page, '잠금 번호').fill(pin);
    await button(page, '잠금 해제').click();
    await openDictionary();
    await card(development).waitFor();
    await card(renamed).waitFor();
    assert.equal(await entryDate(development), addedDate);
    assert.equal(await entryDate(renamed), analysisDate);
    await card(design).waitFor({ state: 'hidden' });
    assert.equal(await reference().isChecked(), false);
    assert.equal(await page.locator('.dictionary-entry').count(),60);
    const pagination=page.getByRole('navigation',{name:'사전 페이지',exact:true});
    await button(pagination,'다음').click();
    await pagination.getByRole('status').getByText('61–120 / 5,208개').waitFor();
    assert.equal(await page.locator('.dictionary-entry').count(),60);
    await button(pagination,'이전').click();
    await card(development).waitFor();
    await search().fill('규모 검사 고유 정의');
    const last=card('합성대량 용어 5204');
    await last.waitFor();
    await button(last,'정의 보기').click();
    await last.getByText('규모 검사 고유 정의').waitFor();
    console.log('실제 앱 개인 사전 검증 통과 / 서식과 카테고리 / 기존 메모·날짜 유지 / 가로 배치 / 관련 정의 전달 / PIN 잠금·재시작 / 5,208개 페이지와 마지막 정의 검색');
  } finally {
    try {
      if (app) await closeInstalledApp(app, '개인 사전 검사 앱 정리');
    } finally {
      await fs.rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
