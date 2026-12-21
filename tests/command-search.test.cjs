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

test('두 글자부터 현재 범위에서 자동완성하고 오타를 교정할 후보만 표시합니다', () => {
  assert.deepEqual(searchCompletions(documents, '월', 'all', false), []);
  assert(searchCompletions(documents, '월간', 'title', false).includes('월간 운영'));
  assert.deepEqual(searchCompletions(documents, '회으록', 'tag', true), ['#회의록']);
  assert.deepEqual(searchCompletions(documents, '무관한문장', 'tag', true), []);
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
