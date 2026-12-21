export const codexCharacters = [
  ['codex','기본'],['pebble','조약돌'],['orbit','궤도'],['sprout','새싹'],['lantern','등불'],['wave','물결'],
];

export const defaultCodexAppearance = Object.freeze({name:'',avatar:'codex'});

export function codexDisplayName(appearance) {
  return appearance?.name || 'Codex';
}
