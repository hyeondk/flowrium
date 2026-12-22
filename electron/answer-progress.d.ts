import type { Message, WorkStep } from '../shared/types';

type AnswerTimeRange = { lower: number; upper: number };
type AnswerEstimate = { duration: number; size: 'brief' | 'reply' | 'task'; answerLength: number; completionRange: AnswerTimeRange };
export type ObservedAnswerWork = { total: number; completed: number; latest: number };
export function estimateAnswer(messages: readonly Message[], requestId?: string): AnswerEstimate;
export function observeAnswerWork(steps: readonly WorkStep[]): ObservedAnswerWork;
export function expectedAnswerPercent(estimate: AnswerEstimate, elapsed: number, work: ObservedAnswerWork, streamed: number | undefined, now: number): number;
export function estimateRemainingAnswer(estimate: AnswerEstimate, elapsed: number, work: ObservedAnswerWork,
  writing?: { elapsed: number; characters: number }): AnswerTimeRange;
export function answerEstimateLabel(range: AnswerTimeRange): string;
