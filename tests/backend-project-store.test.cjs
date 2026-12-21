const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Store } = require("../electron/store.cjs");
const { ProjectStore, createJSON } = require("../electron/project-store.cjs");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "flowrium-portable-"));
  const directory = path.join(root, "로컬 프로젝트");
  await fs.mkdir(directory);
  const store = new Store(path.join(root, "컴퓨터A 설정"));
  await store.load();
  const project = await store.addProject(directory);
  const session = await store.createSession(project.id);
  t.after(async () => {
    await store.queue.catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, directory, store, project, session };
}
function message(value) {
  return {
    id: randomUUID(),
    role: "user",
    text: value,
    createdAt: new Date().toISOString(),
  };
}

test('다른 창이 개정 쓰기 중에 열려도 완성된 개정만 읽는다', async t => {
  const {root,directory,store,session} = await fixture(t);
  const history = store.repositories.get(session.projectId).history;
  const realOpen = fs.open;
  const writing = Promise.withResolvers(), resume = Promise.withResolvers();
  t.mock.method(fs, 'open', async (file, flags, ...rest) => {
    const handle = await realOpen(file, flags, ...rest);
    const staging = path.dirname(file);
    if (path.dirname(staging) === history && path.basename(staging).startsWith('.flowrium-write-') && flags === 'wx') {
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async data => {
        const cut = Math.floor(data.length / 2);
        await write(data.slice(0,cut));
        writing.resolve();
        await resume.promise;
        return write(data.slice(cut));
      };
    }
    return handle;
  });
  store.session(session.id).messages.push(message('쓰기 완료 뒤에 볼 메시지'));
  const save = store.save();
  await writing.promise;
  try {
    const reopened = new Store(path.join(root,'컴퓨터A 설정'));
    await reopened.load();
    assert.equal(reopened.session(session.id).messages.length,0);
  } finally {
    resume.resolve();
    await save;
  }
  const complete = await ProjectStore.open(directory);
  assert.equal(complete.saved.get(session.id).messages.at(-1).text,'쓰기 완료 뒤에 볼 메시지');
  assert((await fs.readdir(history)).every(name => name.endsWith('.json')));
});

for (const hardLinks of [true,false]) {
  test('경합한 작성자 중 하나만 기록 게시 / '+(hardLinks?'기본 볼륨':'하드 링크 미지원 볼륨'), async t => {
    const {root}=await fixture(t);
    const file=path.join(root,'동시 기록.json');
    if (!hardLinks) {
      t.mock.method(fs,'link',async()=>{throw Object.assign(Error('하드 링크 미지원'),{code:'ENOTSUP'});});
      if (process.platform==='darwin') require('../scripts/build-native.cjs').prepareMac();
      if (!['darwin','win32'].includes(process.platform)) {
        await assert.rejects(createJSON(file,{n:1}),{code:'ENOTSUP'});
        await assert.rejects(fs.stat(file),{code:'ENOENT'});
        return;
      }
    }
    const replies=await Promise.allSettled([createJSON(file,{n:1}),createJSON(file,{n:2})]);
    const winner=replies.findIndex(reply=>reply.status==='fulfilled');
    assert.notEqual(winner,-1);
    assert.equal(replies[1-winner].reason.code,'EEXIST');
    assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),{n:winner+1});
    assert(!(await fs.readdir(root)).some(name=>name.startsWith('.flowrium-write-')));
  });
}

test("과거 개정 본문은 메모리에 누적하지 않고 파일이 바뀌면 다시 검증한다", async t => {
  const {store, project, session} = await fixture(t);
  const repository = store.repositories.get(project.id);
  for (let i=0; i<4; i++) {
    store.session(session.id).messages.push(message("보관 자료 ".repeat(1000)));
    await store.save();
  }
  const read = t.mock.method(repository, "readRevision");
  const heads = await repository.inspect();
  assert.equal(read.mock.callCount(),1);
  assert.equal(heads.get(session.id).session.messages.length,4);
  const old = [...repository.revisionHeaders.values()].find(row=>row.revision!==heads.get(session.id).revision);
  assert.ok(old);
  assert.ok([...repository.revisionHeaders.values()].every(row=>!Object.hasOwn(row,"session")));
  await fs.writeFile(path.join(repository.history,old.name),"{}");
  await assert.rejects(repository.inspect(false),/기록 형식/);
});

