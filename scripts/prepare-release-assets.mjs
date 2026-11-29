import {spawn,execFileSync} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir,copyFile,readFile,writeFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {createGzip} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import versions from '../electron/version.cjs';
import decoder from '../electron/qr-decoder.cjs';
const root=fileURLToPath(new URL('..',import.meta.url)),directory=resolve(process.argv[2]||'release');
const pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const version=versions.releaseVersion(pkg);
const commit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
if(!/^[a-f0-9]{40}$/.test(commit))throw Error('소스 커밋을 확인하지 못했습니다.');
if(execFileSync('git',['status','--porcelain','--untracked-files=normal'],{cwd:root,encoding:'utf8'}).trim())throw Error('커밋한 소스만 릴리스로 묶을 수 있습니다. 변경 파일을 먼저 확인해 주세요.');
await mkdir(directory,{recursive:true});
// Only tracked mobile interface files from the release commit are transferable.
const mobilePaths=execFileSync('git',['ls-tree','-z','--name-only',commit+':electron/mobile'],{cwd:root,encoding:'utf8'})
  .split('\0').filter(name=>/^[a-z0-9][a-z0-9-]*\.(?:js|html|css|webmanifest|svg)$/.test(name)).sort();
const mobileFiles={};
for (const name of mobilePaths) {
  mobileFiles[name]=execFileSync('git',['show',commit+':electron/mobile/'+name],{cwd:root,encoding:'utf8'});
}
if (!mobileFiles['index.html'] || !mobileFiles['app.js']) throw Error('휴대폰 화면의 시작 파일을 찾지 못했습니다.');
mobileFiles['qr-decoder.js']=await decoder.qrDecoderSource();
const images={};
for (const name of ['icon-192.png','icon-512.png']) {
  const image=execFileSync('git',['show',commit+':electron/mobile/'+name],{cwd:root});
  images[name]=image.toString('base64');
}
await writeFile(join(directory,`Flowrium-${version}-mobile-v1.json`),JSON.stringify({format:1,version,files:mobileFiles,images})+'\n','utf8');
for(const [source,name] of [['install.sh','install.sh'],['install.ps1','install.ps1'],['scripts/installer-support.cjs','flowrium-install-support.cjs']])await copyFile(join(root,source),join(directory,name));
const file=join(directory,`Flowrium-${version}-source.tar.gz`),temporary=file+'.tmp';
const child=spawn('git',['archive','--format=tar',`--prefix=Flowrium-${version}/`,commit],{cwd:root,stdio:['ignore','pipe','inherit']});
const completed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('커밋 소스 묶음을 만들지 못했습니다.')))});
try{await Promise.all([pipeline(child.stdout,createGzip({level:9}),createWriteStream(temporary,{flags:'wx'})),completed]);await (await import('node:fs/promises')).rename(temporary,file)}finally{await rm(temporary,{force:true})}
await writeFile(join(directory,'SOURCE-COMMIT.txt'),`Flowrium ${version}\n${commit}\n`);
console.log(`커밋 ${commit.slice(0,12)} / 소스와 터미널 설치 파일 준비 완료`);
