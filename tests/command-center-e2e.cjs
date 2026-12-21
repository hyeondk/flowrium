const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { expect } = require('playwright/test');
const { Store } = require('../electron/store.cjs');
const { addTrustedFixtureProject, backendFixtureAccount, setFixtureAccountLinked } = require('./project-trust-fixture.cjs');

async function run() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-command-'));
  let app;
  try {
    const profile = path.join(temp, 'profile');
    const folder = path.join(temp, '정산실 검증');
    await fs.mkdir(folder);
    const store = new Store(profile);
    await store.load();
    await store.saveSettings({ codexPath: path.join(__dirname, 'backend-fake-codex.cjs'), theme: 'light' });
    const project = await addTrustedFixtureProject(store, folder, { account: backendFixtureAccount });
    await setFixtureAccountLinked(profile);
    await fs.mkdir(path.join(folder, '참고도면'));
    await fs.mkdir(path.join(folder, '산출물'));
    await fs.writeFile(path.join(folder, '참고도면', '경로대조.svg'), '<svg/>');
    await fs.writeFile(path.join(folder, '산출물', '하반기요약.md'), '검증 문서');
    await store.createSession(project.id, {
      title: '교대 회의 정리',
      messages: [{ id: randomUUID(), role: 'user', text: '정산실에서 교대로 원본을 확인합니다. #회계검토', createdAt: new Date().toISOString() }],
    });
    const env = { ...process.env, FLOWRIUM_USER_DATA: profile, CODEX_HOME: path.join(temp, 'codex') };
    delete env.ELECTRON_RUN_AS_NODE;
    const newWindow = async () => {
      app = await _electron.launch({ args: [path.join(__dirname, '..')], env, timeout: 45000 });
      const page = await app.firstWindow();
      page.setDefaultTimeout(9000);
      await page.getByRole('heading', { name: '프로젝트 대시보드' }).waitFor();
      return page;
    };
    let page = await newWindow();
    let dialog = page.getByRole('dialog', { name: '프로젝트와 화면 찾기', exact: true });
    let input = dialog.getByRole('textbox', { name: '전체 검색어' });
    const options = () => dialog.getByRole('option');
    const scope = (name) => dialog.getByRole('group', { name: '검색 범위' }).getByRole('button', { name, exact: true });
    const kind = (name) => dialog.getByRole('group', { name: '결과 유형' }).getByRole('button', { name, exact: true });

    await page.keyboard.press('ControlOrMeta+k');
    await expect(input).toBeFocused();
    const metrics = () => dialog.evaluate(section => {
      const box = node => node.getBoundingClientRect();
      const frame = box(section), input = box(section.querySelector('.command-input input'));
      const icon = box(section.querySelector('.command-input svg'));
      return { top: frame.top, inputTop: input.top, inputLeft: input.left, iconRight: icon.right };
    });
    await expect.poll(async () => (await metrics()).inputLeft - (await metrics()).iconRight).toBeGreaterThan(5);
    const appearance = () => input.evaluate(node => {
      const field = getComputedStyle(node), frame = getComputedStyle(node.closest('.command-input'));
      const scrim = getComputedStyle(node.closest('.command-scrim'));
      return { border: parseFloat(field.borderTopWidth), frame: parseFloat(frame.borderTopWidth),
        shadow: field.boxShadow, overlay: scrim.backgroundColor, blur: scrim.backdropFilter };
    });
    for (const focused of [true, false]) {
      if (focused) await input.focus();
      else await scope('전체 범위').focus();
      const current = await appearance();
      assert(current.border === 0 && current.frame > 0 && current.shadow === 'none', JSON.stringify(current));
      assert(parseFloat(current.overlay.split(',').at(-1)) < .4 && current.blur === 'blur(6px)', JSON.stringify(current));
    }
    const priorTheme = await page.evaluate(() => {
      const currentTheme = document.documentElement.dataset.theme;
      document.documentElement.dataset.theme = 'dark';
      return currentTheme;
    });
    const dark = await appearance();
    assert(dark.border === 0 && dark.frame > 0 && parseFloat(dark.overlay.split(',').at(-1)) < .4, JSON.stringify(dark));
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, priorTheme);
    await dialog.evaluate(node => node.getAnimations().forEach(animation => animation.finish()));
    const initial = await metrics();
    await input.fill('정');
    await expect(options().filter({ has: page.locator('strong', { hasText: '정산실 검증' }) })).toHaveCount(1);
    await input.fill('정산');
    assert(Math.abs((await metrics()).top - initial.top) < 1);
    assert(Math.abs((await metrics()).inputTop - initial.inputTop) < 1);
    await expect(dialog.getByRole('region', { name: '자동완성' }).getByRole('button', { name: '정산실 검증' })).toBeVisible();
    await expect(options().filter({ has: page.locator('strong', { hasText: /정산실 검증|교대 회의 정리/ }) })).toHaveCount(2);
    await expect(options().first().locator('mark')).toHaveText('정산');
    await scope('제목').click();
    await expect(options()).toHaveCount(1);
    await scope('본문').click();
    await expect(options()).toHaveCount(1);
    await expect(options().first().locator('mark')).toHaveText('정산');
    await kind('프로젝트').click();
    await expect(options()).toHaveCount(0);
    await kind('대화').click();
    await scope('태그').click();
    await input.fill('회게검토');
    await expect(options()).toHaveCount(1);
    await expect(options().first()).toContainText('비슷한 결과');
    await dialog.getByRole('region', { name: '비슷한 검색어' }).getByRole('button', { name: '#회계검토' }).click();
    await expect(options().first().locator('mark')).toHaveText('#회계검토');
    await input.press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    await page.keyboard.press('ControlOrMeta+k');
    await expect(dialog.getByRole('region', { name: '최근 검색어' }).getByRole('button', { name: '#회계검토' })).toBeVisible();

    await app.close();
    app = undefined;
    page = await newWindow();
    dialog = page.getByRole('dialog', { name: '프로젝트와 화면 찾기', exact: true });
    input = dialog.getByRole('textbox', { name: '전체 검색어' });
    await page.keyboard.press('ControlOrMeta+k');
    await dialog.getByRole('region', { name: '최근 검색어' }).getByRole('button', { name: '#회계검토' }).click();
    await expect(input).toHaveValue('#회계검토');
    await expect(options()).toHaveCount(1);
    await kind('산출물').click();
    await input.fill('하반기');
    await expect(options().first()).toContainText('하반기요약.md');
    await kind('파일').click();
    await scope('경로').click();
    await input.fill('참고도면/경로');
    await expect(options().first()).toContainText('경로대조.svg');
    await input.fill('경로대조');
    await expect(options().first()).toContainText('경로대조.svg');
    await kind('폴더').click();
    await input.fill('참고도면');
    await expect(options().first()).toContainText('참고도면');
    await input.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await dialog.count(), 0);
    await page.evaluate(() => {
      const preview = document.createElement('iframe');
      preview.title = '검증 문서 미리보기';
      preview.setAttribute('sandbox', '');
      preview.srcdoc = '<input aria-label="문서 안 입력칸">';
      preview.style.cssText = 'position:fixed;inset:16px;width:200px;height:80px;z-index:800';
      document.body.append(preview);
    });
    const preview = page.frameLocator('iframe[title="검증 문서 미리보기"]');
    await preview.getByRole('textbox', { name: '문서 안 입력칸' }).focus();
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const modifiers = [process.platform === 'darwin' ? 'meta' : 'control'];
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'K', modifiers });
    });
    await expect(input).toBeFocused();
    await input.press('ControlOrMeta+k');
    await dialog.waitFor({ state: 'hidden' });
    console.log('명령 팔레트 / 상단 고정 / Ctrl·Command + K / 한 글자 검색 / 산출물·파일·폴더 / 경로 범위 / 실제 유사 결과 / 앱 재시작 후 최근 검색어 검증 통과');
  } finally {
    if (app) await app.close();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
