const assert = require('node:assert/strict');
const {test} = require('node:test');
const {answerEstimateLabel,estimateAnswer,estimateRemainingAnswer,expectedAnswerPercent,observeAnswerWork} = require('../shared/answer-progress.ts');

const now = Date.UTC(2026,10,23);
const request = (id,text,times={}) => ({id,role:'user',text,createdAt:new Date(now).toISOString(),...times});
const reply = (id,turnId) => ({id,role:'assistant',text:'완료했습니다.',turnId,createdAt:new Date(now).toISOString()});
const progress = (estimate,elapsed=3_000,steps=[],streamed) => expectedAnswerPercent(estimate,elapsed,observeAnswerWork(steps),streamed,now);

test('단순 확인과 보통 질문, 실제 작업은 같은 시간이 지나도 진행률이 다르다',()=>{
  const brief=estimateAnswer([request('brief','다시 채팅 테스트')]);
  const reply=estimateAnswer([request('reply','설치 완료 시기는 언제쯤인가요?')]);
  const task=estimateAnswer([request('task','프로젝트의 읽기와 쓰기를 검증해 주세요.')]);
  assert(progress(brief)>progress(reply));
  assert(progress(reply)>progress(task));
  assert.equal(progress(task,0),0);
});

test('같은 종류의 이전 완료 시간을 반영하며 다른 종류와 실패한 요청은 건너뛴다',()=>{
  const started=new Date(now-90_000).toISOString();
  const completed=new Date(now).toISOString();
  const rows=[
    request('small','채팅 확인',{turnId:'a',workStartedAt:started,workCompletedAt:completed}),reply('a','a'),
    request('recorded','검증해 주세요.',{turnId:'b',workStartedAt:started,workCompletedAt:completed}),reply('b','b'),
    request('missing-answer','검증해 주세요.',{turnId:'c',workStartedAt:started,workCompletedAt:new Date(now-26_000).toISOString()}),
    request('current','프로젝트를 검증해 주세요.'),
    request('queued','안녕하세요.'),
  ];
  assert.equal(estimateAnswer(rows,'current').duration,90_000);
  assert.equal(estimateAnswer(rows).size,'brief');
});

test('완료된 도구와 스트리밍을 구분하며 최종 이벤트 전에는 100%에 도달하지 않는다',()=>{
  const task=estimateAnswer([request('task','공식 문서를 비교해 주세요.')]);
  const started={id:'step',state:'running',createdAt:new Date(now-2_000).toISOString()};
  const completed={...started,state:'completed',completedAt:new Date(now-10).toISOString()};
  assert(progress(task,3_000,[completed])>progress(task,3_000,[started]));
  assert(progress(task,1_000,[],1)>progress(task,3_000,[completed]));
  assert(progress(task,1_000,[],325)>progress(task,1_000,[],20));
  assert.equal(progress(task,1_000_000,[],10_000),99.9);
});

test('최종 답변까지 남은 시간을 두 단위의 범위로 표시하고 시간이 지나면 줄인다',()=>{
  const task=estimateAnswer([request('task','공식 문서를 비교해 주세요.')]);
  const noWork=observeAnswerWork([]);
  const initial=estimateRemainingAnswer(task,0,noWork);
  assert.equal(answerEstimateLabel(initial),'예상 답변 시간: 약 55초 ~ 2분 16초');
  assert.equal(answerEstimateLabel(estimateRemainingAnswer(task,10_000,noWork)),'예상 답변 시간: 약 45초 ~ 2분 6초');
  assert.equal(answerEstimateLabel({lower:1_500,upper:2_800}),'예상 답변 시간: 약 1초 ~ 3초');
});

test('장시간 작업과 아직 생성 중인 최종 답변에는 시간이 지나도 남은 범위가 표시된다',()=>{
  const started=new Date(now-11*60_000).toISOString();
  const completed=new Date(now).toISOString();
  const task=estimateAnswer([
    request('old','프로젝트를 검증해 주세요.',{turnId:'old',workStartedAt:started,workCompletedAt:completed}),
    reply('done','old'),
    request('active','프로젝트를 검증해 주세요.'),
  ]);
  const noWork=observeAnswerWork([]);
  assert(estimateRemainingAnswer(task,0,noWork).lower>6*60_000);
  const doing=observeAnswerWork([{state:'running',createdAt:completed}]);
  const overdue=estimateRemainingAnswer(task,2*60*60_000,doing);
  assert(overdue.lower>=1_000&&overdue.upper>overdue.lower);
  const estimate={...task,answerLength:1_000};
  const writing=estimateRemainingAnswer(estimate,600_000,noWork,{elapsed:3_000,characters:100});
  const last=estimateRemainingAnswer(estimate,600_000,noWork,{elapsed:10_000,characters:950});
  assert(writing.upper<overdue.upper&&last.upper<writing.upper&&last.lower>=1_000);
});
