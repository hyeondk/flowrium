// 공개 앱의 설치 경로와 충돌하지 않도록 정상 교체 검증은 일회용 호스팅 러너에서 실행한다.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { createHash } = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { DesktopUpdater, artifactSuffix } = require('../electron/updater.cjs');
const run = promisify(execFile);
const {releaseVersion,releaseTag,nativeVersion,displayVersion,dateVersion,previousVersion,parseReleaseTag,newer}=require('../electron/version.cjs');
const version = releaseVersion(require('../package.json'));
const previousFixture = dateVersion(version)?previousVersion(version):version === '0.6.0' ? '0.5.0' : version === '0.2.0' ? '0.1.2' : version === '0.3.0' ? '0.2.0' : version === '0.4.0' ? '0.3.0' : '0.4.0';
const fixture = process.argv.includes('--unsigned-fixture');
const unsigned = fixture || process.argv.includes('--expect-unsigned');
const mac = process.platform === 'darwin';
const powershell = (script, env = {}) => run('powershell.exe',
  ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
  { env: { ...process.env, ...env }, timeout: 240000 });

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function macFixture(bundle, fixtureVersion, exitImmediately = false) {
  fixtureVersion=nativeVersion(fixtureVersion);
  const contents = path.join(bundle, 'Contents');
  const bin = path.join(contents, 'MacOS', 'Flowrium');
  await fs.mkdir(path.dirname(bin), { recursive: true });
  const source = path.join(path.dirname(bundle), 'fixture.c');
  // Apple 시스템 실행 파일을 복사해 다시 서명하면 macOS 버전과 CPU 하위 유형에 따라
  // 시작 단계에서 죽을 수 있다. 검증 러너 CPU에서 직접 만든 작은 앱을 사용한다.
  await fs.writeFile(source, `#include <stdio.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  if (${exitImmediately ? 1 : 0}) return 1;
  if (argc == 2 && !strcmp(argv[1], "--hold")) {
    puts("FLOWRIUM_FIXTURE_READY"); fflush(stdout);
    for (;;) pause();
  }
  return 0;
}`);
  try { await run('/usr/bin/cc', [source, '-o', bin]); }
  finally { await fs.rm(source, { force: true }); }
  await fs.writeFile(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>io.github.hyeondk.flowrium</string>
<key>CFBundleShortVersionString</key><string>${fixtureVersion}</string>
<key>CFBundleVersion</key><string>${fixtureVersion}</string>
<key>CFBundleExecutable</key><string>Flowrium</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`);
  await run('/usr/bin/codesign', ['--force', '--sign', '-', bundle]);
  return bin;
}
// 기동 즉시 종료되는 앱으로 교체 후 기존 번들이 복원되는지 실제 LaunchServices로 검증한다.
// 정식 업데이트의 서명/공증 검증은 아래 DesktopUpdater 경로에서 별도로 수행한다.
async function verifyMacRollback(temporary) {
  const root = path.join(temporary, '복원 검증');
  const installed = path.join(root, 'Flowrium.app');
  const stage = path.join(root, 'staging');
  const prepared = path.join(stage, 'new', 'Flowrium.app');
  await fs.mkdir(path.dirname(prepared), { recursive: true });
  const old = await macFixture(installed, '0.1.2');
  const before = await digest(old);
  await macFixture(prepared, version, true);
  const token = require('node:crypto').randomUUID();
  const receipt = path.join(root, 'receipt');
  const result = path.join(root, 'result');
  await fs.writeFile(receipt + '.json', '{}');
  await assert.rejects(run('/bin/sh', [path.join(__dirname, '..', 'electron', 'update-helpers', 'mac.sh'),
    '2147483647', stage, installed, prepared, result, token, receipt], { timeout: 150000 }),
    (err) => err.code === 1);
  assert.equal(await digest(old), before);
  assert.equal((await fs.readFile(result, 'utf8')).trim(), 'failed');
  for (const f of [stage, receipt + '.json']) await assert.rejects(fs.access(f), { code: 'ENOENT' });
  console.log('macOS 실행 요청 직후 종료된 새 앱 감지 / 기존 앱 복원 / 검증 자료 정리 확인');
}
// 확인 신호를 기록하는 최소 네이티브 앱을 통해 같은 교체 도우미의 성공 경로도 검사한다.
async function verifyMacReady(temporary) {
  const root = path.join(temporary, '준비 검증');
  const installed = path.join(root, 'Flowrium.app');
  const stage = path.join(root, 'staging');
  const prepared = path.join(stage, 'new', 'Flowrium.app');
  await fs.mkdir(path.dirname(prepared), { recursive: true });
  await macFixture(installed, previousFixture);
  const executable = await macFixture(prepared, version);
  const receipt = path.join(root, 'receipt');
  const token = require('node:crypto').randomUUID();
  const source = path.join(root, 'ready.c');
  const stamp = path.join(root, 'started-pid');
  const marker = (file) => `f = fopen(${JSON.stringify(file)}, "w"); if (!f) return 3; fprintf(f,"%d",getpid()); fclose(f);`;
  await fs.writeFile(source, `#include <stdio.h>
#include <unistd.h>
#include <string.h>
int main(int argc, char** argv) {
  int valid=0; for(int i=1;i<argc;i++) if(!strcmp(argv[i],"--flowrium-update-token=${token}")) valid=1;
  if(!valid) return 2;
  FILE* f; ${marker(stamp)} ${marker(receipt + '.starting')} ${marker(receipt + '.ready')}
  sleep(8); return 0;
}`);
  await run('/usr/bin/cc', [source, '-o', executable]);
  await run('/usr/bin/codesign', ['--force', '--sign', '-', prepared]);
  const expected = await digest(executable);
  await fs.writeFile(receipt + '.json', '{}');
  try {
    await run('/bin/sh', [path.join(__dirname, '..', 'electron', 'update-helpers', 'mac.sh'),
      '2147483647', stage, installed, prepared, path.join(root, 'result'), token, receipt], { timeout: 145000 });
    assert.equal(await digest(path.join(installed, 'Contents', 'MacOS', 'Flowrium')), expected);
    for (const f of [stage, receipt + '.json', receipt + '.ready', path.join(root, 'result')])
      await assert.rejects(fs.access(f), { code: 'ENOENT' });
  } finally {
    const pid = Number(await fs.readFile(stamp, 'utf8').catch(() => 0));
    if (pid > 0) {
      const command = await run('/bin/ps', ['-p', String(pid), '-o', 'command=']).catch(() => null);
      if (command?.stdout.includes('--flowrium-update-token=' + token)) process.kill(pid, 'SIGTERM');
    }
  }
  console.log('macOS 교체 도우미 / 실제 네이티브 프로세스의 준비 확인 후 이전 번들 정리 통과');
}
async function previousWindowsRelease() {
  if (!dateVersion(previousFixture) || !process.argv.includes('--prefer-published-previous')) return;
  const response = await fetch('https://api.github.com/repos/hyeondk/flowrium/releases/latest', { signal: AbortSignal.timeout(30000) });
  if (response.status === 404) return;
  assert(response.ok,'직전 공개 릴리스 조회 실패');
  const release = await response.json();
  const published = parseReleaseTag(release.tag_name);
  if (dateVersion(published) && newer(version,published)) return release;
}
async function installPreviousWindows(folder) {
  const publicPrevious = await previousWindowsRelease();
  const previous = parseReleaseTag(publicPrevious?.tag_name) || previousFixture;
  const dated = !!dateVersion(previous);
  const tag = releaseTag(previous);
  if(dated && !publicPrevious){
    const output=path.join(path.dirname(folder),'previous-date-package'),root=path.resolve(__dirname,'..');
    await run(process.execPath,[require.resolve('electron-builder/cli.js'),'--win','--x64','--dir','--publish','never','--config.directories.output='+output,'--config.extraMetadata.version='+nativeVersion(previous),'--config.extraMetadata.flowriumVersion='+previous],{cwd:root,env:process.env,timeout:300000,maxBuffer:16*1024*1024});
    await fs.cp(path.join(output,'win-unpacked'),folder,{recursive:true,errorOnExist:true});
    console.log('동일 소스로 만든 직전 날짜판의 격리 설치',previous);
    return {binary:path.join(folder,'Flowrium.exe'),previous};
  }
  const name = 'Flowrium-'+previous+'-win-x64.exe';
  const base = 'https://github.com/hyeondk/flowrium/releases/download/'+tag+'/';
  const url = base+name;
  let previousHash = 'ff7b59fc1a309a0906b5335cec606bd6ea2450ab9ba54ea641ac16cbbc064ddf';
  if (dated||['0.2.0','0.3.0','0.4.0','0.5.0'].includes(previous)) {
    const release=publicPrevious ?? await fetch('https://api.github.com/repos/hyeondk/flowrium/releases/tags/'+tag).then(response=>{
      assert.ok(response.ok,previous+' 공개 릴리스 사전 설치 정보가 필요합니다.');
      return response.json();
    });
    assert.equal(release.tag_name,tag); assert.equal(release.draft,false); assert.equal(release.prerelease,false);
    const binary=release.assets.find(a=>a.name===name),sums=release.assets.find(a=>a.name==='SHA256SUMS.txt');
    assert.equal(binary?.browser_download_url,url);assert.equal(sums?.browser_download_url,base+'SHA256SUMS.txt');
    assert.match(binary.digest,/^sha256:[0-9a-f]{64}$/);
    const fetched=await fetch(sums.browser_download_url,{signal:AbortSignal.timeout(30000)});assert.ok(fetched.ok);
    const list=Buffer.from(await fetched.arrayBuffer());
    assert.equal('sha256:'+createHash('sha256').update(list).digest('hex'),sums.digest);
    previousHash=dated ? binary.digest.slice(7) : previous==='0.5.0'?'79ee3076d5447fa5501b8b729b44b5a5be662f63ac7b8ed97dc6d0e5f00d36d6':previous==='0.4.0'?'2edeef466884e7b2482862befad5fc1e63cc6cad4879421193567f164b81a803':previous==='0.3.0'?'43ed7740b9fb2c45ee5050a37e92f967000230bb2996bacf9969b386b420cec1':'12fa38f5666a2a55d4f34683b7ac2264eebbb9163ace166ca57f5e3043baca09';
    assert.equal(binary.digest,'sha256:'+previousHash,previous+' 실설치 검증을 통과한 공개 파일과 달라졌습니다.');
    assert.ok(list.toString().split(/\r?\n/).some(row=>row.trim().split(/\s+/)[0]===previousHash && row.trim().split(/\s+/)[1]===name));
  }
  const file = path.join(path.dirname(folder), 'previous-installer.exe');
  const response = await fetch(url, { signal: AbortSignal.timeout(240000) });
  assert.ok(response.ok, '이전 공개 설치 파일 다운로드 실패');
  await pipeline(response.body, createWriteStream(file, { flags: 'wx' }));
  assert.equal(await digest(file), previousHash);
  await powershell(`$ErrorActionPreference = 'Stop'
    $installer = Start-Process -FilePath $env:INSTALLER -ArgumentList ('/S /currentuser /D=' + $env:FOLDER) -PassThru -Wait
    if ($installer.ExitCode -ne 0) { exit $installer.ExitCode }`, { INSTALLER: file, FOLDER: folder });
  const binary = path.join(folder, 'Flowrium.exe');
  assert.equal((await powershell('[Diagnostics.FileVersionInfo]::GetVersionInfo($env:BINARY).ProductVersion',
    { BINARY: binary })).stdout.trim().split(/[+ ]/)[0].split('.').slice(0, 3).join('.'), nativeVersion(previous));
  console.log('직전 공개 설치 파일의 체크섬 확인 및 설치', previous);
  return {binary,previous};
}
async function processIds(executable) {
  if (mac) {
    const output = (await run('/bin/ps', ['-axo', 'pid=,comm='])).stdout;
    return output.split('\n').flatMap((line) => {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line);
      return match && match[2] === executable ? [Number(match[1])] : [];
    });
  }
  const snapshot = await windowsSnapshot(executable);
  return snapshot.processes.filter(p => p.Path && path.relative(executable, p.Path) === '' && p.Window > 0)
    .map(p => Number(p.Id));
}
async function updateTrace(userData) {
  const file = path.join(userData, 'last-update-result.txt.log');
  const content = await fs.readFile(file, 'utf8').catch(e => e.code === 'ENOENT' ? '' : Promise.reject(e));
  return content.trim().split(/\r?\n/).filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; } // 다음 폴링에서 작성이 끝난 줄을 읽는다.
  });
}
async function windowsSnapshot(binary) {
  const code = `$p = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.ProcessName -match '^(Flowrium.*|smartscreen|consent)$' -or $_.MainWindowTitle -match 'Security Warning|Windows protected|Open File'
  } | Select-Object Id,ProcessName,Path,MainWindowTitle,@{Name='Window';Expression={$_.MainWindowHandle.ToInt64()}})
  $v = if (Test-Path -LiteralPath $env:BINARY) { [Diagnostics.FileVersionInfo]::GetVersionInfo($env:BINARY).ProductVersion }
  [pscustomobject]@{version=$v;target=$env:BINARY;processes=$p} | ConvertTo-Json -Depth 3 -Compress`;
  return JSON.parse((await powershell(code, { BINARY: binary })).stdout.trim());
}
async function waitFor(operation, timeout, message) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await operation();
    if (value) return value;
    await delay(500);
  }
  throw new Error(message);
}
async function waitForUiUpdateExit(application, page, child, release) {
  const {within}=require('./update-installed-ui.cjs');
  const exited=()=>child.exitCode!==null||child.signalCode!==null;
  const retry=page.locator('.update-banner').filter({hasText:'Flowrium '+release+' 업데이트'})
    .getByRole('button',{name:'업데이트 후 재시작',exact:true});
  let state, readError, lastStage, retried=false;
  try {
    await waitFor(async()=>{
      if(exited())return true;
      let current;
      try {
        current=await within(page.evaluate(()=>window.flowrium.updateState()),5000,'이전 앱의 업데이트 상태 조회');
        readError=undefined;
      } catch(error) {
        readError=error.message;
        return exited();
      }
      state=current;
      const step=JSON.stringify([state.status,state.message,Math.floor((state.progress??0)/10)]);
      if(step!==lastStage){console.log('이전 앱 업데이트 상태',JSON.stringify(state));lastStage=step;}
      if(state.status==='error'||state.status==='unsupported')throw Error('이전 앱 업데이트 실패 / '+JSON.stringify(state));
      if(!retried && state.status==='available' && /(?:마친|닫은) 뒤/.test(state.message??'')){
        const idle=await within(application.evaluate(()=>globalThis.flowriumUpdateFixtureIdle?.()),5000,'이전 앱의 작업 완료 확인');
        if(idle && await retry.isVisible() && await retry.isEnabled()){
          retried=true;
          console.log('대기 작업이 끝나 실제 업데이트 버튼을 한 번 다시 누릅니다.');
          await retry.click({timeout:5000});
        }
      }
      return exited();
    },150000,'이전 앱이 업데이트 다운로드 또는 설치 준비 후 종료되지 않았습니다.');
  } catch(error) {
    console.error('이전 앱 마지막 업데이트 상태',JSON.stringify({state,readError,retried}));
    throw error;
  }
}
async function main() {
  const suffix = artifactSuffix(process.platform, process.arch);
  assert.ok(suffix, '지원되는 운영체제와 아키텍처에서 실행해 주세요.');
  if (unsigned) assert.ok(mac, '임시 서명 거절 검증은 macOS 전용입니다.');
  else assert.ok(process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted',
    '실제 설치 및 재실행은 격리된 GitHub 호스팅 러너에서 실행합니다.');
  const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-native-update-')));
  const installed = path.join(temporary, 'installed apps', mac ? 'Flowrium.app' : 'Flowrium');
  // Windows는 기존 앱과 새 앱의 동일한 임시 프로필 사용을 확인한다.
  // Mac 정식 번들의 기본 프로필 검증은 비어 있는 일회용 호스팅 러너에서만 실행한다.
  const userData = mac && !unsigned
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Flowrium') : path.join(temporary, 'profile');
  const assetName = 'Flowrium-' + version + '-' + suffix;
  let previous = previousFixture;
  let binary, oldProcess, oldPid, oldApp, updatePage, quitRequest, restartedPid, projectFixture;
  try {
    if (mac) { await verifyMacRollback(temporary); await verifyMacReady(temporary); }
    await fs.mkdir(path.dirname(installed), { recursive: true });
    const file = fixture ? path.join(temporary, assetName) : path.resolve('release', assetName);
    if (fixture) {
      const source = path.join(temporary, 'new', 'Flowrium.app');
      await macFixture(source, version);
      await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', source, file]);
    }
    const sha = await digest(file);
    const size = (await fs.stat(file)).size;
    const url = 'https://github.com/hyeondk/flowrium/releases/download/' + releaseTag(version) + '/';
    const sums = Buffer.from(sha + '  ' + assetName + '\n');
    const manifest = { tag_name: releaseTag(version), draft: false, prerelease: false,
      assets: [[assetName, size, sha], ['SHA256SUMS.txt', sums.length, createHash('sha256').update(sums).digest('hex')]]
        .map(([name, size, hash]) => ({ name, size, digest: 'sha256:' + hash, browser_download_url: url + name })) };
    if (mac) binary = await macFixture(installed, previous);
    else ({binary,previous} = await installPreviousWindows(installed));
    const before = await digest(binary);
    if (mac) {
      oldProcess = spawn(binary, ['--hold'], { stdio: ['ignore','pipe','ignore'] });
      oldPid = oldProcess.pid;
      let ready = '';
      oldProcess.stdout.on('data', chunk => { ready += chunk.toString(); });
      let startError;
      oldProcess.once('error', error => { startError = error; });
      await waitFor(() => {
        if (startError) throw startError;
        assert.equal(oldProcess.exitCode, null); assert.equal(oldProcess.signalCode, null);
        return ready.includes('FLOWRIUM_FIXTURE_READY');
      }, 10000, '기존 검증 앱에서 기동 신호가 오지 않았습니다.');
    } else {
      const { _electron } = require('playwright');
      const env = { ...process.env, CODEX_HOME: path.join(temporary, 'codex') };
      delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_RENDERER_URL;
      if((dateVersion(previous)||['0.2.0','0.3.0','0.4.0','0.5.0'].includes(previous))) projectFixture=await require('./update-installed-ui.cjs').seedOldProject(userData,temporary);
      oldApp = await _electron.launch({ executablePath: binary, args: ['--user-data-dir=' + userData], env, timeout: 60000 });
      oldProcess = oldApp.process();
      const oldWindow = await oldApp.firstWindow();await oldWindow.setViewportSize({width:1440,height:1000});
      await oldWindow.waitForLoadState('domcontentloaded');
      if(projectFixture) await require('./update-installed-ui.cjs').writeOldDraft(oldWindow,projectFixture);
      const old = await oldApp.evaluate(({ app, BrowserWindow }) => ({
        pid: process.pid, version: app.getVersion(), profile: app.getPath('userData'), exe: app.getPath('exe'),
        nativeWindow: BrowserWindow.getAllWindows().some(w => !w.isDestroyed() && w.getNativeWindowHandle().some(Boolean)),
      }));
      assert.equal(old.version,nativeVersion(previous));
      assert.equal(path.relative(userData, old.profile), '');
      assert.equal(path.relative(binary, old.exe), '');
      assert.equal(old.nativeWindow, true);
      oldPid = old.pid;
      console.log('이전 설치 및 실제 창 확인', previous, oldPid, binary, '/ 실행기', oldProcess.pid);
    }
    if (!mac && (dateVersion(previous)||['0.2.0','0.3.0','0.4.0','0.5.0'].includes(previous))) {
      const click=require('./update-installed-ui.cjs');
      await click.bindUpdateTransport(oldApp,{manifest,sums:sums.toString('utf8'),file,
        assetURL:url+assetName,sumsURL:url+'SHA256SUMS.txt'});
      updatePage=await click.clickAvailable(oldApp,version);
      console.log('이전 공개 설치본의 실제 업데이트 배너에서 설치 버튼을 눌렀습니다.');
    } else {
      const updater = new DesktopUpdater({
        app: { isPackaged: true, getPath: () => userData, getVersion: () => previous,
          quit: () => {
            if (mac) oldProcess.kill();
            else quitRequest = oldApp.evaluate(({ app }) => {
              // 버튼으로 업데이트하는 현재 버전과 동일하게 Electron의 정상 종료를 요청한다.
              setTimeout(() => app.quit(), 50);
            });
          } },
        parentPid: oldPid, execPath: binary,
        fetchImpl: async (target) => {
          if (target === url + 'SHA256SUMS.txt') return new Response(sums);
          if (target === url + assetName) return new Response(createReadStream(file));
          assert.equal(target, 'https://api.github.com/repos/hyeondk/flowrium/releases/latest');
          return Response.json(manifest);
        },
      });
      assert.equal((await updater.check()).status, 'available');
      const result = await updater.install();
      if (unsigned) {
        assert.equal(result.status, 'error');
        assert.match(result.message, /Developer ID/);
        assert.equal(await digest(binary), before);
        assert.equal(oldProcess.exitCode, null);
        assert.equal(oldProcess.signalCode, null);
        assert.equal((await fs.readdir(path.dirname(installed))).some((s) => s.startsWith('.flowrium-update-')), false);
        console.log('임시 서명 ZIP 차단 / 기존 설치 및 실행 프로세스 보존 확인');
        return;
      }
      assert.equal(result.status, 'installing', result.message);
    }
    if (!mac) {
      await quitRequest;
      if(updatePage)await waitForUiUpdateExit(oldApp,updatePage,oldProcess,version);
      else await waitFor(() => oldProcess.exitCode !== null || oldProcess.signalCode !== null, 35000, '이전 Electron 프로세스가 정상 종료되지 않았습니다.');
      console.log('이전 프로세스 종료 확인', oldProcess.pid, oldProcess.exitCode);
      let printed = 0;
      const ready = await waitFor(async () => {
        const records = await updateTrace(userData);
        for (const record of records.slice(printed)) console.log('업데이트 도우미 /', record.step, JSON.stringify(record.detail));
        printed = records.length;
        const failure = records.find(r => r.step === 'failed');
        if (failure) throw new Error('업데이트 도우미 실패 / ' + JSON.stringify(failure.detail));
        return records.find(r => r.step === 'app-ready');
      }, 420000, '설치 또는 새 앱 준비 신호가 제한 시간 안에 도착하지 않았습니다.');
      restartedPid = ready.detail.appPid;
      assert.notEqual(restartedPid, oldPid);
      await waitFor(async () => (await processIds(binary)).includes(restartedPid), 30000, '준비 신호를 보낸 새 앱의 실제 창 확인 실패');
    } else {
      restartedPid = await waitFor(async () => (await processIds(binary)).find(pid => pid !== oldProcess.pid),
        180000, '업데이트 이후 새 앱 프로세스가 실행되지 않았습니다.');
    }
    const actual = mac ? (await run('/usr/libexec/PlistBuddy',
      ['-c', 'Print :CFBundleShortVersionString', path.join(installed, 'Contents', 'Info.plist')])).stdout.trim() :
      (await powershell('[Diagnostics.FileVersionInfo]::GetVersionInfo($env:BINARY).ProductVersion',
        { BINARY: binary })).stdout.trim().split(/[+ ]/)[0].split('.').slice(0, 3).join('.');
    assert.equal(actual,nativeVersion(version));
    await waitFor(async () => !(await fs.readdir(mac ? path.dirname(installed) : path.join(userData, 'updates')))
      .some((entry) => entry.startsWith('.flowrium-update-')), 15000, '설치 임시 파일 정리가 완료되지 않았습니다.');
    assert.equal(await fs.readFile(path.join(userData,'last-update-result.txt'), 'utf8').catch(e => e.code === 'ENOENT' ? '' : Promise.reject(e)), '',
      '업데이트 도우미가 새 앱 준비 실패를 기록했습니다.');
    await waitFor(async () => !(await fs.readdir(userData)).some(entry => entry.startsWith('.flowrium-launch-')),
      5000, '새 프로세스가 확인한 기동 티켓이 정리되지 않았습니다.');
    if (projectFixture) {
      await powershell(`$p = Get-Process -Id ([int]$env:ID) -ErrorAction Stop
        if ($p.Path -ne $env:BINARY) { throw 'Unexpected executable' }
        if (!$p.CloseMainWindow() -or !$p.WaitForExit(20000)) { throw 'Updated app did not close normally' }`,
        {ID:String(restartedPid),BINARY:binary});
      restartedPid=undefined;
      await require('./update-installed-ui.cjs').checkNewProfile(binary,temporary,userData,projectFixture,nativeVersion(version));
    }
    console.log('실제 설치 파일 교체 / 새 버전 재실행 확인', previous, '→', actual);
  } catch (error) {
    if (!mac && binary) {
      console.error('Windows 검증 실패 시점', JSON.stringify(await windowsSnapshot(binary).catch(e => ({ error: e.message }))));
      const records = await updateTrace(userData).catch(() => []);
      console.error('업데이트 전체 기록', JSON.stringify(records));
      console.error('도우미 시작 기록', (await fs.readFile(path.join(userData,'last-update-result.txt.startup.txt'),'utf8').catch(()=> '')).slice(-3000));
      console.error('남은 기동 티켓', (await fs.readdir(userData).catch(()=>[])).filter(name=>name.startsWith('.flowrium-launch-')));
      // 실패한 일회용 러너에서 시험 도우미/복구 창이 정리 작업을 가로막지 않게 한다.
      const helper = records.find(r => r.step === 'helper-start')?.helperPid;
      if (helper) await run('taskkill.exe', ['/PID', String(helper), '/T', '/F']).catch(() => {});
    }
    throw error;
  } finally {
    if (restartedPid) {
      if (mac) process.kill(restartedPid, 'SIGTERM');
      else await run('taskkill.exe', ['/PID', String(restartedPid), '/T', '/F']).catch(() => {});
    }
    if (oldApp && oldProcess.exitCode === null && oldProcess.signalCode === null) await oldApp.close().catch(() => {});
    if (oldProcess && oldProcess.exitCode === null && oldProcess.signalCode === null) oldProcess.kill();
    if (!mac && binary) {
      const uninstaller = path.join(installed, 'Uninstall Flowrium.exe');
      await powershell(`if (Test-Path -LiteralPath $env:UNINSTALLER) {
        Start-Process -FilePath $env:UNINSTALLER -ArgumentList '/S /currentuser' -Wait
      }`, { UNINSTALLER: uninstaller }).catch(() => {});
    }
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 12, retryDelay: 500 });
  }
}
async function windowsHelperSmoke() {
  assert.equal(process.platform,'win32');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'flowrium-helper-'));
  try {
    const file=path.join(temp,'unused.exe'), result=path.join(temp,'result');
    await fs.writeFile(file,'');
    try {
      await require('../electron/updater.cjs').handoff({platform:'win32',file,stage:temp,version,
        target:path.join(temp,'Flowrium.exe'),parentPid:process.pid,resultPath:result,signal:AbortSignal.timeout(30000)});
      const marker=(await fs.readdir(temp)).find(item=>item.endsWith('.helper'));
      const helper=Number(await fs.readFile(path.join(temp,marker),'utf8'));
      assert.ok(helper>0);
      await run('taskkill.exe',['/PID',String(helper),'/T','/F']);
      console.log('Windows 보조 프로세스 정상 기동 및 부모 프로세스 대기 확인');
    } catch(error) {
      console.error('도우미 시작 기록', (await fs.readFile(result+'.startup.txt','utf8').catch(()=> '')).slice(-4000));
      throw error;
    }
  } finally {await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
}
(process.argv.includes('--windows-helper-smoke') ? windowsHelperSmoke() : main()).catch((error) => { console.error(error); process.exitCode = 1; });
