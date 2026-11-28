#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Measure what a desktop app actually costs in memory.

RSS is the wrong number for a GPU-accelerated process: on this machine roughly
200 MB of it is shared, read-only Mesa/NVIDIA pages that every accelerated
process maps, so both sides of this comparison would be credited with the same
inflated figure. Private_Dirty is what a process alone costs the system; PSS is
its fair share of everything it touches. Both are reported, summed across the
whole process tree, because a browser-based app spreads itself over several
processes and only the total is meaningful.

Both apps are measured at steady state, not at startup. A GPU process that has
drawn two frames has not yet paid for the driver's command, staging and vertex
pools; those grow with the drawing workload and settle at a high-water mark
that is never returned. Sampling a freshly mapped window therefore flatters
whichever side draws less eagerly -- and mullion, being event-driven, draws
nothing at all until something happens. Each app is driven through the same
number of painted frames before its sample is taken.
"""

import os
import subprocess
import sys
import time


def children(pid, acc=None):
    if acc is None:
        acc = []
    acc.append(pid)
    try:
        with open(f"/proc/{pid}/task/{pid}/children") as f:
            for c in f.read().split():
                children(int(c), acc)
    except OSError:
        pass
    return acc


def rollup(pid):
    out = {"Rss": 0, "Pss": 0, "Private_Dirty": 0, "Pss_Anon": 0}
    try:
        with open(f"/proc/{pid}/smaps_rollup") as f:
            for line in f:
                key = line.split(":")[0]
                if key in out:
                    out[key] = int(line.split()[1])
    except OSError:
        return None
    return out


def comm(pid):
    try:
        with open(f"/proc/{pid}/comm") as f:
            return f.read().strip()
    except OSError:
        return "?"


def sample(root):
    total = {"Rss": 0, "Pss": 0, "Private_Dirty": 0, "Pss_Anon": 0}
    procs = []
    for pid in children(root):
        r = rollup(pid)
        if r is None:
            continue
        procs.append((pid, comm(pid), r))
        for k in total:
            total[k] += r[k]
    return total, procs


def run_once(cmd, settle, env=None):
    e = dict(os.environ)
    if env:
        e.update(env)
    p = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=e)
    best, best_procs = None, []
    deadline = time.time() + settle
    while time.time() < deadline:
        if p.poll() is not None:
            break
        total, procs = sample(p.pid)
        # Peak of the settling period: the honest steady-state ceiling.
        if best is None or total["Private_Dirty"] > best["Private_Dirty"]:
            best, best_procs = total, procs
        time.sleep(0.2)
    p.terminate()
    try:
        p.wait(timeout=5)
    except subprocess.TimeoutExpired:
        p.kill()
    return best, best_procs


def cpu_ticks(root):
    """Sum of user+system jiffies across the process tree."""
    total = 0
    for pid in children(root):
        try:
            with open(f"/proc/{pid}/stat") as f:
                parts = f.read().rsplit(") ", 1)[1].split()
            total += int(parts[11]) + int(parts[12])
        except (OSError, IndexError):
            pass
    return total


def idle_cpu(name, cmd, settle, window, env=None):
    """CPU burned while the window sits there with nobody touching it.

    A toolkit that re-renders at 60 Hz over a static screen gives away most of
    the efficiency it claims, so this is measured rather than asserted."""
    e = dict(os.environ)
    if env:
        e.update(env)
    p = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=e)
    time.sleep(settle)
    before = cpu_ticks(p.pid)
    time.sleep(window)
    after = cpu_ticks(p.pid)
    p.terminate()
    try:
        p.wait(timeout=5)
    except subprocess.TimeoutExpired:
        p.kill()
    hz = os.sysconf("SC_CLK_TCK")
    seconds = (after - before) / hz
    print(f"  {name:<9} {seconds / window * 100:6.2f}% of one core over {window:.0f}s idle")
    return seconds / window * 100


def bench(name, cmd, runs, settle, env=None):
    results = []
    procs = []
    # The first run of a freshly built binary pays a one-off GPU shader-cache
    # compile worth tens of MB. It is discarded rather than quietly averaged in.
    for i in range(runs + 1):
        total, p = run_once(cmd, settle, env)
        if total is None:
            print(f"{name}: failed to start", file=sys.stderr)
            return None
        if i > 0:
            results.append(total)
            procs = p
    med = sorted(results, key=lambda r: r["Private_Dirty"])[len(results) // 2]
    print(f"\n=== {name}")
    print(f"  processes      {len(procs)}")
    print(f"  private_dirty  {med['Private_Dirty'] / 1024:8.1f} MiB")
    print(f"  pss            {med['Pss'] / 1024:8.1f} MiB")
    print(f"  pss_anon       {med['Pss_Anon'] / 1024:8.1f} MiB")
    print(f"  rss (inflated) {med['Rss'] / 1024:8.1f} MiB")
    for pid, c, r in sorted(procs, key=lambda x: -x[2]["Private_Dirty"]):
        print(f"    {c:<24} private {r['Private_Dirty'] / 1024:7.1f} MiB  pss {r['Pss'] / 1024:7.1f} MiB")
    return med


def startup_ms(cmd, runs, env=None):
    """Wall time from exec to the first painted frame, median of `runs`."""
    e = dict(os.environ)
    if env:
        e.update(env)
    times = []
    for i in range(runs + 1):
        t0 = time.time()
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       env=e, timeout=120)
        if i > 0:                       # discard the cold run
            times.append((time.time() - t0) * 1000)
    return sorted(times)[len(times) // 2]


def dir_bytes(path):
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            fp = os.path.join(root, f)
            if os.path.isfile(fp) and not os.path.islink(fp):
                total += os.path.getsize(fp)
    return total


if __name__ == "__main__":
    runs = int(os.environ.get("BENCH_RUNS", "3"))
    settle = float(os.environ.get("BENCH_SETTLE", "10"))
    # Frames each app is driven through before sampling. 600 is well past the
    # point where the driver's pools stop growing on this machine.
    frames = int(os.environ.get("BENCH_FRAMES", "600"))
    # mullion's scripted input driver: one painted frame per action.
    mullion_drive = "|".join("wheel:%d" % (3 if i % 2 else -3) for i in range(frames))
    mullion_env = {"MULLION_DRIVE": mullion_drive}
    electron_env = {"BENCH_EXERCISE_FRAMES": str(frames)}
    here = os.path.dirname(os.path.abspath(__file__))
    repo = os.path.dirname(here)

    floor = bench("bare SDL window, drawn once (cost of merely having a window)",
                  [os.path.join(repo, "out/floor")], 2, 5)
    # The honest floor for anything that redraws: same bare SDL, no toolkit, but
    # a real per-frame workload of blended rects, clip changes and texture blits.
    busy = bench("bare SDL window, drawing continuously (no toolkit above it)",
                 [os.path.join(repo, "out/floor-busy")], 2, settle)
    mullion = bench("mullion — tasks app", [os.path.join(repo, "out/tasks")],
                    runs, settle, mullion_env)
    electron = bench("electron — same tasks app",
                     ["/usr/lib/electron43/electron", os.path.join(here, "electron-tasks")],
                     runs, settle, electron_env)

    if mullion and electron:
        print("\n=== verdict")
        for key, label in (("Private_Dirty", "private"), ("Pss", "pss")):
            m, e = mullion[key] / 1024, electron[key] / 1024
            print(f"  {label:<8} mullion {m:7.1f} MiB   electron {e:7.1f} MiB   "
                  f"{e / m:5.1f}x  (saves {e - m:7.1f} MiB)")
        if floor:
            over = (mullion["Private_Dirty"] - floor["Private_Dirty"]) / 1024
            print(f"  mullion costs {over:7.1f} MiB above a bare window that never redraws")
        if busy:
            over = (mullion["Private_Dirty"] - busy["Private_Dirty"]) / 1024
            print(f"  mullion costs {over:7.1f} MiB above bare SDL doing comparable drawing")
            print("           (the second number is the toolkit's own cost; the gap between")
            print("            them is what the GPU driver charges anything that draws)")

    print("\n=== startup (exec to first painted frame, median)")
    m_ms = startup_ms([os.path.join(repo, "out/tasks")], 3,
                      {"SDL_VIDEODRIVER": "offscreen", "MULLION_EXIT_AFTER": "1"})
    e_ms = startup_ms(["/usr/lib/electron43/electron", os.path.join(here, "electron-tasks")], 3,
                      {"BENCH_EXIT_ON_PAINT": "1"})
    print(f"  mullion  {m_ms:7.0f} ms")
    print(f"  electron {e_ms:7.0f} ms   ({e_ms / m_ms:.1f}x slower)")

    print("\n=== idle cost (window open, nobody touching it)")
    # 20 s, not 5: at a five-second window the numbers are jiffy noise and the
    # two sides swap places between runs.
    idle_cpu("mullion", [os.path.join(repo, "out/tasks")], 3, 20)
    idle_cpu("electron", ["/usr/lib/electron43/electron", os.path.join(here, "electron-tasks")], 5, 20)

    print("\n=== on disk (what has to be shipped)")
    m_size = os.path.getsize(os.path.join(repo, "out/tasks"))
    e_size = dir_bytes(here + "/electron-tasks") + dir_bytes("/usr/lib/electron43")
    print(f"  mullion  {m_size / 1048576:7.1f} MiB  (one static binary)")
    print(f"  electron {e_size / 1048576:7.1f} MiB  (app + electron runtime, "
          f"{e_size / m_size:.0f}x)")
