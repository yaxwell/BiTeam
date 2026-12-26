'use strict';
/** Launch the app in self-test mode (Electron, headless-friendly). */
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const dev = path.join(__dirname, 'dev.js');
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(process.execPath, [dev, '--selftest', '--no-sandbox', '--disable-gpu'], {
  stdio: 'inherit',
  env,
});
child.on('close', (code) => process.exit(code == null ? 0 : code));
