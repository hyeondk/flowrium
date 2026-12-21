import type { Message, WorkStep } from '../shared/types';

type AnswerEstimate = { duration: number; size: 'brief' | 'reply' | 'task'; answerLength: number };
export type ObservedAnswerWork = { total: number; completed: number; latest: number };
export function estimateAnswer(messages: readonly Message[], requestId?: string): AnswerEstimate;
export function observeAnswerWork(steps: readonly WorkStep[]): ObservedAnswerWork;
export function expectedAnswerPercent(estimate: AnswerEstimate, elapsed: number, work: ObservedAnswerWork, streamed: number | undefined, now: number): number;
export function answerEstimateLabel(duration: number): string;
