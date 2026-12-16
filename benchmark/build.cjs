'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const win = process.platform === 'win32';
const out = path.join(__dirname, '.cache');
const headers = path.join(__dirname, 'node_modules/node-api-headers');
if (!fs.existsSync(path.join(headers, 'include/node_api.h')))
  throw Error('Run npm ci --ignore-scripts first.');
fs.mkdirSync(out, { recursive: true });
const compiler = process.env.CXX || (win ? 'g++.exe' : 'c++');
const env = { ...process.env };
if (win && path.isAbsolute(compiler)) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'Path';
  env[key] = path.dirname(compiler) + ';' + process.env.PATH;
}
function run(exe, args) {
  const r = spawnSync(exe, args, { cwd: __dirname, stdio: 'inherit', env, windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error(exe + ' failed: ' + r.status);
}
const dir = fs.mkdtempSync(path.join(out, 'compile-'));
try {
  const flags = [
    '-std=c++17',
    '-O3',
    '-fno-fast-math',
    '-ffp-contract=off',
    '-Wall',
    '-Wextra',
    '-I' + path.join(headers, 'include'),
    '-shared',
  ];
  if (!process.argv.includes('--portable'))
    flags.push(process.arch === 'arm64' ? '-mcpu=native' : '-march=native');
  if (!win) flags.push('-fPIC');
  if (process.platform === 'darwin') flags.push('-undefined', 'dynamic_lookup');
  const libs = [];
  if (win) {
    flags.push('-static', '-static-libgcc', '-static-libstdc++');
    const library = path.join(dir, 'libnode.a');
    run(process.env.DLLTOOL || 'dlltool.exe', [
      '-d',
      path.join(headers, 'def/js_native_api.def'),
      '-D',
      'node.exe',
      '-l',
      library,
    ]);
    libs.push(library);
  }
  const file = path.join(dir, 'paradox.node');
  run(compiler, [...flags, 'kernels.cpp', '-o', file, ...libs]);
  run(process.execPath, ['-e', 'console.log("C++ backend:", require(process.argv[1]).isa)', file]);
  fs.renameSync(file, path.join(out, 'paradox.node'));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
