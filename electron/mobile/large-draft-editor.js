export const largeDraftThreshold = 256_000;
export const draftWindowSize = 12_000;
const longLineProbe=32_000;
const boundaryLookback=256;

export function shouldWindowDraft(text) {
  if(text.length>largeDraftThreshold)return true;
  if(text.length<=longLineProbe)return false;
  // At most eight blocks; a line longer than a block must cross a boundary.
  let trailing=0;
  for(let start=0;start<text.length;start+=longLineProbe) {
    const block=text.slice(start,start+longLineProbe), first=block.indexOf('\n');
    if(trailing+(first<0?block.length:first)>longLineProbe)return true;
    trailing=first<0?trailing+block.length:block.length-block.lastIndexOf('\n')-1;
  }
  return false;
}

function boundary(text,position) {
  if(position===0||position>=text.length)return Math.min(text.length,position);
  const minimum=Math.max(0,position-boundaryLookback);
  const before=text.slice(minimum,position), newline=before.lastIndexOf('\n');
  if(newline>=0)return minimum+newline+1;
  const nearby=text.slice(minimum,position+boundaryLookback), nominal=position-minimum;
  // Keep a short, complete inline span together when a long line is split.
  for(const match of nearby.matchAll(/(\*\*|__|`|\*)(?=\S)[^\n]*?\S\1/g)){
    if(match.index<nominal && match.index+match[0].length>nominal)return minimum+match.index;
  }
  const wordEnd=Math.max(before.lastIndexOf(' '),before.lastIndexOf('\t'));
  if(wordEnd>=0)return minimum+wordEnd+1;
  const unit=text.charCodeAt(position);
  return unit>=0xdc00 && unit<=0xdfff &&
    text.charCodeAt(position-1)>=0xd800 && text.charCodeAt(position-1)<=0xdbff ?
    position-1:position;
}

export function draftPageAt(text,caret) {
  const page=Math.floor(Math.max(0,caret-1)/draftWindowSize);
  return caret>boundary(text,(page+1)*draftWindowSize)?page+1:page;
}

export function draftWindow(text, page) {
  if (!shouldWindowDraft(text)) return {start:0,end:text.length,page:0,count:1};
  const count = Math.ceil(text.length / draftWindowSize);
  page = Number.isFinite(page) ? Math.min(count - 1, Math.max(0, Math.floor(page))) : 0;
  return {start:boundary(text,page * draftWindowSize),end:boundary(text,(page+1)*draftWindowSize),page,count};
}
