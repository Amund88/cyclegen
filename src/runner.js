// Runs simulations off the main thread; only the latest request per runner resolves.
// A request that arrives while another is still running replaces the worker, so a
// burst of edits on a long protocol costs one simulation, not one per edit.
import { simulate } from './core/simulate.js';

export function createRunner() {
  let worker = null;
  let busy = false;
  let seq = 0;
  let current = null; // { id, resolve, reject } of the latest request

  const spawn = () => {
    try {
      worker = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' });
    } catch {
      worker = null;
      return;
    }
    worker.onmessage = (e) => {
      const { id, sim, error } = e.data;
      busy = false;
      if (!current || id !== current.id) return; // superseded
      const p = current;
      current = null;
      if (error) p.reject(new Error(error)); else p.resolve(sim);
    };
    worker.onerror = (e) => {
      busy = false;
      const p = current;
      current = null;
      p?.reject(new Error(e.message || 'simulation worker failed'));
    };
  };
  spawn();

  return function run(protocol, cell, options) {
    seq += 1;
    const id = seq;
    if (!worker) return Promise.resolve(simulate(protocol, cell, options));
    if (busy) { worker.terminate(); spawn(); }
    if (!worker) return Promise.resolve(simulate(protocol, cell, options));
    return new Promise((resolve, reject) => {
      current = { id, resolve, reject };
      busy = true;
      worker.postMessage({ id, protocol, cell, options });
    });
  };
}