test("앱을 다시 열면 검증한 개정만 재사용하고 이전 기록의 변경을 감지한다", async t => {
  const {store, directory, project, session} = await fixture(t);
  for (const value of ["이전 기록", "중간 기록", "최신 기록"]) {
    store.session(session.id).messages.push(message(value));
    await store.save();
  }
  const repository = store.repositories.get(project.id);
  const read = t.mock.method(ProjectStore.prototype, "readRevision");
  const reopened = await ProjectStore.open(directory, project.id, store.revisionIndexDirectory);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(reopened.saved.get(session.id).messages.at(-1).text, "최신 기록");
  assert.equal(read.mock.calls[0].arguments[2], repository.heads.get(session.id));

  // An unusable local index is rebuilt from original records.
  await fs.writeFile(repository.revisionIndex, "[]");
  const rebuilt = await ProjectStore.open(directory, project.id, store.revisionIndexDirectory);
  assert.equal(rebuilt.heads.get(session.id), reopened.heads.get(session.id));
  assert.equal(read.mock.callCount(), 6);

  const first = [...rebuilt.revisionHeaders.values()].find(row => !row.parentRevision);
  const original = path.join(rebuilt.history, first.name);
  const originalStat = await fs.stat(original);
  const originalBody = await fs.readFile(original, "utf8");
  await fs.writeFile(original, originalBody.replace('"messages":[]', '"messages":{}'));
  await fs.utimes(original, originalStat.atime, originalStat.mtime);
  await assert.rejects(ProjectStore.open(directory, project.id, store.revisionIndexDirectory), /대화 형식/);
});

test("대화 본문은 선택한 프로젝트에만 저장하고 다른 경로의 컴퓨터에서 복원한다", async (t) => {
  const { root, directory, store, project, session } = await fixture(t);
  const saved = store.session(session.id);
  saved.messages.push(message("프로젝트에서만 보관할 작업 기록"));
  saved.threadId = "이컴퓨터에만있는Codex대화";
  saved.requestReaderThreadId = saved.threadId;
  await store.save();
  const local = await fs.readFile(store.file, "utf8");
  assert.equal(local.includes("프로젝트에서만 보관할 작업 기록"), false);
  const files = await fs.readdir(path.join(directory, ".flowrium", "sessions"));
  const records = await Promise.all(
    files.map((name) =>
      fs.readFile(path.join(directory, ".flowrium", "sessions", name), "utf8"),
    ),
  );
  assert.equal(
    records.some((value) => value.includes("프로젝트에서만 보관할 작업 기록")),
    true,
  );
  assert.equal(
    records.some((value) => value.includes("이컴퓨터에만있는Codex대화")),
    false,
  );
  const moved = path.join(root, "다른컴퓨터 경로");
  await fs.cp(directory, moved, { recursive: true });
  const other = new Store(path.join(root, "컴퓨터B 설정"));
  await other.load();
  const restored = await other.addProject(moved);
  assert.equal(restored.id, project.id);
  assert.equal(
    other.session(session.id).messages[0].text,
    "프로젝트에서만 보관할 작업 기록",
  );
  assert.equal(other.session(session.id).threadId, undefined);
  assert.equal(other.session(session.id).requestReaderThreadId, undefined);
  const sameComputer = new Store(path.dirname(store.file));
  await sameComputer.load();
  assert.equal(
    sameComputer.session(session.id).threadId,
    "이컴퓨터에만있는Codex대화",
  );
  assert.equal(sameComputer.session(session.id).requestReaderThreadId,saved.threadId);
});

