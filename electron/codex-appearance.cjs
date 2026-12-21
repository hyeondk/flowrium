const {codexCharacters} = require('./mobile/codex-appearance.js');
const fs = require('node:fs/promises');
const path = require('node:path');
const {atomic} = require('./portfolio-operations.cjs');

const avatars=new Set([...codexCharacters.map(([key])=>key),'image']);
const prefix='data:image/png;base64,';
const pngHeader=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');

function validatedCodexAppearance(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.name!=='string'||
    value.name.length>32||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value.name)||!avatars.has(value.avatar))
    throw Error('채팅 에이전트 이름과 아이콘을 확인해 주세요.');
  const {avatar,image}=value;
  if(image!==undefined) {
    if(typeof image!=='string'||image.length>50_000||!image.startsWith(prefix))throw Error('채팅 아이콘 이미지 형식을 확인해 주세요.');
    const encoded=image.slice(prefix.length),bytes=Buffer.from(encoded,'base64');
    if(bytes.length<33||bytes.toString('base64')!==encoded||!bytes.subarray(0,16).equals(pngHeader)||
      bytes.readUInt32BE(16)!==80||bytes.readUInt32BE(20)!==80)throw Error('채팅 아이콘 이미지 크기를 확인해 주세요.');
  } else if(avatar==='image') throw Error('채팅 아이콘에 사용할 이미지를 선택해 주세요.');
  return {name:value.name.trim().normalize('NFC'),avatar,...(image&&{image})};
}

class CodexAppearanceStore {
  constructor(directory) {
    this.file=path.join(directory,'codex-appearance-v1.json');
    this.queue=Promise.resolve();
  }
  async load() {
    this.current=undefined;
    try {
      const info=await fs.lstat(this.file);
      if(!info.isFile()||info.size>52_000)return;
      const record=JSON.parse(await fs.readFile(this.file,'utf8'));
      if(record.version===1)this.current=validatedCodexAppearance(record.appearance);
    } catch {
      // Older installations and invalid appearance files keep the stock avatar.
    }
  }
  save(input) {
    const appearance=validatedCodexAppearance(input);
    const writing=this.queue.then(async()=>{
      await atomic(this.file,{version:1,appearance});
      this.current=appearance;
      return appearance;
    });
    this.queue=writing.catch(()=>{});
    return writing;
  }
}

module.exports={CodexAppearanceStore};
