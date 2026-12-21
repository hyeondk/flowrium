const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerCommandLocations } = require('../electron/command-locations.cjs');

test('연결해 신뢰한 폴더의 파일명만 보여주고 프로젝트 밖 링크나 내부 저장소는 제외합니다', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-file-search-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'project'), external = path.join(directory, 'external');
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, 'external.txt'), '');
  for (const child of ['documents', '.flowrium', 'node_modules']) await fs.mkdir(path.join(root, child), { recursive: true });
  await fs.writeFile(path.join(root, 'public.txt'), '');
  await fs.writeFile(path.join(root, '.flowrium', 'private.txt'), '');
  await fs.writeFile(path.join(root, 'node_modules', 'module.js'), '');
  await fs.writeFile(path.join(root, 'documents', 'report.md'), '');
  await fs.symlink(external, path.join(root, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  const store = {
    state: { projects: [{ id: 'trusted', path: root }, { id: 'untrusted', path: root }] },
    async requireProjectTrust(id) {
      if (id !== 'trusted') throw new Error('신뢰가 필요합니다.');
      return { path: await fs.realpath(root), key: 'current' };
    },
  };
  const api = {}, revealed = [];
  registerCommandLocations((name, fn) => { api[name] = fn; }, store, {
    isArtifact: candidate => candidate.endsWith('.md'),
    readArtifacts: async () => ({ artifacts: [{ path: 'documents/report.md' }], truncated: false }),
    reveal: target => { revealed.push(target); },
  });
  const { entries, limited } = await api.listCommandLocations();
  assert.equal(limited, false);
  assert.deepEqual(entries.map(row => [row.projectId, row.path, row.kind]).sort(), [
    ['trusted', 'documents', 'folder'],
    ['trusted', 'documents/report.md', 'artifact'],
    ['trusted', 'public.txt', 'file'],
    ['untrusted', 'documents/report.md', 'artifact'],
  ]);
  for (const candidate of ['../external/external.txt', '.flowrium/private.txt', 'external/external.txt']) {
    await assert.rejects(api.revealCommandLocation('trusted', candidate));
  }
  await assert.rejects(api.revealCommandLocation('untrusted', 'public.txt'));
  await api.revealCommandLocation('trusted', 'public.txt');
  assert.equal(revealed.length, 1);
  assert.equal(path.basename(revealed[0]), 'public.txt');
});
