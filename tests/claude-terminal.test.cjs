const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { openClaudeCodeTerminal } = require('../electron/claude-terminal.cjs');

const exec = promisify(execFile);
const sessionId = '3729f54a-2ad3-4863-9f57-14566fec4300';
const decodePowerShell = value => Buffer.from(value, 'base64').toString('utf16le');

test('Mac 터미널 시작 인수에서 작업 경로와 세션 식별자를 분리한다', { skip: process.platform === 'win32' }, async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'flowrium-claude-terminal-'));
  try {
    const cwd = path.join(base, "한글 업무 O'Reilly $(echo 독립)");
    const home = path.join(base, "테스트 사용자의 폴더 O'Reilly");
    const launcher = path.join(home, '.local', 'bin', 'claude');
    await fs.mkdir(cwd);
    await fs.mkdir(path.dirname(launcher), { recursive: true });
    await fs.writeFile(launcher, '#!/bin/sh\npwd -P\nprintf "%s\\n" "$@"\n', { mode: 0o700 });

    let launch;
    const result = await openClaudeCodeTerminal({ sessionId, cwd }, {
      platform: 'darwin', home, env: { PATH: '.', ANTHROPIC_API_KEY: '설치 시험 키' },
      execute: async (...args) => { launch = args; },
    });
    assert.deepEqual(result, { opened: true });
    const [binary, args, options] = launch;
    const resolved = await fs.realpath(cwd);
    assert.equal(binary, '/usr/bin/osascript');
    assert.deepEqual(args.slice(2), ['--', resolved, launcher, sessionId]);
    assert.match(args[1], /quoted form of projectDirectory/);
    assert.match(args[1], /quoted form of launcher/);
    assert(!args[1].includes(cwd));
    assert.equal(options.cwd, resolved);
    assert.equal(options.env.ANTHROPIC_API_KEY, undefined);

    if (process.platform === 'darwin') {
      const script = args[1].replace(/\n  tell application[\s\S]+$/, '\n  return commandText\nend run');
      const { stdout: command } = await exec(binary, ['-e', script, ...args.slice(2)]);
      const { stdout } = await exec('/bin/sh', ['-c', command]);
      assert.deepEqual(stdout.trimEnd().split('\n'), [resolved, '--resume', sessionId]);
    }
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('Windows의 한글 및 작은따옴표 경로를 PowerShell 명령의 데이터로만 전달한다', async () => {
  const cwd = "C:\\작업 O'Reilly & 분석\\보고서";
  const home = "C:\\Users\\이름 O'Reilly";
  const userBin = path.win32.join(home, '.local', 'bin');
  const launcher = path.win32.join(userBin, 'claude.exe');
  const paths = new Set([cwd, launcher]);
  const fsApi = {
    realpath: async item => {
      if (!paths.has(item)) throw new Error('없음');
      return item;
    },
    stat: async item => ({
      isDirectory: () => item === cwd,
      isFile: () => item === launcher,
    }),
    access: async () => {},
  };
  const env = { SystemRoot: 'C:\\Windows', Path: 'C:\\Windows', anthropic_auth_token: '연결 시험 값' };
  let launch;
  await openClaudeCodeTerminal({ sessionId, cwd }, {
    platform: 'win32', env, home, fsApi, execute: async (...args) => { launch = args; },
  });
  const [binary, args, options] = launch;
  assert.equal(binary, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(args.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.deepEqual(options.env, { SystemRoot: 'C:\\Windows', Path: 'C:\\Windows' });
  assert.equal(options.cwd, cwd);
  const startCommand = decodePowerShell(args.at(-1));
  assert.match(startCommand, /-WorkingDirectory \$PWD\.ProviderPath/);
  assert(!startCommand.includes(cwd));
  const cmdBuffer = startCommand.match(/'-NoExit','-EncodedCommand','([a-z0-9+/=]+)'/i)?.[1];
  assert(cmdBuffer);
  const childCommand = decodePowerShell(cmdBuffer);
  assert(childCommand.endsWith("& $launcher '--resume' '" + sessionId + "'"));
  const launcherBuffer = childCommand.match(/FromBase64String\('([a-z0-9+/=]+)'\)/i)?.[1];
  assert.equal(Buffer.from(launcherBuffer, 'base64').toString('utf8'), launcher);
  assert(!childCommand.includes(launcher));

  const lockError = new Error('앱이 잠겨 있습니다.');
  let launchedAfterLock = false;
  await assert.rejects(openClaudeCodeTerminal({ sessionId, cwd }, {
    platform: 'win32', env, home, fsApi,
    guard: async () => { throw lockError; },
    execute: async () => { launchedAfterLock = true; },
  }), error => error === lockError);
  assert.equal(launchedAfterLock, false);
});

test('잘못된 식별자·폴더·미설치 상태는 터미널을 시작하지 않는다', async () => {
  const cwd = '/프로젝트 폴더';
  const fakeCli = cwd + '/claude';
  const localBin = '/예상 설치 위치/.local/bin/claude';
  const fsApi = {
    realpath: async item => {
      if (item === cwd || item === fakeCli) return item;
      if (item === localBin) return fakeCli;
      throw new Error('없음');
    },
    stat: async item => ({ isDirectory: () => item === cwd, isFile: () => item === fakeCli }),
    access: async () => {},
  };
  let launches = 0;
  const options = {
    platform: 'darwin', home: '/예상 설치 위치',
    env: { PATH: ['.', 'relative', cwd].join(':') },
    fsApi, execute: async () => { launches++; },
  };
  for (const invalid of ['', sessionId + '\n', sessionId + '; 다른 명령', null]) {
    await assert.rejects(openClaudeCodeTerminal({ sessionId: invalid, cwd }, options), /대화 식별자/);
  }
  for (const invalid of ['상대/경로', fakeCli, '/없는 폴더']) {
    await assert.rejects(openClaudeCodeTerminal({ sessionId, cwd: invalid }, options), /작업 폴더/);
  }
  await assert.rejects(openClaudeCodeTerminal({ sessionId, cwd }, options), {
    code: 'CLAUDE_CODE_NOT_INSTALLED', message: /공식 설치 안내/,
  });
  assert.equal(launches, 0);
});
