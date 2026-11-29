const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createClaudeCodeImport } = require('../electron/claude-import.cjs');
const { validateSession } = require('../electron/project-store.cjs');
const { Store } = require('../electron/store.cjs');

const recordedAt = '2026-11-28T08:00:00.000Z';
const repliedAt = '2026-11-28T08:01:00.000Z';

async function fixture(t) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-claude-import-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const directory = await fs.realpath(temporary);
  const registry = path.join(directory, '설정');
  const cwd = path.join(directory, '한글 프로젝트');
  await fs.mkdir(cwd);
  const store = new Store(registry);
  await store.load();
  const project = await store.addProject(cwd);
  return { directory, registry, cwd: project.path, store, project };
}

function modelRecord(cwd, overrides = {}) {
  return {
    sessionId: randomUUID(), cwd, customTitle: '프로젝트 시험 대화',
    createdAt: Date.parse(recordedAt), lastModified: Date.parse(repliedAt), fileSize: 200,
    ...overrides,
  };
}

function sourceMessage(session_id, type, content, options = {}) {
  return { uuid: randomUUID(), session_id, type, message: { role: type, content }, ...options };
}

function mockSdk(records, messages) {
  return {
    async listSessions(options) { return records.slice(0, options.limit); },
    async getSessionInfo(id) { return records.find(record => record.sessionId === id); },
    async getSessionMessages(id, { limit, offset }) { return messages.get(id)?.slice(offset, offset + limit) || []; },
  };
}

test('preserves ordered text and original dates and reopens the existing copy after restart', async t => {
  const { store, registry, project, cwd } = await fixture(t);
  const source = modelRecord(cwd);
  const first = sourceMessage(source.sessionId, 'user', '  먼저 확인해줘.\n문장 줄을 유지해줘.', { timestamp: recordedAt });
  const last = sourceMessage(source.sessionId, 'assistant', [{ type: 'text', text: '첫 줄' },
    { type: 'tool_use', name: 'read_file', input: { path: 'private-source.txt' } },
    { type: 'text', text: '다음 줄' }]);
  const raw = [first, sourceMessage(source.sessionId, 'assistant', '하위 에이전트', { parent_tool_use_id: 'agent-1' }),
    sourceMessage(source.sessionId, 'user', [{ type: 'tool_result', content: '도구 출력' }]), last];
  const sdk = mockSdk([source], new Map([[source.sessionId, raw]]));
  const runtime = createClaudeCodeImport({ store, loadSdk: () => sdk });
  assert.deepEqual(await runtime.list(project.id), {
    sessions: [{ id: source.sessionId, title: source.customTitle, updatedAt: repliedAt, imported: false }],
    limited: false,
  });
  const [original, repeat] = await Promise.all([
    runtime.importSessions(project.id, [source.sessionId]),
    runtime.importSessions(project.id, [source.sessionId, source.sessionId.toUpperCase()]),
  ]);
  assert.deepEqual([original.imported, repeat.imported, repeat.alreadyImported], [1, 0, 1]);
  assert.deepEqual(original.sessions, repeat.sessions);
  const id = original.sessions[0].id;
  assert.notEqual(id, source.sessionId);
  const saved = store.session(id);
  assert.equal(saved.createdAt, recordedAt);
  assert.equal(saved.updatedAt, repliedAt);
  assert.equal(saved.provider, 'claude');
  assert.equal(saved.threadId, undefined);
  assert.equal(saved.codexLink, undefined);
  assert.deepEqual(saved.claudeCode, { sessionId: source.sessionId });
  assert.deepEqual(saved.messages.map(message => [message.id, message.text]), [
    [first.uuid, first.message.content], [last.uuid, '첫 줄\n\n다음 줄'],
  ]);
  assert.equal(saved.messages[0].createdAt, recordedAt);
  assert.equal(saved.messages[0].sourceTimestampUnknown, undefined);
  assert.equal(saved.messages[1].sourceTimestampUnknown, true);
  const reloaded = new Store(registry);
  await reloaded.load();
  const reopened = createClaudeCodeImport({ store: reloaded, loadSdk: () => sdk });
  assert.deepEqual(reloaded.session(id).claudeCode, saved.claudeCode);
  assert.equal(reloaded.session(id).messages[1].sourceTimestampUnknown, true);
  assert.equal((await reopened.list(project.id)).sessions[0].imported, true);
  assert.equal((await reopened.importSessions(project.id, [source.sessionId])).alreadyImported, 1);
  assert.deepEqual(await reopened.resolve(id), { sessionId: source.sessionId, cwd });
  assert.throws(() => validateSession({ ...saved, threadId: source.sessionId }, project.id), /원본 정보/);
  assert.throws(() => validateSession({ ...saved, claudeCode: { sessionId: source.sessionId + '\n' } }, project.id), /원본 정보/);
});