test("이전 장문 읽기 표시는 이 컴퓨터의 원래 대화와 개정이 모두 일치할 때만 복구한다",async t=>{
  const {root,store,directory,project,session}=await fixture(t);
  const threadId=randomUUID(), live=store.session(session.id);
  live.threadId=threadId;live.messages.push(message("예전 장문 대화"));await store.save();
  const repo=store.repositories.get(project.id), revision=repo.heads.get(session.id);
  const file=path.join(repo.history,session.id+"--"+revision+".json"),record=JSON.parse(await fs.readFile(file,"utf8"));
  record.session.requestReaderThreadId=threadId;
  const oldBytes=JSON.stringify(record);await fs.writeFile(file,oldBytes);
  const source=JSON.parse(await fs.readFile(store.file,"utf8"));
  assert.equal(source.localThreads[session.id].requestReader,undefined);
  const same=new Store(path.dirname(store.file));await same.load();
  assert.equal(same.session(session.id).requestReaderThreadId,threadId);
  const otherFolder=path.join(root,"원본 복사");await fs.cp(directory,otherFolder,{recursive:true});
  const other=new Store(path.join(root,"새 기기"));const otherProject=await other.addProject(otherFolder);
  assert.equal(other.session(session.id).requestReaderThreadId,undefined);
  assert.equal(other.repositories.get(otherProject.id).heads.get(session.id),revision,"읽기 표시를 제거하려고 새 개정을 쓰지 않는다");
  const stale=new Store(path.join(root,"오래된 연결"));await fs.mkdir(path.dirname(stale.file));
  source.localThreads[session.id].revision=randomUUID();await fs.writeFile(stale.file,JSON.stringify(source));
  await stale.load();assert.equal(stale.session(session.id).requestReaderThreadId,undefined);
  await same.save();assert.equal(JSON.parse(await fs.readFile(store.file,"utf8")).localThreads[session.id].requestReader,true);
  assert.equal(await fs.readFile(file,"utf8"),oldBytes,"이전 개정 원본을 보존한다");
});

test("이름이 같은 다른 프로젝트는 식별자를 분리하고 동일 프로젝트 복사본은 중복 연결하지 않는다", async (t) => {
  const { root, directory, store, project } = await fixture(t);
  const sibling = path.join(root, "다른상위", path.basename(directory));
  await fs.mkdir(sibling, { recursive: true });
  const second = await store.addProject(sibling);
  assert.equal(second.name, project.name);
  assert.notEqual(second.id, project.id);
  const duplicate = path.join(root, "복사한 원본");
  await fs.cp(directory, duplicate, { recursive: true });
  await assert.rejects(store.addProject(duplicate), /복사본은 동시에 연결/);
});

test("다른 컴퓨터에서 먼저 바뀐 대화는 덮어쓰지 않고 모든 기존 개정을 보존한다", async (t) => {
  const { root, directory, store, project, session } = await fixture(t);
  const other = new Store(path.join(root, "다른설정"));
  await other.load();
  await other.addProject(directory);
  other.session(session.id).title = "다른 컴퓨터의 변경";
  await other.save();
  const history = path.join(directory, ".flowrium", "sessions");
  const names = await fs.readdir(history);
  const before = await Promise.all(
    names.map((name) => fs.readFile(path.join(history, name), "utf8")),
  );
  store.session(session.id).title = "충돌하는 로컬 변경";
  await assert.rejects(store.save(), /동기화 충돌/);
  assert.deepEqual(await fs.readdir(history), names);
  assert.deepEqual(
    await Promise.all(
      names.map((name) => fs.readFile(path.join(history, name), "utf8")),
    ),
    before,
  );
  const restored = await ProjectStore.open(directory);
  assert.equal(restored.saved.get(session.id).title, "다른 컴퓨터의 변경");
  assert.equal(restored.id, project.id);
});

test("같은 부모에서 갈라진 개정과 충돌 사본을 발견하면 원본을 유지한다", async (t) => {
  const { directory, session } = await fixture(t);
  const history = path.join(directory, ".flowrium", "sessions");
  const originalName = (await fs.readdir(history))[0];
  const original = JSON.parse(
    await fs.readFile(path.join(history, originalName), "utf8"),
  );
  for (const title of ["컴퓨터 A", "컴퓨터 B"]) {
    const revision = randomUUID();
    const record = {
      ...original,
      revision,
      parentRevision: original.revision,
      session: { ...original.session, title },
    };
    await fs.writeFile(
      path.join(history, `${session.id}--${revision}.json`),
      JSON.stringify(record),
    );
  }
  const before = await fs.readdir(history);
  await assert.rejects(ProjectStore.open(directory), /동기화 충돌/);
  assert.deepEqual(await fs.readdir(history), before);
  const otherDirectory = path.join(directory, "충돌파일 검증");
  await fs.mkdir(otherDirectory);
  const other = await ProjectStore.open(otherDirectory);
  const conflictName = path.join(other.root, "project (conflicted copy).json");
  await fs.writeFile(conflictName, "{}");
  await assert.rejects(ProjectStore.open(otherDirectory), /동기화 충돌/);
  assert.equal(await fs.readFile(conflictName, "utf8"), "{}");
});

