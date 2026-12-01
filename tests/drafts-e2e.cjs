const assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { _electron } = require("playwright");
const {editorValue,openConversation}=require('./shell-test-helpers.cjs');
const {setFixtureAccountLinked}=require('./project-trust-fixture.cjs');
const { Store } = require("../electron/store.cjs");
const { registerMemory } = require("../electron/memory.cjs");
async function run() {
  const temp = await fs.mkdtemp(
      path.join(os.tmpdir(), "flowrium-drafts-screen-"),
    ),
    profile = path.join(temp, "기기"),
    folder = path.join(temp, "프로젝트");
  const env = {
    ...process.env,
    FLOWRIUM_USER_DATA: profile,
    CODEX_HOME: path.join(temp, "codex"),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  await fs.mkdir(folder);
  const store = new Store(profile);
  await store.load();
  const p = await store.addProject(folder);
  await store.saveSettings({
    codexPath: path.join(__dirname, "backend-fake-codex.cjs"),
  });
  await setFixtureAccountLinked(profile);
  const api = {};
  registerMemory((k, v) => (api[k] = v), store);
  const session = await api.openAssistant(p.id),
    key = "session:" + session.id;
  let app, page;
  const launch = async () => {
    app = await _electron.launch({
      args: [path.resolve(__dirname, "..")],
      env,
      timeout: 45000,
    });
    page = await app.firstWindow();await page.setViewportSize({width:1440,height:1000});
    page.setDefaultTimeout(16000);
  };
  const close = async () => {
    await app.close();
    app = null;
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const sidebarAction=async name=>{const side=page.locator('.workspace-side');await side.hover();await side.getByRole('button',{name,exact:true}).click();};
  const composer = () => page.getByLabel("Codex에 보낼 작업 요청");
  const until = async (fn) => {
    for (let i = 0; i < 160; i++) {
      if (await fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw Error("초안 상태 대기 시간 초과");
  };
  async function unlock() {
    await page.getByLabel("잠금 번호", { exact: true }).fill("6804");
    await button("잠금 해제").click();
    await button("개인 비서").waitFor();
  }
  try {
    await launch();
    await button("개인 비서").waitFor();
    // 빈 프로필의 시작 이관을 마친 뒤 구버전 저장소를 재현합니다.
    await page.evaluate(async () => window.flowrium.readDrafts(
      (await window.flowrium.securityState()).accountRevision,
    ));
    await page.evaluate(
      (k) =>
        localStorage.setItem(
          "flowrium.drafts",
          JSON.stringify({
            [k]: { text: "이전 버전의 미전송 문장", mode: "review" },
          }),
        ),
      key,
    );
    await close();
    // 구버전 프로필을 재현한다. 방금 빈 임시 프로필로 만든 새 버전의 이관 표식만 제거한다.
    await fs.unlink(path.join(profile, "composer-drafts", "legacy.json"));
    await launch();
    await openConversation(page, session.title);
    await page.locator('.conversation-dock').getByRole('heading',{name:session.title,exact:true}).waitFor();
    await until(
      async () => (await editorValue(composer())) === "이전 버전의 미전송 문장",
    );
    assert.equal(await page.getByLabel("작업 모드").count(), 0);
    await until(()=>page.evaluate(async id=>(await window.flowrium.readDrafts((await window.flowrium.securityState()).accountRevision))['session:'+id]?.mode==='review',session.id));
    assert.equal(
      await page.evaluate(() => localStorage.getItem("flowrium.drafts")),
      null,
    );
    const longDraftHash=await composer().evaluate(async field=>{
      const text='  긴 초안 첫 줄\n'+'한글과 공백 '.repeat(1800000)+'\n끝 표시  ';
      const transfer=new DataTransfer(); transfer.setData('text/plain',text);
      field.focus();document.getSelection().selectAllChildren(field);
      field.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
      const bytes=new TextEncoder().encode(text);
      if(bytes.length<=20*1024*1024) throw Error('시험 문장이 이전 크기 기준보다 짧습니다.');
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    });
    const stored=await page.evaluate(async key => {
      const revision=(await window.flowrium.securityState()).accountRevision;
      const data=await window.flowrium.readDrafts(revision);
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data[key].text));
      return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
    },key);
    assert.equal(stored,longDraftHash);
    await page.evaluate(() => window.flowrium.setSecurityPin("", "6804"));
    await sidebarAction("잠금");
    await page.getByRole("heading", { name: "화면 잠금" }).waitFor();
    assert.equal(
      await page.evaluate(() => localStorage.getItem("flowrium.drafts")),
      null,
    );
    await assert.rejects(
      page.evaluate(() => window.flowrium.readDrafts(0)),
      /잠겼습니다/,
    );
    await close();
    await launch();
    await unlock();
    await openConversation(page, session.title);
    await page.locator('.composer-draft-pages').waitFor();
    const restored=(await require('./inline-draft-checks.cjs').editorDigest(composer())).hash;
    assert.equal(restored,longDraftHash,'20MiB 이상 미전송 원문은 재시작한 실제 입력창에서 완전히 동일');
    assert.equal(
      (await page.evaluate(() => window.flowrium.bootstrap())).sessions[0]
        .messages.length,
      0,
    );
    await sidebarAction("로그아웃");
    await button("로그아웃 확인").click();
    await page.getByRole("heading", { name: "화면 잠금" }).waitFor();
    await unlock();
    await openConversation(page, session.title);
    await composer().waitFor();
    const revision = await page.evaluate(
      async () => (await window.flowrium.securityState()).accountRevision,
    );
    assert(revision > 0);
    assert.deepEqual(
      await page.evaluate((rev) => window.flowrium.readDrafts(rev), revision),
      {},
    );
    assert.equal(await editorValue(composer()), "");
    await assert.rejects(
      page.evaluate(() => window.flowrium.readDrafts(0)),
      /계정이 바뀌/,
    );
    console.log(
      "실제 앱 초안 검증 통과 / 구버전 원문 이전과 제거 / 미전송 입력·모드 유지 / PIN 보호 / 앱 재시작 / 로그아웃 계정 구분",
    );
  } finally {
    if (app) await app.close();
    await fs.rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 250,
    });
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
