'use strict';
const fs = require('node:fs');
const path = require('node:path');
const binary = path.join(__dirname, '.cache', 'paradox.node');
if (!fs.existsSync(binary)) throw Error('Run npm run build in benchmark/ first, or use --backend js.');
const binding = require(binary);
const exp = require('../evidence/experiments.json');
const predictors = new Set([
  exp.v5.sha256,
  exp.compact.sha256,
  exp.compact.parity.source,
  exp.compact.two_args.sha256,
]);

function predictor(code) {
  const x = new Float64Array(48);
  const packed = new WeakMap();
  function infer(input, layers, probability) {
    let w = packed.get(layers);
    if (!w) {
      w = layers.map(([values, scale, bias]) => {
        const rows = bias.length,
          cols = values.length / rows;
        if (!Number.isInteger(cols) || scale.length !== rows) throw Error('Invalid predictor');
        const block = new Float64Array((cols + 2) * rows);
        for (let y = 0; y < rows; y++)
          for (let i = 0; i < cols; i++) block[i * rows + y] = values[y * cols + i];
        block.set(scale, values.length);
        block.set(bias, values.length + rows);
        return block;
      });
      packed.set(layers, w);
    }
    if (input.length !== x.length) throw Error('Invalid feature count');
    x.set(input);
    const out = binding.predict(x, w[0], w[1], w[2], new Float64Array(layers[2][2].length));
    if (probability) for (let i = 12; i < out.length; i++) out[i] = 1 / (1 + Math.exp(-out[i]));
    return out;
  }
  code = replaceBody(
    code,
    'function infer(v, layers, probability) {',
    'function predictMotion(v) {',
    'const infer=native.infer;'
  );
  code = code.replace(/M\.(motionWeights|squadWeights|actionWeights)\b/g, 'native.$1');
  return { code, api: { infer }, kernel: 'predict-' + binding.isa };
}

function replaceBody(source, signature, next, replacement) {
  const start = source.indexOf(signature);
  const end = source.indexOf(next, start + signature.length);
  if (start < 0 || end < 0 || start !== source.lastIndexOf(signature))
    throw Error('Missing or ambiguous kernel hook');
  return source.slice(0, start) + replacement + '\n' + source.slice(end);
}
function prepare({ code, sha256 }) {
  if (predictors.has(sha256)) return predictor(code);
  const rl = Object.values(exp.rl.checkpoints).some((item) => item.js_sha256 === sha256);
  const hybrid = [exp.hybrid.port, exp.hybrid.xl].includes(sha256);
  if (!rl && !hybrid) return { code };
  // These exact scripts keep immutable weight arrays. Row packing is once per
  // worker/model, never once per move. A modified JS file stays on the JS path.
  const packed = new WeakMap();
  function mat(a, x, y, bias, scale, offset = 0) {
    let layer = packed.get(a);
    if (!layer) {
      layer = binding.pack(a, bias, scale);
      packed.set(a, layer);
    }
    return binding.linear(layer, x, y, offset);
  }
  if (rl) {
    code = code
      .replace('memory.h=Array(128).fill(0);', 'memory.h=new Float32Array(128);')
      .replace('evaluate(probe,Array(128).fill(0))', 'evaluate(probe,new Float32Array(128))');
    code = replaceBody(
      code,
      'function linear(layer,x,out,offset=0){',
      'const sigmoid=',
      'function linear(layer,x,out,offset=0){return native.mat(layer.a,x,out,layer.bias,layer.scale,offset);}'
    );
  }
  if (hybrid)
    code = replaceBody(
      code,
      'function mat(a,x,y,bias,scale){',
      'function loadHybrid(',
      'const mat=native.mat;'
    );
  return { code, api: { mat }, kernel: (rl ? 'rl' : 'hybrid') + '-' + binding.isa };
}
module.exports = { prepare };