test("파싱 실패와 잘못된 날짜가 있는 프로젝트 기록을 수정하지 않는다", async (t) => {
  const { directory } = await fixture(t);
  const history = path.join(directory, ".flowrium", "sessions");
  const file = path.join(history, (await fs.readdir(history))[0]);
  const record = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, "{broken");
  await assert.rejects(ProjectStore.open(directory), /손상/);
  assert.equal(await fs.readFile(file, "utf8"), "{broken");
  record.session.updatedAt = "유효하지 않은 날짜";
  const invalid = JSON.stringify(record);
  await fs.writeFile(file, invalid);
  await assert.rejects(ProjectStore.open(directory), /대화 형식/);
  assert.equal(await fs.readFile(file, "utf8"), invalid);
});

test("구버전 로컬 기록은 선택 폴더로 이관하고 원본 파일을 변경하지 않는다", async (t) => {
  const { root, directory, project } = await fixture(t);
  const registry = path.join(root, "구버전 설정");
  await fs.mkdir(registry);
  const now = new Date().toISOString();
  const imported = {
    id: randomUUID(),
    projectId: project.id,
    title: "구버전 대화",
    messages: [message("보존할 원본 대화")],
    createdAt: now,
    updatedAt: now,
    threadId: randomUUID(),
  };
  const source = JSON.stringify({
    projects: [project],
    sessions: [imported],
    settings: { effort: "medium", theme: "light" },
  });
  const legacyFile = path.join(registry, "workspace.json");
  await fs.writeFile(legacyFile, source);
  const migrated = new Store(registry);
  await migrated.load();
  migrated.state.projects[0].name = '아직 저장하지 않은 이름';
  migrated.session(imported.id).threadId = randomUUID();
  await migrated.saveSettings({ theme: 'dark' });
  const reopened = new Store(registry);
  await reopened.load();
  assert.equal(
    reopened.session(imported.id).messages[0].text,
    "보존할 원본 대화",
  );
  assert.equal(reopened.session(imported.id).threadId, imported.threadId);
  assert.equal(reopened.state.projects[0].name, project.name);
  assert.equal(reopened.state.settings.theme, 'dark');
  assert.equal(await fs.readFile(legacyFile, "utf8"), source);
  assert.equal(
    (await fs.readFile(migrated.file, "utf8")).includes("보존할 원본 대화"),
    false,
  );
  assert.equal(
    (await ProjectStore.open(directory)).saved.has(imported.id),
    true,
  );
});

test("대화 삭제는 이전 개정을 지우지 않고 삭제 개정으로 복원 상태를 유지한다", async (t) => {
  const { directory, store, session } = await fixture(t);
  const history = path.join(directory, ".flowrium", "sessions");
  const before = await fs.readdir(history);
  await store.deleteSession(session.id);
  const after = await fs.readdir(history);
  assert.equal(
    before.every((name) => after.includes(name)),
    true,
  );
  assert.equal(after.length, before.length + 1);
  assert.equal(
    (await ProjectStore.open(directory)).saved.has(session.id),
    false,
  );
});

