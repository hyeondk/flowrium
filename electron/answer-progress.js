const normalDuration = {brief: 4_000, reply: 18_000, task: 85_000};
const normalLength = {brief: 60, reply: 460, task: 1_300};
const bounds = {brief: [1_500, 9_000], reply: [6_000, 40_000], task: [25_000, 240_000]};
const maxCompletionSample = 2 * 60 * 60_000;
const briefRequest = /^(?:(?:다시\s*)?(?:채팅|응답|메시지|연결)\s*(?:테스트|시험|확인)|안녕(?:하세요)?|반가워(?:요)?|고마워(?:요)?|감사합니다|수고했어(?:요)?|응|알겠어|좋아)[\s.!?~]*$/iu;
const hasAction = /구현|배포|실행해|수정해|조사해|비교해|검증해|찾아\s*(?:보고|줘)|설치해|리팩터|업데이트|\b(?:implement|deploy|execute|refactor|investigate|migrate)\b/iu;

function requestSize(message) {
  const request = message.text.trim();
  if (message.sourceOnly || message.attachments?.length || request.length > 450 || hasAction.test(request)) return 'task';
  if (request.length <= 32 && briefRequest.test(request)) return 'brief';
  return 'reply';
}

export function estimateAnswer(messages, requestId) {
  let index = messages.length - 1;
  while (index >= 0) {
    const message = messages[index];
    if (message.role === 'user' && (!requestId || message.id === requestId)) break;
    index--;
  }
  const size = index >= 0 ? requestSize(messages[index]) : 'reply';
  const provider = messages[index]?.provider || 'codex';
  const samples = [];
  const lengths = [];
  let answer;
  let inspected = 0;
  for (let i = index - 1; i >= 0 && inspected < 48 && samples.length < 6; i--) {
    const message = messages[i];
    if (message.role === 'assistant') {answer ||= message;continue;}
    if (message.role !== 'user') continue;
    inspected++;
    if (answer && (!message.turnId || message.turnId === answer.turnId) &&
        (message.provider || 'codex') === provider && requestSize(message) === size) {
      const duration = Date.parse(message.workCompletedAt || '') - Date.parse(message.workStartedAt || '');
      if (duration >= 500) {
        samples.push(Math.min(duration, maxCompletionSample));
        lengths.push(answer.text.length);
      }
    }
    answer = undefined;
  }
  const median = (values) => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
  const empirical = median(samples) ?? normalDuration[size];
  const [min,max] = bounds[size];
  const answerLength = Math.min(4_000, Math.max(30, median(lengths) ?? normalLength[size]));
  const completionRange = {
    lower: Math.max(1_000, (samples[Math.floor(samples.length / 4)] ?? empirical) * .65),
    upper: (samples[Math.floor(samples.length * .75)] ?? empirical) * 1.6,
  };
  return {duration: Math.min(max, Math.max(min, empirical)), answerLength, size, completionRange};
}

export function observeAnswerWork(steps) {
  let completed = 0;
  let latest = 0;
  for (const step of steps) {
    if (step.state !== 'running') completed++;
    latest = Math.max(latest, Date.parse(step.completedAt || step.createdAt) || 0);
  }
  return {total:steps.length,completed,latest};
}

export function expectedAnswerPercent(estimate, elapsed, {total,completed,latest}, streamed, now) {
  const settle = (age, duration) => 1 - Math.exp(-Math.max(0,age)/duration);
  let percent;
  if (streamed!==undefined) {
    percent = 88 + 7.9 * settle(streamed,estimate.answerLength * .45) + 4.09 * settle(elapsed,estimate.duration * .17);
  } else if (total) {
    const work = 29 * settle(completed,5) + 13 * completed/(total+2);
    const expected = Math.max(estimate.duration, 12_000 + total * 3_000);
    const sinceWork = Math.min(elapsed, latest ? Math.max(0, now-latest) : elapsed);
    // Time advances slowly while one tool is pending. Closing real steps moves the estimate independently.
    percent = 12 + work + 32 * settle(elapsed,expected) + 8 * settle(sinceWork,6_000);
    percent = Math.min(86,percent);
  } else {
    percent = 83 * settle(elapsed, estimate.duration * .6);
  }
  return Math.min(99.9, Math.floor(percent*10)/10);
}

export function estimateRemainingAnswer(estimate, elapsed, work, writing) {
  if (writing) {
    const {elapsed:writingElapsed, characters} = writing;
    const speed = writingElapsed >= 1_200 && characters >= 20
      ? Math.min(.24, Math.max(.008, characters / writingElapsed))
      : .055;
    const remaining = Math.max(25, estimate.answerLength * .08, estimate.answerLength - characters);
    const typical = remaining / speed;
    const lower = Math.max(1_000, typical * .55);
    // Keep a range while waiting for the next fragment or the final completion event.
    const slowStart = Math.min(20_000, Math.max(0, writingElapsed - estimate.answerLength / .055) * .18);
    return {lower, upper:Math.max(lower + 1_000, typical * 1.65 + slowStart)};
  }
  const beforeWriting = estimate.completionRange;
  const toolTime = work.total ? 12_000 + work.total * 3_000 : 0;
  const lowerEnd = Math.max(beforeWriting.lower, toolTime * .65);
  const upperEnd = Math.max(beforeWriting.upper, toolTime * 1.6);
  const overdue = Math.max(0, elapsed - lowerEnd);
  const pending = work.total > work.completed;
  const extension = Math.min(pending ? 120_000 : 60_000, (pending ? 3_000 : 1_500) + overdue * (pending ? .2 : .1));
  const lower = Math.max(1_000, lowerEnd - elapsed, pending ? extension * .4 : 0);
  return {lower, upper:Math.max(lower + 1_000, upperEnd - elapsed, extension)};
}

function durationLabel(seconds) {
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.floor(seconds / 60), remaining = seconds % 60;
  return `${minutes}분${remaining ? ` ${remaining}초` : ''}`;
}

export function answerEstimateLabel(range) {
  const lower = Math.max(1, Math.floor(range.lower / 1_000));
  const upper = Math.max(lower + 1, Math.ceil(range.upper / 1_000));
  return `예상 답변 시간: 약 ${durationLabel(lower)} ~ ${durationLabel(upper)}`;
}
