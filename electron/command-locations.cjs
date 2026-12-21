const fs = require('node:fs/promises');
const path = require('node:path');
const { samePath } = require('./path-boundary.cjs');

const skipDirectories = new Set(['node_modules', 'bower_components', '__pycache__']);
const safePart = value => !!value && !value.startsWith('.') && !/[:\\\x00-\x1f]/u.test(value);
const maxProjects = 32;
const maxVisited = 5000;
const maxResults = 1200;
const maxDepth = 8;

async function realDirectory(directory) {
  const stat = await fs.lstat(directory);
  return stat.isDirectory() && !stat.isSymbolicLink() && samePath(await fs.realpath(directory), directory);
}

async function indexProject(root, projectId, isArtifact) {
  const output = [];
  const queue = [''];
  let visited = 0;
  let limited = false;
  while (queue.length && visited < maxVisited && output.length < maxResults) {
    const relative = queue.shift();
    const directory = path.join(root, relative);
    const found = [];
    try {
      if (!await realDirectory(directory)) continue;
      const entries = await fs.opendir(directory);
      for await (const entry of entries) {
        if (++visited > maxVisited || output.length + found.length >= maxResults) {
          limited = true;
          break;
        }
        if (!safePart(entry.name) || entry.isSymbolicLink()) continue;
        const next = relative ? relative + '/' + entry.name : entry.name;
        if (next.length > 1500) continue;
        if (entry.isDirectory()) {
          if (skipDirectories.has(entry.name.toLowerCase())) continue;
          found.push({ projectId, path: next, kind: 'folder' });
          if (next.split('/').length < maxDepth) queue.push(next);
          else limited = true;
        } else if (entry.isFile()) {
          found.push({ projectId, path: next, kind: isArtifact(next) ? 'artifact' : 'file' });
        }
      }
      if (await realDirectory(directory)) output.push(...found);
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(error.code)) throw error;
      limited = true;
    }
  }
  return { entries: output, limited: limited || queue.length > 0 };
}

function registerCommandLocations(register, store, { isArtifact, readArtifacts, reveal }) {
  register('listCommandLocations', async () => {
    const projects = store.state.projects.filter(project => !project.conversationScope);
    const selected = projects.slice(0, maxProjects);
    const entries = [];
    let limited = projects.length > maxProjects;
    for (let index = 0; index < selected.length; index += 4) {
      const batch = await Promise.all(selected.slice(index, index + 4).map(async project => {
        const trust = await store.requireProjectTrust(project.id).catch(() => null);
        if (!trust) {
          const result = await readArtifacts(project).catch(() => ({ artifacts: [], truncated: true }));
          return {
            entries: result.artifacts.map(({ path }) => ({ projectId: project.id, path, kind: 'artifact' })),
            limited: result.truncated,
          };
        }
        const result = await indexProject(trust.path, project.id, isArtifact).catch(() => ({ entries: [], limited: true }));
        const current = await store.requireProjectTrust(project.id).catch(() => null);
        return current?.key === trust.key ? result : null;
      }));
      for (const result of batch) {
        if (result) {
          for (const entry of result.entries) entries.push(entry);
          limited ||= result.limited;
        }
      }
    }
    return { entries, limited };
  });
  register('revealCommandLocation', async (projectId, relative) => {
    if (typeof relative !== 'string' || !relative || relative.length > 1500 ||
      path.isAbsolute(relative) || !relative.split('/').every(safePart))
      throw new Error('프로젝트 안의 파일이나 폴더를 다시 선택해 주세요.');
    const project = await store.requireProjectTrust(projectId);
    const target = path.join(project.path, relative);
    const stat = await fs.lstat(target);
    if (!(stat.isFile() || stat.isDirectory()) || stat.isSymbolicLink() || !samePath(await fs.realpath(target), target) ||
      (await store.requireProjectTrust(projectId)).key !== project.key)
      throw new Error('파일이나 폴더의 위치가 변경됐습니다. 검색을 다시 열어 주세요.');
    await reveal(target);
  });
}

module.exports = { registerCommandLocations };