test("구버전과 프로젝트에 같은 대화의 다른 내용이 있으면 양쪽 원본을 보존한다", async (t) => {
  const { root, directory, project, session } = await fixture(t);
  const registry = path.join(root, "충돌하는 구버전");
  await fs.mkdir(registry);
  const legacy = JSON.stringify({
    projects: [project],
    sessions: [{ ...session, title: "프로젝트와 다른 로컬 제목" }],
    settings: { effort: "medium", theme: "light" },
  });
  const legacyFile = path.join(registry, "workspace.json");
  await fs.writeFile(legacyFile, legacy);
  const history = path.join(directory, ".flowrium", "sessions");
  const names = await fs.readdir(history);
  const before = await Promise.all(
    names.map((name) => fs.readFile(path.join(history, name), "utf8")),
  );
  await assert.rejects(
    new Store(registry).load(),
    /기존 로컬 기록과 프로젝트 기록이 다릅니다/,
  );
  assert.equal(await fs.readFile(legacyFile, "utf8"), legacy);
  assert.deepEqual(
    await Promise.all(
      names.map((name) => fs.readFile(path.join(history, name), "utf8")),
    ),
    before,
  );
});

test("기록 폴더가 선택 폴더 밖을 가리키는 링크면 외부 위치에 기록을 쓰지 않는다", async (t) => {
  if (process.platform === "win32") {
    t.skip("윈도 심볼릭 링크 권한에 의존하는 검증");
    return;
  }
  const { root } = await fixture(t);
  const project = path.join(root, "링크가 있는 프로젝트");
  const outside = path.join(root, "보호할 다른 폴더");
  await fs.mkdir(project);
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(project, ".flowrium"));
  await assert.rejects(ProjectStore.open(project), /다른 위치/);
  assert.deepEqual(await fs.readdir(outside), []);
});

test("기존 외관의 파란 기본값, 강조색 독립 저장과 저장 실패 복원", async t => {
  const {store,root} = await fixture(t);
  const directory = path.join(root, "컴퓨터A 설정");
  await store.saveSettings({theme:"dark",model:"demo-model",accentColor:"green"});
  const fresh = new Store(directory);await fresh.load();
  assert.equal(fresh.state.settings.accentColor,"green");
  assert.equal(fresh.state.settings.theme,"dark");
  await assert.rejects(fresh.saveSettings({accentColor:"invalid"}),/강조색/);
  const previous=await fs.readFile(store.file,'utf8');
  const rename=t.mock.method(fs,'rename',async ()=>{throw Error("시험용 저장 실패");});
  await assert.rejects(fresh.saveSettings({accentColor:"purple"}),/저장 실패/);
  rename.mock.restore();
  assert.equal(fresh.state.settings.accentColor,"green");
  assert.equal(await fs.readFile(store.file,'utf8'),previous);
  assert.deepEqual(await fs.readdir(path.dirname(store.file)),[path.basename(store.file)]);
  const registry=JSON.parse(await fs.readFile(store.file,"utf8"));
  for(const value of [undefined,"invalid"]){
    registry.settings.accentColor=value;
    await fs.writeFile(store.file,JSON.stringify(registry));
    const old=new Store(directory);await old.load();
    assert.equal(old.state.settings.accentColor,"blue");
    assert.equal(old.state.settings.theme,"dark");
    assert.equal(old.state.settings.model,"demo-model");
  }
});

test("동시 자동 저장이 순서를 지키고 실패한 값을 다음 설정에 섞지 않는다", async t => {
  const {store,root}=await fixture(t);
  await store.saveSettings({theme:'light',chatDefaults:{approval:'on-request',compactAt:73}});
  const realRename=fs.rename;
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  let failOnce=true;
  t.mock.method(fs,'rename',async (source,target)=>{
    if(target===store.file && failOnce){
      failOnce=false;
      started.resolve();
      await finish.promise;
      throw Error('첫 자동 저장 실패');
    }
    return realRename(source,target);
  });
  const rejected=assert.rejects(store.saveSettings({theme:'dark'}),/첫 자동 저장 실패/);
  await started.promise;
  const projectSave=store.save();
  let next,last;
  try {
    assert.equal(JSON.parse(await fs.readFile(store.file,'utf8')).settings.theme,'light');
    next=store.saveSettings({accentColor:'purple',chatDefaults:{askNext:true}},{mergeChatDefaults:true});
    last=store.saveSettings({chatDefaults:{answerLength:'short'}},{mergeChatDefaults:true});
  } finally {
    finish.resolve();
    await projectSave;
  }
  await rejected;
  assert.equal((await next).theme,'light');
  assert.deepEqual((await last).chatDefaults,{approval:'on-request',compactAt:73,askNext:true,answerLength:'short'});
  const reopened=new Store(path.join(root,'컴퓨터A 설정'));
  await reopened.load();
  assert.equal(reopened.state.settings.accentColor,'purple');
  assert.equal(reopened.state.settings.theme,'light');
  assert.deepEqual(reopened.state.settings.chatDefaults,(await last).chatDefaults);
});

