#!/usr/bin/env python3
"""Compare transcripts of the same recording from different engines (no ground truth: this shows how much they agree
and where they differ). Usage: compare.py <label>=<file> ... ; files hold '[hh:mm:ss] text' lines."""
import re, sys, difflib, collections

def load(path):
    lines = []
    for ln in open(path, encoding='utf-8', errors='replace'):
        m = re.match(r'\[(\d+):(\d+):(\d+)\]\s*(.*)', ln.strip())
        if m:
            t = int(m[1]) * 3600 + int(m[2]) * 60 + int(m[3]); lines.append((t, m[4]))
    return lines

def words(lines):
    out = []
    for t, s in lines:
        for w in re.findall(r"[A-Za-z0-9][A-Za-z0-9'’\-&/.]*", s):
            out.append((w.lower().strip(".'’-"), t))
    return [(w, t) for w, t in out if w]

eng = {}
for a in sys.argv[1:]:
    k, p = a.split('=', 1); eng[k] = load(p)
W = {k: words(v) for k, v in eng.items()}
print('ENGINE      lines  words  words/min  longest-gap(s)')
for k, v in eng.items():
    ts = [t for t, _ in v]; gap = max([b - a for a, b in zip(ts, ts[1:])] or [0]); span = max(ts) / 60 if ts else 1
    print(f'{k:<10} {len(v):6d} {len(W[k]):6d} {len(W[k]) / span:9.0f} {gap:10d}')

def sim(a, b):
    sm = difflib.SequenceMatcher(None, [w for w, _ in W[a]], [w for w, _ in W[b]], autojunk=False)
    return sm
print('\nAGREEMENT (share of words that line up between two engines; 100% = identical)')
keys = list(eng)
for i in range(len(keys)):
    for j in range(i + 1, len(keys)):
        a, b = keys[i], keys[j]; sm = sim(a, b); same = sum(m.size for m in sm.get_matching_blocks())
        print(f'  {a} vs {b}: {100 * same / max(len(W[a]), len(W[b])):.1f}%')

# terms that look like names / acronyms / numbers, and which engine produced them
def terms(k):
    c = collections.Counter()
    for t, s in eng[k]:
        for w in re.findall(r"\b(?:[A-Z]{2,}[A-Za-z0-9]*|[A-Z][a-z]+[A-Z][A-Za-z]*|\d[\d,.]*[kKmM%]?)\b", s): c[w] += 1
    return c
T = {k: terms(k) for k in keys}
allt = set().union(*[set(t) for t in T.values()])
print('\nACRONYMS / NAMES / NUMBERS each engine wrote (counts) where engines differ most')
rows = sorted(allt, key=lambda w: -(max(T[k][w] for k in keys) - min(T[k][w] for k in keys)))
print('  term'.ljust(22) + ''.join(k.rjust(10) for k in keys))
for w in rows[:25]: print('  ' + w.ljust(20) + ''.join(str(T[k][w]).rjust(10) for k in keys))
