'use strict';
// Download the five original modules only on explicit setup. Never evaluate
// a response before checking it against the pinned source digest.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { stripTypeScriptTypes } = require('node:module');
const revision = 'b312f7ab5fed889d0d29a603abe4200977c2de5e';
const sources = {
  types: 'd548ea4f242fb0d309b4ec964611a39ae5bdf4219de3fb74e146a9b8dd0f0f9e',
  rng: '49f44221d1230106e63a7bad470a9c7220f40d50b7e718efc5e8040f26d1fba8',
  maze: '5a8037f24c0f562270ebcbb157f6ec4636e0c0864e4fcbf34556e2eb42e929c0',
  physics: '0ff866c9b68a323447d27dac7ccfc7d411f503b56d695fe954669733dabed696',
  engine: 'a947927066295f99c88fa89a06df765d1fb4f717fa49e1136ac7493a21c46fd9',
};
const cache = path.join(__dirname, '.cache', revision);
const hash = (s) => createHash('sha256').update(s).digest('hex');
function checked(key, text) {
  const value = text.replace(/\r\n/g, '\n');
  if (hash(value) !== sources[key]) throw Error('Unexpected upstream source: ' + key + '.ts');
  return value;
}
async function setup(checkout) {
  fs.mkdirSync(cache, { recursive: true });
  for (const key of Object.keys(sources)) {
    const file = path.join(cache, key + '.ts');
    if (fs.existsSync(file)) {
      checked(key, fs.readFileSync(file, 'utf8'));
      continue;
    }
    const relative = 'src/engine/' + key + '.ts';
    let text;
    if (checkout) text = fs.readFileSync(path.join(checkout, relative), 'utf8');
    else {
      const url = 'https://raw.githubusercontent.com/huxint/game-benchmark/' + revision + '/' + relative;
      const res = await fetch(url, { signal: AbortSignal.timeout(45000) });
      if (!res.ok) throw Error(relative + ' HTTP ' + res.status);
      text = await res.text();
    }
    fs.writeFileSync(file, checked(key, text), { flag: 'wx' });
  }
  console.log('Verified game-benchmark @', revision);
}
function source() {
  const code = Object.keys(sources)
    .map((key) => {
      const file = path.join(cache, key + '.ts');
      if (!fs.existsSync(file))
        throw Error('Run node engine.cjs in benchmark/ to prepare the pinned game engine first.');
      const ts = checked(key, fs.readFileSync(file, 'utf8'));
      return stripTypeScriptTypes(ts)
        .replace(/^import\s*\{[^}]*\}\s*from\s*'\.\/\w+';/gm, '')
        .replace(/^export /gm, '');
    })
    .join('\n');
  return (
    '"use strict";\n' +
    code +
    '\nreturn {GameEngine, SeededRng, sanitizeCommand, BOT_CONSTANTS, normalizeAngle};'
  );
}
if (require.main === module)
  setup(process.argv[2]).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
module.exports = { source, hash, revision };