test("프로젝트 기록 쓰기가 멈춰 있어도 설정을 먼저 저장하고 다음 기록 쓰기에서 보존한다", async t => {
  const {store,project,session}=await fixture(t);
  const previous=JSON.parse(await fs.readFile(store.file,'utf8'));
  const repository=store.repositories.get(project.id);
  const commit=repository.commit.bind(repository);
  const entered=Promise.withResolvers(), resume=Promise.withResolvers();
  t.mock.method(repository,'commit',async (...args)=>{
    entered.resolve();
    await resume.promise;
    return commit(...args);
  });
  store.state.projects[0].name='저장 대기 중인 프로젝트 이름';
  const chat=store.session(session.id);
  chat.threadId=randomUUID();
  chat.messages.push(message('프로젝트가 나중에 저장할 대화'));
  const writing=store.save();
  await entered.promise;
  const saving=store.saveSettings({accentColor:'purple'});
  let timeout;
  try {
    await Promise.race([
      saving,
      new Promise((_,reject)=>{
        timeout=setTimeout(()=>reject(Error('프로젝트 기록을 기다리지 않고 설정을 저장해야 합니다.')),2000);
      }),
    ]);
    const stored=JSON.parse(await fs.readFile(store.file,'utf8'));
    assert.equal(stored.settings.accentColor,'purple');
    assert.deepEqual(stored.projects,previous.projects);
    assert.deepEqual(stored.localThreads,previous.localThreads);
  } finally {
    clearTimeout(timeout);
    resume.resolve();
    await Promise.all([writing,saving]);
  }
  const reopened=new Store(path.dirname(store.file));
  await reopened.load();
  assert.equal(reopened.state.settings.accentColor,'purple');
  assert.equal(reopened.state.projects[0].name,'저장 대기 중인 프로젝트 이름');
  assert.equal(reopened.session(session.id).threadId,chat.threadId);
  assert.equal(reopened.session(session.id).messages[0].text,'프로젝트가 나중에 저장할 대화');
});

test("등록 파일이 없는 첫 설정 저장은 아직 확정되지 않은 프로젝트를 함께 기록하지 않는다", async t => {
  const {root,project}=await fixture(t);
  const fresh=new Store(path.join(root,'새 기기'));
  await fresh.load();
  fresh.state.projects.push(project);
  await fresh.saveSettings({theme:'dark'});
  const persisted=JSON.parse(await fs.readFile(fresh.file,'utf8'));
  assert.equal(persisted.version,2);
  assert.deepEqual(persisted.projects,[]);
  assert.deepEqual(persisted.localThreads,{});
  const reopened=new Store(path.dirname(fresh.file));
  await reopened.load();
  assert.equal(reopened.state.settings.theme,'dark');
});

test("설정만 저장할 때 형식이 바뀌거나 손상된 기존 등록 파일을 덮어쓰지 않는다", async t => {
  const {store}=await fixture(t);
  const stored=JSON.parse(await fs.readFile(store.file,'utf8'));
  await fs.writeFile(store.file,JSON.stringify({...stored, extra:{ preserved: true }}));
  await store.saveSettings({theme:'dark'});
  assert.deepEqual(JSON.parse(await fs.readFile(store.file,'utf8')).extra, {preserved:true});
  for(const source of ['{', JSON.stringify({...stored, version:3})]){
    await fs.writeFile(store.file,source);
    await assert.rejects(store.saveSettings({theme:'light'}));
    assert.equal(await fs.readFile(store.file,'utf8'),source);
    assert.equal(store.state.settings.theme,'dark');
  }
  const beyondLimit=32*1024*1024+1;
  await fs.truncate(store.file,beyondLimit);
  await assert.rejects(store.saveSettings({theme:'light'}),/허용 크기/);
  assert.equal((await fs.stat(store.file)).size,beyondLimit);
  assert.equal(store.state.settings.theme,'dark');
});
