export const maxChatInput: number;
export function chatInput(value: string, hasAttachments?: boolean): string;
export const clearQueueAction: string;
export const clearQueueQuestion: string;
export const clearQueueExplanation: string;
export function isPendingQueuedInput(item:import('../../shared/types').QueuedMessage): boolean;
export function queuedSendNotice(result:{waitingForWriter?:boolean;nativeDelivery?:string;autoDeliverToCodex?:boolean;nativeQueueAvailable?:boolean}): string;
export function queuedInputView(item:import('../../shared/types').QueuedMessage): {
  status:string; hint:string; canCancel:boolean; canResume:boolean; canClear:boolean;
};
