// Runs simulations off the main thread; only the latest request per runner resolves.
import { simulate } from './core/simulate.js';

export function createRunner() {
  let worker = null;
  try {
    worker = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  let seq = 0;
  const pending = new Map();
  if (worker) {
    worker.onmessage = (e) => {
      const { id, sim, error } = e.data;
      const p = pending.get(id);
      pending.delete(id);
      if (!p || id !== seq) return; // superseded
      if (error) p.reject(new Error(error)); else p.resolve(sim);
    };
  }
  return function run(protocol, cell, options) {
    seq += 1;
    const id = seq;
    if (!worker) return Promise.resolve(simulate(protocol, cell, options));
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, protocol, cell, options });
    });
  };
}
