'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { source } = require('./engine.cjs');
const { createRunner } = require('./match.cjs');

if (!isMainThread) {
  const { bots, engine, backends } = workerData,
    runners = {};
  for (const k of backends) runners[k] = createRunner(bots, k, engine);
  parentPort.on('message', ({ k, job, audit, profile }) => {
    const t = process.threadCpuUsage?.();
    const result = runners[k].play(job, profile, audit);
    const used = t && process.threadCpuUsage(t);
    parentPort.postMessage({ result, cpu: used ? used.user + used.system : null });
  });
  parentPort.postMessage(Object.fromEntries(backends.map((k) => [k, runners[k].kernels])));
}

function receive(w) {
  return new Promise((resolve, reject) => {
    function clear() {
      clearTimeout(timer);
      w.off('message', success);
      w.off('error', fail);
      w.off('exit', exit);
    }
    function success(v) {
      clear();
      resolve(v);
    }
    function fail(e) {
      clear();
      reject(e);
    }
    function exit(n) {
      fail(Error('Worker exited early: ' + n));
    }
    const timer = setTimeout(() => fail(Error('Worker exceeded 120 seconds')), 120000);
    w.once('message', success);
    w.once('error', fail);
    w.once('exit', exit);
  });
}
async function withPool(bots, backends, count, fn) {
  const engine = source(),
    workers = [];
  try {
    for (let i = 0; i < count; i++)
      workers.push(
        new Worker(__filename, {
          workerData: { bots, backends, engine },
          resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 12 },
        })
      );
    const [kernels] = await Promise.all(workers.map(receive));
    async function batch(jobs, k, audit = false, profile = false, warmup = false) {
      const start = performance.now(),
        results = new Array(jobs.length);
      let next = 0,
        cpuMicros = 0;
      await Promise.all(
        workers.map(async (worker, lane) => {
          // Give each worker a full warm-up. Timed games use a dynamic queue.
          for (let i = warmup ? lane : next++; i < jobs.length; i = warmup ? i + count : next++) {
            const pending = receive(worker);
            worker.postMessage({ k, job: jobs[i], audit, profile });
            const { result, cpu } = await pending;
            results[i] = result;
            if (cpu === null) cpuMicros = null;
            else if (cpuMicros !== null) cpuMicros += cpu;
          }
        })
      );
      return {
        ms: performance.now() - start,
        cpuMs: cpuMicros === null ? null : cpuMicros / 1000,
        results,
      };
    }
    await fn({ kernels, batch });
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
}
module.exports = { withPool };
