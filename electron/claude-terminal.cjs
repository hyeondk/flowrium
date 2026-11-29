const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { UUID } = require('./project-store.cjs');
const { terminalShell } = require('./terminal.cjs');

const run = promisify(execFile);
const installGuide = 'https://code.claude.com/docs/en/setup';
const missingCli = 'Claude Code 실행 파일을 찾지 못했습니다. 공식 설치 안내에서 설치한 뒤 다시 시도해 주세요. ' + installGuide;
const macLauncher = [
  'on run argv',
  '  set projectDirectory to item 1 of argv',
  '  set launcher to item 2 of argv',
  '  set conversationID to item 3 of argv',
  '  set commandText to "/bin/sh -c " & quoted form of "cd -- \\"$1\\" && exec \\"$2\\" --resume \\"$3\\"" & " flowrium " & quoted form of projectDirectory & " " & quoted form of launcher & " " & quoted form of conversationID',
  '  tell application id "com.apple.Terminal"',
  '    activate',
  '    do script commandText',
  '  end tell',
  'end run',
].join('\n');

function absoluteDirectories(values, paths) {
  return values.filter(value => typeof value === 'string' && paths.isAbsolute(value));
}

async function findClaude(platform, paths, env, home, cwd, fsApi) {
  const windows = platform === 'win32';
  const userBin = paths.isAbsolute(home) ? paths.join(home, '.local', 'bin') : '';
  const localAppData = env.LOCALAPPDATA || env.LocalAppData;
  const officialDirectories = windows
    ? [userBin, paths.isAbsolute(localAppData || '') && paths.join(localAppData, 'Microsoft', 'WinGet', 'Links')]
    : [userBin, '/opt/homebrew/bin', '/usr/local/bin'];
  const pathValue = windows
    ? Object.entries(env).find(([name]) => name.toLowerCase() === 'path')?.[1]
    : env.PATH;
  const environmentDirectories = String(pathValue || '').split(paths.delimiter)
    .map(value => windows ? value.replace(/^"(.*)"$/, '$1') : value);
  const directories = new Set(absoluteDirectories([...officialDirectories, ...environmentDirectories], paths));
  for (const directory of directories) {
    if (paths.relative(cwd, directory) === '') continue;
    const candidate = paths.join(directory, windows ? 'claude.exe' : 'claude');
    try {
      const resolved = await fsApi.realpath(candidate);
      if (paths.relative(cwd, paths.dirname(resolved)) === '') continue;
      if (!(await fsApi.stat(resolved)).isFile()) continue;
      await fsApi.access(resolved, constants.X_OK);
      return candidate;
    } catch { /* The executable may be installed in another supported directory. */ }
  }
  const error = new Error(missingCli);
  error.code = 'CLAUDE_CODE_NOT_INSTALLED';
  throw error;
}

function terminalEnvironment(env) {
  const privateNames = new Set([
    'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_SESSION_ACCESS_TOKEN', 'ELECTRON_RUN_AS_NODE',
  ]);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !privateNames.has(name.toUpperCase())));
}

function windowsArguments(launcher, sessionId) {
  // Paths are read as data. The cwd is inherited from the parent process.
  const pathBytes = Buffer.from(launcher, 'utf8').toString('base64');
  const inner = [
    "$launcher = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + pathBytes + "'))",
    "& $launcher '--resume' '" + sessionId + "'",
  ].join('\n');
  const innerCommand = Buffer.from(inner, 'utf16le').toString('base64');
  const start = [
    "$ErrorActionPreference = 'Stop'",
    "$powershell = Join-Path $PSHOME 'powershell.exe'",
    "Start-Process -FilePath $powershell -WorkingDirectory $PWD.ProviderPath -WindowStyle Normal -ArgumentList @('-NoLogo','-NoProfile','-NoExit','-EncodedCommand','" + innerCommand + "')",
  ].join('\n');
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(start, 'utf16le').toString('base64')];
}

async function openClaudeCodeTerminal({sessionId, cwd} = {}, {
  platform = process.platform, env = process.env, home = os.homedir(), fsApi = fs, execute = run, guard = () => {},
} = {}) {
  if (typeof sessionId !== 'string' || sessionId.length !== 36 || !UUID.test(sessionId))
    throw new Error('올바른 Claude Code 대화 식별자를 찾지 못했습니다.');
  if (platform !== 'darwin' && platform !== 'win32')
    throw new Error('Claude Code 터미널 열기는 Mac과 Windows에서 사용할 수 있습니다.');

  const paths = platform === 'win32' ? path.win32 : path.posix;
  let projectDirectory;
  try {
    if (typeof cwd !== 'string' || cwd.includes('\0') || !paths.isAbsolute(cwd)) throw new Error();
    projectDirectory = await fsApi.realpath(cwd);
    if (!(await fsApi.stat(projectDirectory)).isDirectory()) throw new Error();
  } catch {
    throw new Error('Claude Code 대화의 작업 폴더를 열 수 없습니다. 폴더 위치와 접근 권한을 확인해 주세요.');
  }

  const launcher = await findClaude(platform, paths, env, home, projectDirectory, fsApi);
  const options = {
    env: terminalEnvironment(env),
    cwd: projectDirectory,
    windowsHide: true,
    timeout: platform === 'darwin' ? 120000 : 10000,
    maxBuffer: 16 * 1024,
  };
  const [binary, argv] = platform === 'win32'
    ? [terminalShell(env, platform), windowsArguments(launcher, sessionId)]
    : ['/usr/bin/osascript', ['-e', macLauncher, '--', projectDirectory, launcher, sessionId]];
  await guard();
  try {
    await execute(binary, argv, options);
  } catch {
    throw new Error(platform === 'darwin'
      ? 'Mac 터미널을 열지 못했습니다. 시스템 설정의 개인정보 보호 및 보안 → 자동화에서 터미널 제어 권한을 확인해 주세요.'
      : 'Windows 터미널을 열지 못했습니다. PowerShell 실행 권한과 작업 폴더를 확인해 주세요.');
  }
  return { opened: true };
}

module.exports = { openClaudeCodeTerminal, claudeCodeInstallGuide: installGuide };
