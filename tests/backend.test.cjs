const {addTrustedFixtureProject} = require('./project-trust-fixture.cjs');
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Store, settings } = require("../electron/store.cjs");
const { CodexClient, resolveCodex } = require("../electron/codex.cjs");
const { Controller } = require("../electron/controller.cjs");

const fakeDescriptor = {
  command: process.execPath,
  prefix: [path.join(__dirname, "backend-fake-codex.cjs")],
  label: "모의 Codex",
  node: true,
};
function eventOnce(controller, predicate) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      controller.removeListener("event", listener);
      reject(new Error("검증 이벤트 대기 시간이 초과됐습니다."));
    }, 5000);
    const listener = (event) => {
      if (predicate(event)) {
        clearTimeout(timeout);
        controller.removeListener("event", listener);
        resolve(event);
      }
    };
    controller.on("event", listener);
  });
}
async function fixture(t) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "flowrium-backend-"),
  );
  const projectPath = path.join(directory, "한글 & 공백 프로젝트");
  await fs.mkdir(projectPath);
  const store = new Store(path.join(directory, "기록"));
  await store.load();
  const project = await addTrustedFixtureProject(store, projectPath);
  const session = await store.createSession(project.id);
  const controller = new Controller(store, { descriptor: fakeDescriptor });
  t.after(async () => {
    await controller.shutdown();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { store, controller, project, session, directory };
}

test("작업 공간은 한글과 공백이 있는 실제 경로와 대화를 원자적으로 보존한다", async (t) => {
  const { store, project, session, directory } = await fixture(t);
  assert.equal(
    project.path,
    await fs.realpath(path.join(directory, "한글 & 공백 프로젝트")),
  );
  assert.equal((await addTrustedFixtureProject(store, project.path)).id, project.id);
  await store.saveSettings({ theme: "light", effort: "high" });
  const restored = new Store(path.join(directory, "기록"));
  await restored.load();
  assert.equal(restored.state.sessions[0].id, session.id);
  assert.equal(restored.state.settings.theme, "light");
  assert.deepEqual(
    (await fs.readdir(path.dirname(store.file))).filter((name) =>
      name.endsWith(".tmp"),
    ),
    [],
  );
  assert.throws(() => settings({ codexPath: "상대/경로" }), /절대 경로/);
  assert.throws(() => settings({ arbitrary: true }), /지원하지 않는 설정/);
});

test("손상된 작업 기록을 조용히 덮어쓰지 않는다", async (t) => {
  const { store, directory } = await fixture(t);
  await fs.writeFile(store.file, "{broken");
  const restored = new Store(path.join(directory, "기록"));
  await assert.rejects(restored.load(), /원본 파일은 보존/);
  assert.equal(await fs.readFile(store.file, "utf8"), "{broken");
});

test("초기화 후 계정과 모델을 조회하고 인증 정보를 노출하지 않는다", async (t) => {
  const { controller } = await fixture(t);
  const result = await controller.connect();
  assert.equal(result.status.authenticated, true);
  assert.equal(result.accountLabel, "ChatGPT(Pro)");
  assert.equal(result.status.accountLabel, "ChatGPT(Pro)");
  assert.equal(result.status.accountPlan, "pro");
  assert.equal(result.models[0].id, "test-model");
  assert.equal(
    JSON.stringify(result).includes("개인정보를 출력하지 않음"),
    false,
  );
  assert.equal(
    (await controller.login()).authUrl.startsWith("https://auth.openai.com/"),
    true,
  );
});

test("계획 작업도 신뢰한 프로젝트 범위에서 실행되고 스트리밍 후 최종 응답과 대화 식별자를 저장한다", async (t) => {
  const { store, controller, session } = await fixture(t);
  const deltas = [];
  controller.on("event", (event) => {
    if (event.type === "delta") deltas.push(event.text);
  });
  const done = eventOnce(controller, (event) => event.type === "done");
  assert.equal(
    (
      await controller.send({
        sessionId: session.id,
        text: "구조를 설명해 줘",
        mode: "plan",
      })
    ).accepted,
    true,
  );
  assert.equal((await done).status, "completed");
  const saved = store.session(session.id);
  assert.equal(saved.messages[0].text, "구조를 설명해 줘");
  assert.equal(saved.messages[1].text, "확인한 결과입니다. / workspaceWrite");
  assert.equal(deltas.join(""), "확인한 결과입니다.");
  assert.match(saved.threadId, /^thread-/);
  const doneAgain = eventOnce(controller, (event) => event.type === "done");
  await controller.send({
    sessionId: session.id,
    text: "구현해 줘",
    mode: "build",
  });
  await doneAgain;
  assert.equal(
    saved.messages.at(-1).text,
    "확인한 결과입니다. / workspaceWrite",
  );
});

test("동시 대화 실행을 구분하고 실행 중 추가 지시는 대기시키며 삭제는 차단한다", async (t) => {
  const { store, controller, project, session } = await fixture(t);
  const second = await store.createSession(project.id);
  const firstDone = eventOnce(
    controller,
    (event) => event.type === "done" && event.sessionId === session.id,
  );
  const secondDone = eventOnce(
    controller,
    (event) => event.type === "done" && event.sessionId === second.id,
  );
  await controller.send({
    sessionId: session.id,
    text: "대기검증",
    mode: "plan",
  });
  const queued=await controller.send({sessionId:session.id,text:"추가 지시",mode:"plan"});
  assert.equal(queued.queued,true);
  assert.equal(controller.messageQueue.list(session.id)[0].text,"추가 지시");
  await controller.messageQueue.cancel(session.id,queued.queueId);
  await assert.rejects(
    controller.deleteSession(session.id),
    /삭제할 수 없습니다/,
  );
  await controller.send({
    sessionId: second.id,
    text: "검토해 줘",
    mode: "review",
  });
  assert.equal((await secondDone).status, "completed");
  await controller.interrupt(session.id);
  assert.equal((await firstDone).status, "interrupted");
  assert.equal(store.session(session.id).messages.at(-1).role, "system");
});

test("계획 작업에서 직접 승인을 선택하면 사용자의 결정을 프로토콜에 전달한다", async (t) => {
  const { controller, session, store } = await fixture(t);
  store.session(session.id).preferences={approval:'manual'};
  const approval = eventOnce(controller, (event) => event.type === "approval");
  const done = eventOnce(controller, (event) => event.type === "done");
  await controller.send({
    sessionId: session.id,
    text: "승인검증",
    mode: "plan",
  });
  const request = await approval;
  assert.match(request.details, /검증용 명령/);
  controller.client.decide(request.requestId, "decline");
  await done;
  assert.equal(
    store.session(session.id).messages.at(-1).text,
    "확인한 결과입니다. / decline",
  );
  assert.throws(
    () => controller.client.decide(request.requestId, "accept"),
    /이미 종료/,
  );
});

test("스트리밍의 새 응답 조각은 바로 붙이고 앞선 조각의 지연 응답은 원래 위치에 반영한다", async (t) => {
  const { controller, session, store } = await fixture(t);
  const events=[];
  controller.on('event',event=>events.push(event));
  const run={sessionId:session.id,items:new Map(),itemOrder:[]};
  controller.updateText(run,'first','첫 응답',true);
  controller.updateText(run,'second','두 번째',true);
  controller.updateText(run,'first',' 수정',true);
  controller.updateText(run,'second',' 응답',true);
  controller.updateText(run,'second','두 번째 응답',false);
  controller.updateText(run,'first','첫 응답 수정',false);
  assert.deepEqual(events.map(event=>event.type==='delta'?event.text:event.session.messages.at(-1).text),[
    '첫 응답','\n\n두 번째','첫 응답 수정\n\n두 번째',' 응답',
  ]);
  assert.equal(store.session(session.id).messages.at(-1).text,'첫 응답 수정\n\n두 번째 응답');
});

test("토큰 사용량만 바뀌면 전체 대화 본문을 다시 전달하지 않는다", async (t) => {
  const { controller, session, store } = await fixture(t);
  const stored = store.session(session.id);
  stored.threadId = "local-usage-test";
  const event = eventOnce(controller, value=>value.sessionId===session.id);
  await controller.notification({method:"thread/tokenUsage/updated",params:{
    threadId:stored.threadId,tokenUsage:{last:{inputTokens:124,outputTokens:6},total:{totalTokens:302},modelContextWindow:1000},
  }});
  const payload = await event;
  assert.equal(payload.type,"contextUsage");
  assert.equal(payload.contextUsage,stored.context);
  assert.equal(payload.contextUsage.used,130);
  assert.equal(payload.contextUsage.total,302);
  assert.equal(payload.contextUsage.percent,13);
  assert.equal(Object.hasOwn(payload,"session"),false);
});

test("기본 자동 심사는 직접 승인으로 넘어온 요청을 대신 승인하거나 표시하지 않는다", async (t) => {
  const { controller, session, store } = await fixture(t);
  const approvalRequests = [];
  controller.on('event', event => {
    if (event.type === 'approval') approvalRequests.push(event);
  });
  const done = eventOnce(controller, event => event.type === 'done');
  await controller.send({sessionId:session.id,text:'승인검증',mode:'plan'});
  assert.equal((await done).status,'completed');
  assert.equal(approvalRequests.length,0);
  assert.equal(store.session(session.id).messages.at(-1).text,'확인한 결과입니다. / decline');
});

test("하위 프로세스 종료는 실행 잠금과 요청을 정리하고 실패를 기록한다", async (t) => {
  const { controller, session, store } = await fixture(t);
  const done = eventOnce(controller, (event) => event.type === "done");
  await controller.send({
    sessionId: session.id,
    text: "강제종료",
    mode: "plan",
  });
  assert.equal((await done).status, "failed");
  assert.equal(controller.runs.size, 0);
  assert.match(store.session(session.id).messages.at(-1).text, /연결이 종료/);
});

test("명령 문자열을 셸로 해석하지 않고 실행 파일을 찾는다", async () => {
  const found = await resolveCodex(process.execPath);
  assert.equal(found.command, process.execPath);
  assert.deepEqual(found.prefix, []);
  await assert.rejects(
    resolveCodex(path.join(os.tmpdir(), "flowrium-없는-실행파일")),
    /지정한 Codex 실행 파일/,
  );
  const client = new CodexClient({ descriptor: fakeDescriptor });
  await client.start();
  assert.equal(client.ready, true);
  client.close();
});

test("명시적으로 추가 승인을 끈 검토 작업은 서버의 승인 요청을 거절한다", async (t) => {
  const { controller, session, store } = await fixture(t);
  store.session(session.id).preferences={approval:"never"};
  let approvals = 0;
  controller.on("event", (event) => {
    if (event.type === "approval") approvals++;
  });
  const done = eventOnce(controller, (event) => event.type === "done");
  await controller.send({
    sessionId: session.id,
    text: "승인검증",
    mode: "review",
  });
  await done;
  assert.equal(approvals, 0);
  assert.equal(
    store.session(session.id).messages.at(-1).text,
    "확인한 결과입니다. / decline",
  );
});

test("전송 전 저장 실패는 메시지와 실행 잠금을 되돌려 중복 없는 재시도를 허용한다", async (t) => {
  const { controller, store, session } = await fixture(t);
  const originalSave = store.save.bind(store);
  const before = structuredClone(store.session(session.id));
  store.save = async () => {
    throw new Error("검증용 저장 실패");
  };
  await assert.rejects(
    controller.send({
      sessionId: session.id,
      text: "저장되지 않는 전송",
      mode: "plan",
    }),
    /저장 실패/,
  );
  assert.deepEqual(store.session(session.id), before);
  assert.equal(controller.runs.size, 0);
  store.save = originalSave;
  const done = eventOnce(controller, (event) => event.type === "done");
  await controller.send({
    sessionId: session.id,
    text: "정상 재시도",
    mode: "plan",
  });
  await done;
  assert.equal(
    store.session(session.id).messages.filter((item) => item.role === "user")
      .length,
    1,
  );
});

test("완료 시 저장 실패도 응답을 보존하고 완료 이벤트와 잠금 해제를 알린다", async (t) => {
  const { controller, store, session } = await fixture(t);
  const originalSave = store.save.bind(store);
  const started = eventOnce(
    controller,
    (event) =>
      event.type === "status" &&
      event.sessionId &&
      event.text === "Codex가 작업하고 있습니다.",
  );
  const done = eventOnce(controller, (event) => event.type === "done");
  await controller.send({
    sessionId: session.id,
    text: "완료 저장 검증",
    mode: "plan",
  });
  await started;
  let finalSaveFailures = 0;
  store.save = async (...args) => {
    // turn/started 이후에도 턴 식별자 저장이 남을 수 있으므로 완료 저장만 실패시킨다.
    if (controller.runs.get(session.id)?.finalized) {
      finalSaveFailures++;
      throw new Error("검증용 저장 실패");
    }
    return originalSave(...args);
  };
  const result = await done;
  assert.equal(finalSaveFailures, 1);
  assert.equal(result.status, "completed");
  assert.match(result.text, /기록을 저장하지 못했습니다/);
  assert.equal(controller.runs.size, 0);
  assert.match(store.session(session.id).messages.at(-1).text, /확인한 결과/);
  store.save = originalSave;
  await store.save();
});

test("ChatGPT 로그인 없이 API 키 또는 인증 불필요 응답으로 작업을 시작하지 않는다", async (t) => {
  const { store, session } = await fixture(t);
  for (const flag of ["--api-account", "--no-account"]) {
    const controller = new Controller(store, {
      descriptor: {
        ...fakeDescriptor,
        prefix: [...fakeDescriptor.prefix, flag],
      },
    });
    t.after(() => controller.shutdown());
    assert.equal((await controller.connect()).status.authenticated, false);
    const done = eventOnce(controller, (event) => event.type === "done");
    await controller.send({
      sessionId: session.id,
      text: "ChatGPT 인증 검증",
      mode: "plan",
    });
    assert.equal((await done).status, "failed");
    assert.match(
      store.session(session.id).messages.at(-1).text,
      /ChatGPT 계정으로 로그인/,
    );
    await controller.shutdown();
  }
});

test("토큰 스트리밍은 파일을 만들지 않고 요청과 서버 턴 식별자 및 완료만 저장한다", async (t) => {
  const { store, controller, project, session } = await fixture(t);
  const history = path.join(project.path, ".flowrium", "sessions");
  const before = (await fs.readdir(history)).length;
  const done = eventOnce(controller, (event) => event.type === "done");
  await controller.send({
    sessionId: session.id,
    text: "저장 횟수 검증",
    mode: "plan",
  });
  await done;
  assert.equal((await fs.readdir(history)).length, before + 3);
});
