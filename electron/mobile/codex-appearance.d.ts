export type CodexAvatar = 'codex' | 'pebble' | 'orbit' | 'sprout' | 'lantern' | 'wave' | 'image';
export type CodexAppearance = {name:string; avatar:CodexAvatar; image?:string};
export const codexCharacters:readonly (readonly [Exclude<CodexAvatar,'image'>,string])[];
export const defaultCodexAppearance:Readonly<CodexAppearance>;
export function codexDisplayName(appearance?:CodexAppearance):string;
