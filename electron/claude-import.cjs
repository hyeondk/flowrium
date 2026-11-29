const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { samePath } = require('./path-boundary.cjs');
const { UUID, SESSION_REVISION_BYTES, validateDate, validateSession } = require('./project-store.cjs');

const pageSize = 200;
const maxPages = 500;
const maxListedSessions = 1000;
const unguarded = () => {};
const loadOfficialSdk = () => import('@anthropic-ai/claude-agent-sdk');

function sourceId(value) {
  return typeof value === 'string' && value.length === 36 && UUID.test(value) ? value.toLowerCase() : undefined;
}

function copyId(projectId, id) {
  const hex = createHash('sha256').update('flowrium:claude-code:' + projectId + ':' + id).digest('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16),
    'a' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}

function date(value) {
  if (validateDate(value)) return new Date(value).toISOString();
  if (typeof value === 'number' && Number.isFinite(new Date(value).getTime())) return new Date(value).toISOString();
  return undefined;
}

function title(record) {
  const text = [record.customTitle, record.summary, record.firstPrompt].find(value =>
    typeof value === 'string' && value.trim());
  return text?.trim().slice(0, 300) || '제목 없는 Claude Code 대화';
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n\n');
}

async function linkedProject(store, id, guard) {
  guard();
  if (!sourceId(id)) throw Error('연결한 프로젝트를 선택해 주세요.');
  const project = store.project(id);
  const location = project.path;
  if (project.conversationScope || typeof location !== 'string' || !path.isAbsolute(location))
    throw Error('연결한 프로젝트를 선택해 주세요.');
  const cwd = await fs.realpath(location).catch(() => undefined);
  const info = cwd && await fs.stat(cwd).catch(() => undefined);
  guard();
  if (!info?.isDirectory() || !samePath(cwd, location) || store.project(id).path !== location)
    throw Error('프로젝트 폴더의 연결 위치를 확인해 주세요.');
  return { id, cwd };
}

async function belongsToDirectory(row, cwd, guard) {
  if (typeof row?.cwd !== 'string' || !path.isAbsolute(row.cwd)) return false;
  if (samePath(row.cwd, cwd)) return true;
  const actual = await fs.realpath(row.cwd).catch(() => undefined);
  guard();
  return Boolean(actual && samePath(actual, cwd));
}

async function sourceSessions(sdk, cwd, guard) {
  guard();
  const rows = await sdk.listSessions({ dir: cwd, includeWorktrees: false, limit: maxListedSessions + 1 })
    .catch(() => { throw Error('이 프로젝트의 Claude Code 대화 목록을 읽지 못했습니다. 기록 폴더의 접근 권한을 확인해 주세요.'); });
  guard();
  const matches = new Map();
  const checkedPaths = new Map();
  for (const row of rows.slice(0, maxListedSessions)) {
    const id = sourceId(row?.sessionId);
    if (!id) continue;
    if (!checkedPaths.has(row.cwd)) {
      const belongs = await belongsToDirectory(row, cwd, guard);
      guard();
      checkedPaths.set(row.cwd, belongs);
    }
    if (checkedPaths.get(row.cwd) && !matches.has(id)) matches.set(id, row);
  }
  return { matches, limited: rows.length > maxListedSessions };
}

async function sourceSession(sdk, id, cwd, guard) {
  guard();
  const row = await sdk.getSessionInfo(id, { dir: cwd })
    .catch(() => { throw Error('선택한 Claude Code 대화 정보를 읽지 못했습니다. 원본 앱에서 기록을 확인해 주세요.'); });
  guard();
  if (sourceId(row?.sessionId) !== id || !await belongsToDirectory(row, cwd, guard)) return undefined;
  return row;
}

async function readMessages(sdk, row, cwd, importedAt, guard) {
  if (row.fileSize > SESSION_REVISION_BYTES) throw Error('이 Claude Code 대화의 원본이 128MB를 넘었습니다. 원본 앱에서 확인해 주세요.');
  const messages = [], seen = new Set(), seenPages = new Set();
  let totalBytes = 0;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
    guard();
    const page = await sdk.getSessionMessages(row.sessionId, { dir: cwd, limit: pageSize, offset: pageNumber * pageSize })
      .catch(() => { throw Error('선택한 Claude Code 대화의 본문을 읽지 못했습니다. 원본 앱에서 기록을 확인해 주세요.'); });
    guard();
    const boundary = JSON.stringify([page[0]?.uuid, page.at(-1)?.uuid]);
    if (seenPages.has(boundary) || page.length > pageSize)
      throw Error('Claude Code 대화가 읽는 중에 바뀌었습니다. 다시 가져와 주세요.');
    seenPages.add(boundary);
    for (const item of page) {
      if (sourceId(item?.session_id) !== sourceId(row.sessionId))
        throw Error('선택한 Claude Code 대화와 원본 식별자가 다릅니다.');
      const id = sourceId(item.uuid);
      const role = item.type;
      if (!id || seen.has(id) || item.parent_tool_use_id != null || item.parent_agent_id != null ||
          !['user', 'assistant'].includes(role) || (item.message?.role && item.message.role !== role)) continue;
      const text = messageText(item.message?.content);
      if (!text.trim()) continue;
      const createdAt = date(item.timestamp);
      const message = { id, role, text, provider: 'claude', createdAt: createdAt || importedAt,
        ...(!createdAt && { sourceTimestampUnknown: true }) };
      totalBytes += Buffer.byteLength(JSON.stringify(message));
      if (totalBytes > SESSION_REVISION_BYTES) throw Error('저장할 Claude Code 대화가 128MB를 넘었습니다. 원본 앱에서 확인해 주세요.');
      messages.push(message);
      seen.add(id);
    }
    if (page.length < pageSize) {
      if (!messages.length) throw Error('선택한 Claude Code 대화에 가져올 메시지가 없습니다.');
      return messages;
    }
  }
  throw Error('Claude Code 대화의 메시지가 너무 많아 가져올 수 없습니다. 원본 앱에서 확인해 주세요.');
}

