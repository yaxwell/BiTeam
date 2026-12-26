#!/usr/bin/env node
'use strict';
/**
 * Deterministic checks for the domestic-tool integration surfaces.
 *
 * These do not launch a real WorkBuddy/ZCode/Kimi install. They pin the parts
 * that are easy to regress and impossible to notice until a user on another OS
 * hits them:
 *
 *   - Windows .cmd/.bat argv handoff (user prompt never becomes shell syntax)
 *   - Qoder/Kimi/Doubao data-directory derivation on macOS/Windows/Linux
 *   - Kimi/Ark/Z.ai/DashScope/DeepSeek preset endpoints and model hints
 *   - WorkBuddy/ZCode adapters still use the flags verified on the real CLI
 *   - source notes keep the "unverified on this platform" caveats
 *
 *   node build/domestictest.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const A = require(path.join(ROOT, 'electron', 'agents'));
const P = require(path.join(ROOT, 'electron', 'providers'));
const C = require(path.join(ROOT, 'electron', 'context'));
const W = require(path.join(ROOT, 'electron', 'winrun'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 160) : ''));
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function readSource(name) {
  return fs.readFileSync(path.join(ROOT, 'electron', name), 'utf8');
}

console.log('[1] Windows batch launcher keeps user text out of cmd.exe');
{
  check('cmd/bat detected case-insensitively',
    W.isBatchFile('C:\\Tools\\dsh.CMD') && W.isBatchFile('x.bat') &&
    !W.isBatchFile('C:\\Tools\\dsh.exe'), '');
  const direct = W.prepare('C:\\Tools\\dsh.exe', ['--version'], { PATH: 'x' });
  check('real executables pass through with shell disabled',
    direct.wrapped === false && direct.shell === false &&
    direct.cmd === 'C:\\Tools\\dsh.exe' && same(direct.args, ['--version']), '');
  direct.cleanup();

  const nasty = [
    '-p',
    '第一行 & echo PWNED | "quoted" %PATH% $(whoami) `tick`\n第二行',
    '--model',
    'custom-local:a b',
  ];
  const wrapped = W.wrapBatch('C:\\Tools\\fake.cmd', nasty, { PATH: 'C:\\bin', KEEP: '1' });
  const argvText = fs.readFileSync(wrapped.argvFile, 'utf8');
  const argv = JSON.parse(argvText);
  const mode = fs.statSync(wrapped.argvFile).mode & 0o777;
  check('batch gets a private argv JSON file with exact bytes',
    same(argv.args, nasty) && argv.file === 'C:\\Tools\\fake.cmd', argvText.slice(0, 80));
  check('argv file is 0600', process.platform === 'win32' || mode === 0o600, mode.toString(8));
  check('launcher is PowerShell, not cmd.exe',
    /powershell(\.exe)?$/i.test(wrapped.cmd) && wrapped.shell === false,
    wrapped.cmd);
  check('constant script splats the JSON argv and never embeds the prompt',
    wrapped.args.join(' ').indexOf('PWNED') === -1 &&
    wrapped.args.join(' ').indexOf('第一行') === -1 &&
    /@argv/.test(wrapped.args[wrapped.args.length - 1]), '');
  check('child environment carries the argv path and preserves the original env',
    wrapped.env.BITEAM_ARGV_FILE === wrapped.argvFile &&
    wrapped.env.PATH === 'C:\\bin' && wrapped.env.KEEP === '1', '');
  wrapped.cleanup();
  check('cleanup removes the private temp directory',
    !fs.existsSync(path.dirname(wrapped.argvFile)), wrapped.argvFile);
  let twice = true;
  try { wrapped.cleanup(); } catch (_) { twice = false; }
  check('cleanup is idempotent', twice, '');
}

console.log('\n[2] npm .cmd shims bypass cmd.exe entirely');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-shim-'));
  const pkg = path.join(dir, 'node_modules', 'pkg');
  fs.mkdirSync(pkg, { recursive: true });
  const js = path.join(pkg, 'cli.js');
  fs.writeFileSync(js, 'console.log(process.argv.slice(2).join("|"))\n');
  const shim = path.join(dir, 'fake.cmd');
  fs.writeFileSync(shim, [
    '@ECHO off',
    'SETLOCAL',
    'SET dp0=%~dp0',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    'endLocal & "%_prog%"  "%dp0%\\node_modules\\pkg\\cli.js" %*',
  ].join('\r\n'));

  const target = W.nodeShim(shim);
  check('npm shim target resolves to the real CLI script',
    target && path.normalize(target.jsFile) === path.normalize(js),
    target && target.jsFile);

  const hostile = ['-p', 'a " & echo PWNED | %PATH%\nline2', '--model', 'a b'];
  const launch = W.prepareBatch(shim, hostile, { PATH: 'x' });
  check('shim launch is a direct node argv array with shell disabled',
    launch.viaShim === true && launch.shell === false &&
    /(^|[\\/])node(\.exe)?$/i.test(launch.cmd) &&
    same(launch.args, [path.normalize(js)].concat(hostile)), launch.cmd);
  check('prompt stays one argv element and is never parsed as shell text',
    launch.args[2] === hostile[1] && /\n/.test(launch.args[2]) &&
    launch.args.join(' ').indexOf('PWNED') !== -1, '');
  launch.cleanup();

  const missing = path.join(dir, 'missing.cmd');
  fs.writeFileSync(missing, '@ECHO off\r\n"node" "%dp0%\\nope.js" %*\r\n');
  check('shim with a missing Node target falls back to PowerShell',
    W.nodeShim(missing) === null, '');

  const dollarDir = path.join(dir, '$& cash');
  fs.mkdirSync(path.join(dollarDir, 'node_modules', 'pkg'), { recursive: true });
  const dollarJs = path.join(dollarDir, 'node_modules', 'pkg', 'cli.js');
  fs.writeFileSync(dollarJs, '');
  const dollarShim = path.join(dollarDir, 'd.cmd');
  fs.writeFileSync(dollarShim, '@ECHO off\r\n"node" "%dp0%\\node_modules\\pkg\\cli.js" %*\r\n');
  const dollarTarget = W.nodeShim(dollarShim);
  check('shim resolution treats $ in install paths literally',
    dollarTarget && path.normalize(dollarTarget.jsFile) === path.normalize(dollarJs),
    dollarTarget && dollarTarget.jsFile);
  const plain = path.join(dir, 'plain.cmd');
  fs.writeFileSync(plain, '@echo off\r\necho hi\r\n');
  const fallback = W.prepareBatch(plain, ['x'], {});
  check('non-Node .cmd gets the PowerShell argv-file wrapper',
    fallback.viaPowerShell === true && fallback.viaShim === false, '');
  fallback.cleanup();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n[3] Windows spawns never opt back into shell parsing');
{
  for (const file of ['runner.js', 'login.js', 'agents.js', 'winrun.js', 'installer.js']) {
    const src = readSource(file)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const bad = /shell\s*:\s*(?:true|process\.platform)/.test(src);
    check(file + ': no shell:true / shell:process.platform', !bad, bad ? 'found' : '');
  }
}

console.log('\n[4] Qoder/Kimi/Doubao data roots are platform-correct');
{
  check('Qoder macOS path unchanged',
    C.qoderDbPath('darwin', {}, '/Users/alice') ===
      '/Users/alice/Library/Application Support/com.qodercn.app.stable/main.sqlite',
    C.qoderDbPath('darwin', {}, '/Users/alice'));
  check('Qoder Windows uses Roaming and the product dataDirectoryName',
    C.qoderDbPath('win32', {}, 'C:\\Users\\alice') ===
      'C:\\Users\\alice\\AppData\\Roaming\\com.qodercn.app.stable\\main.sqlite',
    C.qoderDbPath('win32', {}, 'C:\\Users\\alice'));
  check('Qoder Windows honors APPDATA',
    C.qoderDbPath('win32', { APPDATA: 'D:\\Roam' }, 'C:\\Users\\alice') ===
      'D:\\Roam\\com.qodercn.app.stable\\main.sqlite',
    C.qoderDbPath('win32', { APPDATA: 'D:\\Roam' }, 'C:\\Users\\alice'));
  check('Qoder Linux honors XDG_CONFIG_HOME',
    C.qoderDbPath('linux', { XDG_CONFIG_HOME: '/x' }, '/home/alice') ===
      '/x/com.qodercn.app.stable/main.sqlite',
    C.qoderDbPath('linux', { XDG_CONFIG_HOME: '/x' }, '/home/alice'));

  check('Doubao Windows finds Roaming and Local even with no env vars',
    same(C.doubaoBaseDirs('win32', {}, 'C:\\Users\\alice'),
      ['C:\\Users\\alice\\AppData\\Roaming', 'C:\\Users\\alice\\AppData\\Local']),
    JSON.stringify(C.doubaoBaseDirs('win32', {}, 'C:\\Users\\alice')));
  check('Doubao Windows dedupes identical APPDATA/LOCALAPPDATA',
    same(C.doubaoBaseDirs('win32', { APPDATA: 'D:\\Same', LOCALAPPDATA: 'd:\\same' }, 'X'),
      ['D:\\Same']), JSON.stringify(C.doubaoBaseDirs('win32',
        { APPDATA: 'D:\\Same', LOCALAPPDATA: 'd:\\same' }, 'X')));
  check('Doubao Linux honors XDG_CONFIG_HOME',
    same(C.doubaoBaseDirs('linux', { XDG_CONFIG_HOME: '/x' }, '/home/alice'), ['/x']), '');
  check('Doubao macOS uses Application Support',
    same(C.doubaoBaseDirs('darwin', {}, '/Users/alice'),
      ['/Users/alice/Library/Application Support']), '');

  const macKimi = C.kimiRoots('darwin', {}, '/Users/alice');
  check('Kimi macOS scans kimi-desktop and the plain Kimi folder',
    same(macKimi, [
      '/Users/alice/Library/Application Support/kimi-desktop',
      '/Users/alice/Library/Application Support/Kimi',
    ]), JSON.stringify(macKimi));
  const winKimi = C.kimiRoots('win32', {}, 'C:\\Users\\alice');
  check('Kimi Windows uses Roaming with a profile fallback',
    same(winKimi, [
      'C:\\Users\\alice\\AppData\\Roaming\\kimi-desktop',
      'C:\\Users\\alice\\AppData\\Roaming\\Kimi',
    ]), JSON.stringify(winKimi));
  check('Kimi Linux honors XDG_CONFIG_HOME',
    same(C.kimiRoots('linux', { XDG_CONFIG_HOME: '/x' }, '/home/alice'),
      ['/x/kimi-desktop', '/x/Kimi']), '');

  check('OpenCode macOS data dir matches its XDG default',
    C.opencodeDbPath('darwin', {}, '/Users/alice') ===
      '/Users/alice/.local/share/opencode/opencode.db',
    C.opencodeDbPath('darwin', {}, '/Users/alice'));
  // OpenCode's own data-dir logic is XDG-based on every OS: no %APPDATA%.
  check('OpenCode Windows data dir has no AppData dependency',
    C.opencodeDbPath('win32', {}, 'C:\\Users\\alice') ===
      'C:\\Users\\alice\\.local\\share\\opencode\\opencode.db',
    C.opencodeDbPath('win32', {}, 'C:\\Users\\alice'));
  check('OpenCode honors XDG_DATA_HOME',
    C.opencodeDbPath('linux', { XDG_DATA_HOME: '/x' }, '/home/alice') ===
      '/x/opencode/opencode.db',
    C.opencodeDbPath('linux', { XDG_DATA_HOME: '/x' }, '/home/alice'));
  check('relative OPENCODE_DB is joined to the data dir',
    C.opencodeDbPath('darwin', { OPENCODE_DB: 'work.db' }, '/Users/alice') ===
      '/Users/alice/.local/share/opencode/work.db',
    C.opencodeDbPath('darwin', { OPENCODE_DB: 'work.db' }, '/Users/alice'));
  check('absolute OPENCODE_DB is used verbatim',
    C.opencodeDbPath('linux', { OPENCODE_DB: '/var/lib/oc.db' }, '/home/alice') ===
      '/var/lib/oc.db',
    C.opencodeDbPath('linux', { OPENCODE_DB: '/var/lib/oc.db' }, '/home/alice'));
  check('OPENCODE_DB=:memory: is preserved for tests',
    C.opencodeDbPath('darwin', { OPENCODE_DB: ':memory:' }, '/Users/alice') === ':memory:',
    C.opencodeDbPath('darwin', { OPENCODE_DB: ':memory:' }, '/Users/alice'));
}

console.log('\n[5] Version cache retries failures instead of hiding them for a day');
{
  const now = Date.now();
  check('a real version is cached for 24h',
    A.versionEntryFresh({ version: '1.19.6', ts: now - 23 * 60 * 60 * 1000 }, now) === true &&
    A.versionEntryFresh({ version: '1.19.6', ts: now - 25 * 60 * 60 * 1000 }, now) === false,
    '');
  check('an empty probe result is retried after 10 minutes',
    A.versionEntryFresh({ version: '', ts: now - 9 * 60 * 1000 }, now) === true &&
    A.versionEntryFresh({ version: '', ts: now - 11 * 60 * 1000 }, now) === false,
    '');
  check('a missing or malformed cache entry is never considered fresh',
    A.versionEntryFresh(null, now) === false &&
    A.versionEntryFresh({ version: '1.19.6' }, now) === false, '');
  const mainSrc = readSource('main.js');
  check('self-test forces a live OpenCode version probe',
    /probeVersions\(\{\s*only:\s*\['opencode'\]\s*,\s*force:\s*\['opencode'\]\s*\}\)/.test(mainSrc),
    '');
}

console.log('\n[6] Domestic API presets keep real endpoints and honest notes');
{
  const moon = P.presetById('moonshot');
  check('Kimi/Moonshot: official CN endpoint',
    moon && moon.baseUrl === 'https://api.moonshot.cn/v1' &&
    moon.models.indexOf('kimi-k2.5') !== -1, moon && moon.baseUrl);
  const ark = P.presetById('ark');
  check('Doubao/Ark: official CN endpoint and ep- guidance',
    ark && ark.baseUrl === 'https://ark.cn-beijing.volces.com/api/v3' &&
    /ep-\.\.\./.test(ark.note) && ark.models.indexOf('doubao-seed-1-6-250615') !== -1,
    ark && ark.baseUrl);
  const zai = P.presetById('zai');
  check('Z.ai: ZCode backend endpoint, not a fake CLI model',
    zai && zai.baseUrl === 'https://api.z.ai/api/paas/v4' &&
    /ZCode/.test(zai.note), zai && zai.baseUrl);
  const zhipu = P.presetById('zhipu');
  check('Zhipu: CN endpoint distinct from Z.ai',
    zhipu && zhipu.baseUrl === 'https://open.bigmodel.cn/api/paas/v4' &&
    /国内站/.test(zhipu.note), zhipu && zhipu.baseUrl);
  const dash = P.presetById('dashscope');
  check('Qwen/Qoder: DashScope compatible endpoint',
    dash && dash.baseUrl === 'https://dashscope.aliyuncs.com/compatible-mode/v1' &&
    dash.models.indexOf('qwen3-coder-plus') !== -1, dash && dash.baseUrl);
  const ds = P.presetById('deepseek');
  check('DeepSeek: paid API is explicit and points to the free dsh route',
    ds && ds.baseUrl === 'https://api.deepseek.com/v1' &&
    /DeepSeek Harness/.test(ds.note) && /不需要填任何 Key/.test(ds.note),
    ds && ds.baseUrl);
  check('no invented API preset for WorkBuddy/Cursor/Qoder',
    !P.presetById('workbuddy') && !P.presetById('cursor') && !P.presetById('qoder'), '');
}

console.log('\n[7] Adapters still match the flags probed on the real CLIs');
{
  const z = A.byId('zcode');
  check('ZCode: -p/--json/--mode/--cwd/--resume and no fake --model',
    z && same(z.runTemplate, ['-p', '{prompt}', '--json', '--mode', 'yolo', '--cwd', '{cwd}', '{resume}']) &&
    z.modelFlag === false && /Windows/.test(z.note), '');
  const wb = A.byId('workbuddy');
  check('WorkBuddy: stream-json + --resume, model flag enabled',
    wb && same(wb.runTemplate, ['-p', '{prompt}', '--model', '{model}',
      '--output-format', 'stream-json', '--verbose', '{resume}']) && wb.modelFlag !== false, '');
  check('WorkBuddy: live --help parser keeps custom-local and vendor/model ids',
    same(A.parseHelpModels('  --model <model>  Model to use (auto, glm-5.1, ' +
      'custom-local:deepseek-v4-pro, z-ai/glm-5.3-free)'),
    ['auto', 'glm-5.1', 'custom-local:deepseek-v4-pro', 'z-ai/glm-5.3-free']), '');
  check('WorkBuddy: fallback model list advertises Kimi and DeepSeek endpoints',
    wb && wb.modelsStatic.indexOf('kimi-k2.5') !== -1 &&
    wb.modelsStatic.indexOf('deepseek-v3-2-volc') !== -1, '');
  const ds = A.byId('deepseek');
  check('DeepSeek Harness: dsh detection + Mac-verified/Windows-unverified note',
    ds && same(ds.bins, ['dsh']) && /macOS/.test(ds.note) && /Windows.*未.*实测/.test(ds.note), '');
  check('ZCode/WorkBuddy/DeepSeek Windows app paths are present',
    z.appPaths.some((p) => p.indexOf('%LOCALAPPDATA%') === 0) &&
    wb.appPaths.some((p) => p.indexOf('%LOCALAPPDATA%') === 0) &&
    ds.appPaths.some((p) => p.indexOf('%LOCALAPPDATA%') === 0), '');
}

console.log('\n[8] Context readers state what they can and cannot read');
{
  const q = C.sourceById('qoder');
  check('Qoder note: macOS measured, Windows/Linux derived',
    q && /macOS/.test(q.note) && /Windows\/Linux/.test(q.note) && /dataDirectoryName/.test(q.note), '');
  const k = C.sourceById('kimi');
  check('Kimi note: Kimi Work local sessions, web history is server-side',
    k && k.label === 'Kimi Work' && /conversations\.sqlite/.test(k.note) &&
    /服务器端/.test(k.note), '');
  const d = C.sourceById('doubao');
  check('Doubao note: partial snapshot, encrypted chat is not claimed',
    d && d.partial === true && /加密/.test(d.note) && /不是聊天原文/.test(d.note), '');
  check('Cursor remains the only explicitly unreadable source',
    C.UNREADABLE.length === 1 && C.UNREADABLE[0].id === 'cursor', '');
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log('\n' + '='.repeat(62));
console.log(' DOMESTIC RESULT: ' + passed + '/' + results.length + ' passed' +
  (failed ? ', ' + failed + ' FAILED' : ''));
console.log('='.repeat(62));
if (failed) {
  for (const f of results.filter((r) => !r.ok)) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
}
process.exit(failed ? 1 : 0);
