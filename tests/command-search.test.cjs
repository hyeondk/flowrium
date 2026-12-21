const assert = require('node:assert/strict');
const { test } = require('node:test');
const { filterSearchDocuments, highlightSearch, searchCompletions, searchResults, searchTags } = require('../src/command-search.ts');

const documents = [
  { id: 'project', kind: 'project', title: '월간 운영', body: ['정산 일정 확인'], tags: ['업무'] },
  { id: 'conversation', kind: 'conversation', title: '지난 회의', body: ['월간 운영 보고서 준비'], tags: ['#회의록'] },
];

test('제목, 본문, 태그의 검색 범위를 구분하고 제목을 우선합니다', () => {
  assert.deepEqual(searchResults(documents, '월간', 'all').map(result => result.document.id), ['project', 'conversation']);
  assert.deepEqual(searchResults(documents, '월간', 'title').map(result => result.document.id), ['project']);
  assert.deepEqual(searchResults(documents, '월간', 'body').map(result => result.document.id), ['conversation']);
  assert.deepEqual(searchResults(documents, '회의', 'tag').map(result => result.match), ['#회의록']);
  assert.equal(searchResults(filterSearchDocuments(documents, 'screen'), '월간', 'all').length, 0);
});

test('한 글자도 현재 검색 범위에서 찾고 후보를 표시합니다', () => {
  assert(searchCompletions(documents, '월', 'all', false).includes('월간 운영'));
  assert.deepEqual(searchResults(documents, '월', 'all').map(result => result.document.id), ['project', 'conversation']);
  assert(searchCompletions(documents, '월간', 'title', false).includes('월간 운영'));
  assert.deepEqual(searchCompletions(documents, '회으록', 'tag', true), ['#회의록']);
  assert.deepEqual(searchCompletions(documents, '무관한문장', 'tag', true), []);
});

test('유사 결과를 직접 반환하고 정확 일치가 앞서며 경로는 별도 범위를 사용합니다', () => {
  const files = [
    { id: 'exact', kind: 'artifact', title: '회게검토.xlsx', path: '/업무/산출물/회게검토.xlsx', relativePath: '산출물/회게검토.xlsx', tags: [], body: [] },
    { id: 'fuzzy', kind: 'file', title: '회계검토.js', path: '/업무/대시보드/회계검토.js', relativePath: '대시보드/회계검토.js', tags: [], body: [] },
  ];
  const returns = searchResults(files, '회게검토', 'all');
  assert.deepEqual(returns.map(result => [result.document.id, !!result.fuzzy]), [['exact', false], ['fuzzy', true]]);
  assert.equal(searchResults(files, '대시보드', 'title').length, 0);
  assert.equal(searchResults(files, '업무', 'all').length, 0);
  assert.equal(searchResults(files, '업무', 'path').length, 2);
  assert.equal(searchResults(files, '업무\\대시보드', 'all')[0].document.id, 'fuzzy');
  assert.equal(searchResults(files, '업무\\대시보드', 'path')[0].document.id, 'fuzzy');
  assert.equal(searchResults(files, '대시보도', 'path')[0].fuzzy, true);
  assert.equal(searchResults(files, '외부저장소', 'path').length, 0);
});

test('태그와 Markdown 제목을 구분하며 특수문자와 분해된 한글을 안전하게 강조합니다', () => {
  assert.deepEqual(searchTags('# 문서 제목\n#회의록 #정산_기록'), ['#회의록', '#정산_기록']);
  assert.deepEqual(highlightSearch('K+ 확인 / ' + '월간'.normalize('NFD'), '월간'), [
    { text: 'K+ 확인 / ', match: false }, { text: '월간', match: true },
  ]);
  assert.deepEqual(highlightSearch('앞 [문서]+ 뒤', '[문서]+').filter(part => part.match), [
    { text: '[문서]+', match: true },
  ]);
});
