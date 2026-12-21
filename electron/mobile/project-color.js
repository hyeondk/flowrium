export function categoryKey(name) {
  return typeof name === 'string' ? name.trim().normalize('NFC') : '';
}

export function categoryInk(hex) {
  const channels = hex.slice(1).match(/../g) || [];
  const linear = channels.map(channel => {
    const value = parseInt(channel,16) / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  });
  const luminance = linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
  return luminance > .179 ? '#000000' : '#FFFFFF';
}

export function categoryColor(name, override) {
  if (typeof override === 'string' && /^#[0-9A-F]{6}$/i.test(override)) return override;
  const key = categoryKey(name);
  if (!key || key === '개인' || key === '업무') return '';
  const palette = ['#E5DDF6','#DCEDE4','#DCEAF7','#F2E2D8','#F1DFEA','#E7EDD7'];
  const seed = Array.from(key).reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)) >>> 0, 0);
  return palette[seed % palette.length];
}
