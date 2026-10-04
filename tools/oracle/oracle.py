"""Independent reference simulator (fixed time step, written from the spec, not the app code)."""
import json, math, sys

CHEM = None  # filled from input: {name: {vMin, vMax, ocv: [[soc, v]...]}}
DT = float(__import__("os").environ.get("DT", "1"))  # active-step time step, s

def make_ocv(cell):
    tab = CHEM[cell['chemistry']]['ocv']
    tmin, tmax = tab[0][1], tab[-1][1]
    vmin, vmax = cell['vMin'], cell['vMax']
    def f(soc):
        if soc >= 1: return vmax + (soc - 1) * 3
        if soc <= 0:
            if soc >= -0.02: return vmin * (1 - soc / -0.02)
            return (soc + 0.02) * 10
        for (s0, v0), (s1, v1) in zip(tab, tab[1:]):
            if s0 <= soc <= s1:
                raw = v0 + (soc - s0) / (s1 - s0) * (v1 - v0)
                return vmin + (raw - tmin) / (tmax - tmin) * (vmax - vmin)
        raise ValueError(soc)
    return f

CHG = {'CC_Chg', 'CV_Chg', 'CCCV_Chg'}
CURRENT = {'CC_Chg', 'CC_DChg', 'CV_Chg', 'CV_DChg', 'CCCV_Chg', 'CCCV_DChg'}
CVT = {'CV_Chg', 'CV_DChg', 'CCCV_Chg', 'CCCV_DChg'}

def run(protocol, cell, ignore_safety=False, max_t=10 * 86400):
    ocv = make_ocv(cell)
    r0, r1, tau = cell['r0'], cell['r1'], max(cell['tau'], 1e-6)
    soc = -0.02 if cell.get('startEmpty') else cell['initialSoc']
    vrc = 0.0
    t = 0.0
    steps = protocol['steps']
    ids = [s['id'] for s in steps]
    execs = []
    counters = {}
    pc = 0
    stopped = 'end'
    while pc < len(steps):
        s = steps[pc]
        typ = s['type']
        if typ == 'End': stopped = 'end-step'; break
        if typ == 'Unknown': pc += 1; continue
        if typ == 'Cycle':
            tgt = ids.index(s['target']) if s.get('target') in ids else -1
            n = math.floor(s.get('count') or 0)
            if tgt < 0 or tgt >= pc or n < 1: pc += 1; continue
            done = counters.get(pc, 0) + 1
            if done < n: counters[pc] = done; pc = tgt
            else: counters[pc] = 0; pc += 1
            continue
        if t > max_t: stopped = 'oracle-cap'; break
        pause = typ == 'Pause'
        sf = {} if pause else (s.get('safety') or protocol.get('safety') or {})
        vu, vl, cu = sf.get('vUpper'), sf.get('vLower'), sf.get('cUpper')
        chg = typ in CHG
        sign = 1 if chg else -1
        rate = s.get('rate') or 0
        volt = s.get('volt')
        stop = s.get('stopRate') or 0
        tlim = s.get('time') or (7200 if pause else math.inf)
        cap = s.get('cap') or math.inf
        t0, soc0 = t, soc
        mode = 'rest' if typ in ('Rest', 'Pause') else ('cv' if typ in CVT else 'cc')
        reason = None
        if mode == 'rest' and tlim == math.inf: reason = 'no-limit'
        elif mode == 'cc' and not rate > 0: reason = 'invalid'
        elif mode == 'cv' and volt is None: reason = 'invalid'
        elif mode == 'cc' and volt is None and tlim == math.inf and cap == math.inf: reason = 'no-limit'
        elif mode == 'cv' and not stop > 0 and tlim == math.inf and cap == math.inf: reason = 'no-limit'
        lim = rate if rate > 0 else (10 if mode == 'cv' else 0)
        def current(soc, vrc, dt):
            if mode == 'rest': return 0.0
            if mode == 'cc': return sign * lim
            e = math.exp(-dt / tau)
            def V(i):  # voltage at the end of dt with current i held
                return ocv(soc + i * dt / 3600) + i * r0 + (i * r1 + (vrc - i * r1) * e)
            lo, hi = (0.0, lim) if chg else (-lim, 0.0)
            if chg:
                if V(lo) >= volt: return 0.0
                if V(hi) <= volt: return hi
                for _ in range(60):
                    m = (lo + hi) / 2
                    if V(m) > volt: hi = m
                    else: lo = m
                return lo
            else:
                if V(hi) <= volt: return 0.0
                if V(lo) >= volt: return lo
                for _ in range(60):
                    m = (lo + hi) / 2
                    if V(m) < volt: lo = m
                    else: hi = m
                return hi
        def hit(soc, v, i):
            if not ignore_safety:
                if vu is not None and v >= vu: return 'safety-upper'
                if vl is not None and v <= vl: return 'safety-lower'
                if cu is not None and abs(i) >= cu: return 'safety-current'
            if mode == 'cc' and volt is not None and ((v >= volt) if chg else (v <= volt)): return 'voltage'
            if mode == 'cv' and stop > 0 and abs(i) <= stop: return 'current'
            if abs(soc - soc0) >= cap: return 'capacity'
            if soc > 1.3 or soc < -0.3: return 'runaway'
            return None
        if reason is None:
            dt0 = 1e-6
            i = current(soc, vrc, dt0)
            reason = hit(soc, ocv(soc) + i * r0 + vrc, i)
        while reason is None:
            dt = 10.0 if mode == "rest" else DT
            dt = min(dt, t0 + tlim - t)
            i = current(soc, vrc, dt)
            e = math.exp(-dt / tau)
            soc += i * dt / 3600
            vrc = i * r1 + (vrc - i * r1) * e
            t += dt
            v = ocv(soc) + i * r0 + vrc
            reason = hit(soc, v, i)
            if reason is None and t >= t0 + tlim - 1e-9: reason = 'pause' if pause else 'time'
            if reason is None and t - t0 > 60 * 86400 and tlim == math.inf: reason = 'stuck'
        execs.append({'step': pc, 'dur': t - t0, 'reason': reason, 'socEnd': soc})
        if reason in ('no-limit', 'invalid', 'safety-upper', 'safety-lower', 'safety-current', 'runaway', 'stuck'):
            stopped = reason; break
        pc += 1
    return {'execs': execs, 'stopped': stopped, 'duration': t}

if __name__ == '__main__':
    data = json.load(open(sys.argv[1]))
    CHEM = data['chem']
    out = []
    for c in data['cases']:
        out.append(run(c['p'], c['cell'], c.get('ignoreSafety', False)))
    json.dump(out, open(sys.argv[2], 'w'))
