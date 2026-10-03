import { simulate } from './core/simulate.js';

self.onmessage = (e) => {
  const { id, protocol, cell, options } = e.data;
  try {
    const sim = simulate(protocol, cell, options);
    self.postMessage({ id, sim }, [sim.t.buffer, sim.v.buffer, sim.c.buffer, sim.soc.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
