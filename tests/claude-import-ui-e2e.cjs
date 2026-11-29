const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { expect } = require('playwright/test');
const { Store } = require('../electron/store.cjs');

async function writeSourceSession(config, directory, prompt, answer) {
  const sessionId = randomUUID(), first = randomUUID();
  const folder = path.join(config, 'projects', directory.replace(/[^a-zA-Z0-9]/g, '-'));
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, sessionId + '.jsonl');
  const contents = [
    {
      uuid: first, type: 'user', sessionId, cwd: directory, isSidechain: false, parentUuid: null,
      timestamp: '2026-11-28T08:00:00.000Z', message: { role: 'user', content: prompt },
    },
    {
      uuid: randomUUID(), type: 'assistant', sessionId, cwd: directory, isSidechain: false, parentUuid: first,
      timestamp: '2026-11-28T08:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: answer }] },
    },
  ].map(row => JSON.stringify(row)).join('\n') + '\n';
  await fs.writeFile(file, contents);
  return { file, contents };
}

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-claude-import-ui-'));
  const profile = path.join(temp, 'profile'), config = path.join(temp, '.claude');
  const home = path.join(temp, 'home'), codex = path.join(temp, 'codex');
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, FLOWRIUM_USER_DATA: profile,
    CODEX_HOME: codex, CLAUDE_CONFIG_DIR: config,
  };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) delete env[key];
  let app;
  try {
    await Promise.all([home, codex].map(directory => fs.mkdir(directory)));
    const store = new Store(profile);
    await store.load();
    await store.saveSettings({ providerMode: 'sync' });
    async function addProject(name) {
      const directory = path.join(temp, name);
      await fs.mkdir(directory);
      const real = await fs.realpath(directory);
      return { project: await store.addProject(real), directory: real };
    }
    const selectedProject = await addProject('Claude 시험 프로젝트');
    const unrelatedProject = await addProject('별도 시험 프로젝트');
    const emptyProject = await addProject('빈 시험 프로젝트');
    const source = [
      await writeSourceSession(config, selectedProject.directory, '대화 가져오기 시험 첫 질문', '대화 가져오기 시험 첫 답변'),
      await writeSourceSession(config, selectedProject.directory, '대화 가져오기 시험 둘째 질문', '대화 가져오기 시험 둘째 답변'),
      await writeSourceSession(config, unrelatedProject.directory, '다른 폴더 시험 질문', '다른 폴더 시험 답변'),
    ];

    const executablePath = process.argv[2] && path.resolve(process.argv[2]);
    app = await _electron.launch(executablePath
      ? { executablePath, args: [`--user-data-dir=${profile}`, '--use-mock-keychain'], env }
      : { args: [path.resolve(__dirname, '..')], env });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    page.setDefaultTimeout(15000);
    await app.evaluate(({ ipcMain, shell }) => {
      const calls = globalThis.claudeImportUiTest = { external: [], resume: [] };
      shell.openExternal = async url => { calls.external.push(url); };
      ipcMain.removeHandler('flowrium:openClaudeCodeSession');
      ipcMain.handle('flowrium:openClaudeCodeSession', (_event, id) => { calls.resume.push(id); });
    });

    await page.locator('.settings-button').click();
    const dialog = page.getByRole('dialog', { name: '설정', exact: true });
    await dialog.getByRole('tab', { name: '계정과 모델', exact: true }).click();
    assert.equal(await dialog.getByRole('switch', { name: 'Claude 사용', exact: true }).isChecked(), false);
    const panel = dialog.getByRole('region', { name: 'Claude Code 대화 가져오기' });
    const project = panel.getByLabel('대화를 가져올 프로젝트', { exact: true });
    const search = panel.getByRole('button', { name: 'Claude Code 대화 찾기' });
    const upload = panel.getByRole('button', { name: '선택한 대화 가져오기' });
    const sourceList = panel.getByRole('list', { name: 'Claude Code 대화 목록' });
    const resultList = panel.getByRole('list', { name: '가져온 대화', exact: true });
    await panel.getByRole('button', { name: 'Claude Code 설치 안내' }).click();
    assert.deepEqual(await app.evaluate(() => globalThis.claudeImportUiTest.external), ['https://code.claude.com/docs/en/setup']);

    await project.selectOption(emptyProject.project.id);
    await search.click();
    await expect(panel.getByRole('status')).toHaveText('이 프로젝트의 Claude Code 대화를 찾지 못했습니다.');
    await project.selectOption(unrelatedProject.project.id);
    await search.click();
    await expect(sourceList.getByRole('checkbox')).toHaveCount(1);
    await sourceList.getByRole('checkbox').check();
    await expect(upload).toBeEnabled();
    await project.selectOption(selectedProject.project.id);
    await expect(sourceList).toHaveCount(0);
    await search.click();
    await expect(sourceList.getByRole('checkbox')).toHaveCount(2);
    await expect(upload).toBeDisabled();

    const bounds = async () => panel.evaluate(node => {
      const rect = selector => node.querySelector(selector).getBoundingClientRect();
      const header = node.querySelector('header');
      const words = [...node.querySelectorAll('header p, .claude-import-entry strong')].flatMap(text => {
        const content = text.firstChild;
        return [...content.textContent.matchAll(/[가-힣]{2,}/g)].map(match => {
          const range = document.createRange();
          range.setStart(content, match.index);
          range.setEnd(content, match.index + match[0].length);
          return new Set([...range.getClientRects()].map(box => Math.round(box.top))).size;
        });
      });
      return {
        viewport: innerWidth,
        panel: Math.ceil(node.getBoundingClientRect().width),
        headerMargin: Number.parseFloat(getComputedStyle(header).marginBottom),
        headerGap: rect('.claude-import-actions').top - header.getBoundingClientRect().bottom,
        controlBaselineDifference: Math.abs(rect('.claude-import-actions select').bottom - rect('.claude-import-actions button').bottom),
        words,
        children: [...node.querySelectorAll('.claude-import-heading,.claude-import-actions,select,.settings-buttons,.claude-import-list')].map(element => ({
          width: Math.ceil(element.getBoundingClientRect().width), scroll: element.scrollWidth,
        })),
      };
    });
    for (const width of [320, 390, 800, 1440]) {
      for (const height of [600, 1000]) {
        await page.setViewportSize({ width, height });
        const layout = await bounds();
        assert(layout.panel <= layout.viewport, JSON.stringify(layout));
        assert.equal(layout.headerMargin, 0, '가져오기 카드에 공용 헤더 여백이 겹치지 않음');
        assert(layout.headerGap > 0 && layout.headerGap <= 12, JSON.stringify(layout));
        assert(layout.controlBaselineDifference <= 1, JSON.stringify(layout));
        assert(layout.words.every(lines => lines <= 1), '한글 어절을 한 줄에 유지');
        assert(layout.children.every(child => child.width <= layout.panel && child.scroll <= child.width + 1), JSON.stringify(layout));
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await panel.getByRole('button', { name: '전체 선택', exact: true }).click();
    await expect(sourceList.getByRole('checkbox', { checked: true })).toHaveCount(2);
    await panel.getByRole('button', { name: '선택 해제', exact: true }).click();
    await expect(upload).toBeDisabled();
    await sourceList.getByRole('checkbox').first().check();
    await upload.click();
    await expect(panel.getByRole('status')).toHaveText('새로 가져온 대화 1개 / 이미 가져온 대화 0개');
    await expect(resultList.getByRole('button')).toHaveCount(1);

    await panel.getByRole('button', { name: '전체 선택', exact: true }).click();
    await upload.click();
    await expect(panel.getByRole('status')).toHaveText('새로 가져온 대화 1개 / 이미 가져온 대화 1개');
    await expect(resultList.getByRole('button')).toHaveCount(2);
    const imported = await page.evaluate(async () => (await window.flowrium.bootstrap()).sessions.filter(row => row.claudeCode));
    assert.equal(imported.length, 2);
    for (const session of imported) assert.equal(session.projectId, selectedProject.project.id);
    for (const { file, contents } of source) assert.equal(await fs.readFile(file, 'utf8'), contents, 'Claude Code 원문 유지');

    const firstTitle = await resultList.getByRole('button').first().innerText();
    await resultList.getByRole('button').first().click();
    await expect(dialog).toBeHidden();
    const archived = page.getByRole('region', { name: '가져온 Claude Code 대화' });
    await expect(archived).toBeVisible();
    await expect(page.getByText(/대화 가져오기 시험 (첫|둘째) 답변/)).toBeVisible();
    await expect(page.getByRole('button', { name: '작업 보내기', exact: true })).toHaveCount(0);
    const openedId = imported.find(row => row.title === firstTitle).id;
    await assert.rejects(
      page.evaluate(sessionId => window.flowrium.send({sessionId,mode:'plan',text:'읽기 전용 검사'}),openedId),
      /가져온 대화는 Claude Code에서/,
    );
    await archived.getByRole('button', { name: 'Claude Code에서 이어서 열기' }).click();
    assert.deepEqual(await app.evaluate(() => globalThis.claudeImportUiTest.resume), [openedId]);
    console.log('Claude Code 가져오기 UI 검증: API 키 없이 프로젝트별 조회 / 다중 선택 / 중복 처리 / 원본 보존 / 읽기 전용 대화 / 설치 안내 / 320·390·800·1440px 일반·낮은 창 배치');
  } finally {
    if (app) await app.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