test('blocks foreign, missing and mismatched records before writing, and stops on guard changes', async t => {
  const { directory, store, project, cwd } = await fixture(t);
  const other = path.join(directory, '다른 프로젝트');
  await fs.mkdir(other);
  const target = modelRecord(cwd), foreign = modelRecord(other), unknown = modelRecord(undefined);
  const sdk = mockSdk([target, foreign, unknown], new Map([[target.sessionId, [
    sourceMessage(target.sessionId, 'user', '선택된 대화'),
  ]]]));
  const runtime = createClaudeCodeImport({ store, loadSdk: () => sdk });
  assert.deepEqual((await runtime.list(project.id)).sessions.map(row => row.id), [target.sessionId]);
  await assert.rejects(runtime.importSessions(project.id, [target.sessionId, foreign.sessionId]), /선택한 프로젝트/);
  await assert.rejects(runtime.importSessions(project.id, [target.sessionId + '\n']), /대화를 선택/);
  assert.equal(store.state.sessions.length, 0);
  let authorized = true;
  sdk.getSessionMessages = async () => {
    authorized = false;
    return [sourceMessage(target.sessionId, 'user', '잠금 변경')];
  };
  await assert.rejects(runtime.importSessions(project.id, [target.sessionId], () => {
    if (!authorized) throw Error('시험 잠금');
  }), /시험 잠금/);
  assert.equal(store.state.sessions.length, 0);
  sdk.getSessionMessages = async () => [sourceMessage(foreign.sessionId, 'assistant', '잘못된 본문')];
  await assert.rejects(runtime.importSessions(project.id, [target.sessionId]), /원본 식별자/);
  assert.equal(store.state.sessions.length, 0);
});

test('bounds lists and detects a repeated page or a changed source before saving', async t => {
  const { store, project, cwd } = await fixture(t);
  const sources = Array.from({ length: 1001 }, () => modelRecord(cwd));
  const old = sources.at(-1);
  const sdk = mockSdk(sources, new Map());
  let pageCalls = 0;
  const repeated = Array.from({ length: 200 }, () => sourceMessage(old.sessionId, 'user', '시험'));
  sdk.getSessionMessages = async () => { pageCalls++; return repeated; };
  const runtime = createClaudeCodeImport({ store, loadSdk: () => sdk });
  const listed = await runtime.list(project.id);
  assert.equal(listed.limited, true);
  assert.equal(listed.sessions.length, 1000);
  await assert.rejects(runtime.importSessions(project.id, [old.sessionId]), /읽는 중에 바뀌었습니다/);
  assert.equal(pageCalls, 2);
  assert.equal(store.state.sessions.length, 0);
  sdk.getSessionMessages = async () => {
    sources[1000] = { ...old, fileSize: old.fileSize + 3 };
    return [repeated[0]];
  };
  await assert.rejects(runtime.importSessions(project.id, [old.sessionId]), /읽는 중에 바뀌었습니다/);
  assert.equal(store.state.sessions.length, 0);
});

test('reads real local JSONL using the pinned SDK without credentials and never changes the source', async t => {
  const { directory, store, project, cwd } = await fixture(t);
  const claude = path.join(directory, 'claude-home');
  const encoded = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  const source = path.join(claude, 'projects', encoded);
  await fs.mkdir(source, { recursive: true });
  const sessionId = randomUUID(), first = randomUUID(), second = randomUUID();
  const jsonl = [
    { uuid: first, type: 'user', sessionId, timestamp: recordedAt, cwd, isSidechain: false, parentUuid: null,
      message: { role: 'user', content: '프로젝트 자료를 읽어줘' } },
    { uuid: second, type: 'assistant', sessionId, timestamp: repliedAt, cwd, isSidechain: false, parentUuid: first,
      message: { role: 'assistant', content: [{ type: 'text', text: '시험 답변입니다.' }] } },
  ].map(line => JSON.stringify(line)).join('\n') + '\n';
  const filename = path.join(source, sessionId + '.jsonl');
  await fs.writeFile(filename, jsonl);
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = claude;
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  });
  t.mock.method(globalThis, 'fetch', async () => { throw Error('로컬 조회 중 네트워크 호출'); });
  const runtime = createClaudeCodeImport({ store });
  assert.equal((await runtime.list(project.id)).sessions[0].id, sessionId);
  const imported = await runtime.importSessions(project.id, [sessionId]);
  const stored = store.session(imported.sessions[0].id);
  assert.deepEqual(stored.messages.map(message => [message.id, message.createdAt]), [[first, recordedAt], [second, repliedAt]]);
  assert.deepEqual(await runtime.resolve(stored.id), { sessionId, cwd });
  assert.equal(await fs.readFile(filename, 'utf8'), jsonl);
  assert.deepEqual(await fs.readdir(source), [sessionId + '.jsonl']);
});