function createClaudeCodeImport({ store, loadSdk = loadOfficialSdk }) {
  let pendingImports = Promise.resolve();
  const cached = (projectId, id) => store.state.sessions.find(session =>
    session.projectId === projectId && sourceId(session.claudeCode?.sessionId) === id);

  async function openSdk(guard) {
    let sdk;
    try {
      sdk = await loadSdk();
    } catch {
      throw Error('Claude Code 대화 읽기 기능을 열지 못했습니다. Flowrium 설치 상태를 확인해 주세요.');
    }
    guard();
    return sdk;
  }

  async function list(projectId, guard = unguarded) {
    const project = await linkedProject(store, projectId, guard);
    const sdk = await openSdk(guard);
    const { matches, limited } = await sourceSessions(sdk, project.cwd, guard);
    const sessions = [...matches.entries()].map(([id, row]) => ({
      id, title: title(row), updatedAt: date(row.lastModified), imported: Boolean(cached(project.id, id)),
    }));
    return { sessions, limited };
  }

  async function apply(projectId, sessionIds, guard) {
    guard();
    if (!Array.isArray(sessionIds) || !sessionIds.length || sessionIds.length > maxListedSessions ||
        sessionIds.some(id => !sourceId(id)))
      throw Error('가져올 Claude Code 대화를 선택해 주세요.');
    const ids = [...new Set(sessionIds.map(sourceId))];
    const project = await linkedProject(store, projectId, guard);
    const alreadySaved = ids.map(id => cached(project.id, id));
    const selected = ids.filter((id, index) => !alreadySaved[index]);
    const ready = [];
    if (selected.length) {
      const sdk = await openSdk(guard);
      for (const id of selected) {
        const row = await sourceSession(sdk, id, project.cwd, guard);
        if (!row) throw Error('선택한 프로젝트에 있는 Claude Code 대화만 가져올 수 있습니다.');
        const importedAt = new Date().toISOString();
        const messages = await readMessages(sdk, row, project.cwd, importedAt, guard);
        const current = await sourceSession(sdk, id, project.cwd, guard);
        if (!current || current.fileSize !== row.fileSize || current.lastModified !== row.lastModified)
          throw Error('Claude Code 대화가 읽는 중에 바뀌었습니다. 다시 가져와 주세요.');
        const updatedAt = date(row.lastModified);
        const createdAt = date(row.createdAt) || messages.find(item => !item.sourceTimestampUnknown)?.createdAt || updatedAt || importedAt;
        const session = { id: copyId(project.id, id), projectId: project.id, title: title(row), provider: 'claude',
          createdAt, updatedAt: updatedAt || createdAt, messages, claudeCode: { sessionId: id } };
        validateSession(session, project.id);
        ready.push(session);
      }
    }
    const verified = await linkedProject(store, projectId, guard);
    if (!samePath(verified.cwd, project.cwd)) throw Error('프로젝트의 연결 위치가 바뀌었습니다. 대화를 다시 선택해 주세요.');
    const received = new Map();
    for (const session of ready) {
      guard();
      const saved = await store.restoreSession(session);
      guard();
      received.set(session.claudeCode.sessionId, saved);
    }
    return {
      sessions: ids.map((id, index) => {
        const { id: savedId, title: savedTitle } = alreadySaved[index] || received.get(id);
        return { id: savedId, title: savedTitle };
      }),
      imported: ready.length,
      alreadyImported: ids.length - ready.length,
    };
  }

  function importSessions(projectId, sessionIds, guard = unguarded) {
    const task = pendingImports.then(() => apply(projectId, sessionIds, guard));
    pendingImports = task.catch(() => {});
    return task;
  }

  async function resolve(flowriumSessionId, guard = unguarded) {
    guard();
    if (!sourceId(flowriumSessionId)) throw Error('가져온 Claude Code 대화를 선택해 주세요.');
    const item = store.session(flowriumSessionId);
    const id = sourceId(item.claudeCode?.sessionId);
    if (!id) throw Error('가져온 Claude Code 대화를 선택해 주세요.');
    const project = await linkedProject(store, item.projectId, guard);
    const sdk = await openSdk(guard);
    const row = await sourceSession(sdk, id, project.cwd, guard);
    if (!row) throw Error('이 컴퓨터의 프로젝트 폴더에서 Claude Code 원본 대화를 찾지 못했습니다.');
    const verified = await linkedProject(store, item.projectId, guard);
    if (!samePath(verified.cwd, project.cwd) || store.session(flowriumSessionId) !== item)
      throw Error('선택한 대화가 바뀌었습니다. 다시 열어 주세요.');
    return { sessionId: row.sessionId, cwd: project.cwd };
  }

  return { list, importSessions, resolve };
}

module.exports = { createClaudeCodeImport };
