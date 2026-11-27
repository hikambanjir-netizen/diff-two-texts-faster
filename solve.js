// Fast drop-in for makefun-diff 1.0.0.
//
// Written from scratch in this session from the spec in the kit's RULES.txt:
// a text is cut into lines after every "\n" (a "\r" is part of its line, and
// a last line with no "\n" is a line too); two lines are equal only when
// they are the same code units, newline or its absence included. The edit
// script keeps the common prefix, then the common suffix of what is left,
// and between them runs Myers's greedy search from the first lines: on each
// diagonal the path reaching furthest into the old text wins, a deletion
// wins a tie over an insertion, no move goes past either text's end, no
// edge diagonal is pruned, and every run of lines equal in both is followed
// as far as it goes; the first path to reach both ends is the script. The
// patch is "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then
// per hunk "@ os ol ns nl" and one line per line it covers ("=" kept,
// "-" deleted, "+" inserted); each change run lists deletions before
// insertions, shows up to 3 kept lines before and after it, and runs at
// most 6 kept lines apart share a hunk. A line ending its text with no
// newline is written with one and followed by a "%" line. Identical texts
// are the first line alone.
//
// Speed comes from three choices, none of which changes the answer:
//  - every distinct line is interned once to a small integer, so the whole
//    search compares integers instead of re-comparing line strings;
//  - the search runs on flat Int32Arrays with no per-line objects;
//  - the patch is rendered in one linear pass from a byte array of op
//    codes, with prefix counts precomputed once;
//  - on large middles the search is banded around the final diagonal by
//    an upper bound on the edit distance (a patience script's cost), which
//    halves the diagonals searched without changing any value it computes.

const NO_POINT = -1000000000;

// Split a text into lines, each line keeping its trailing "\n" when it has
// one. The empty text has no lines; "\n" has one, an empty line.
function splitLines(text) {
  const lines = [];
  const len = text.length;
  let start = 0;
  while (start < len) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) {
      lines.push(text.slice(start));
      break;
    }
    lines.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
  return lines;
}

// Replace each line by the integer id of its content, shared by both texts,
// so equality of lines is equality of integers.
function intern(oldLines, newLines) {
  const ids = new Map();
  const a = new Int32Array(oldLines.length);
  const b = new Int32Array(newLines.length);
  let next = 0;
  for (let i = 0; i < oldLines.length; i++) {
    const s = oldLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    a[i] = id;
  }
  for (let i = 0; i < newLines.length; i++) {
    const s = newLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    b[i] = id;
  }
  return [a, b, next];
}

// Myers's greedy search on the interned middle slices a[0..n), b[0..m).
// Returns the edit script as an array of op codes in order: 0 keep,
// 1 delete an old line, 2 insert a new line.
//
// When limit is a finite upper bound on the edit distance (a valid script's
// cost, so never below the true distance), only diagonals that a shortest
// path could still use are searched: at depth d a path on diagonal k can
// still reach the end only when |k - (n - m)| <= limit - d, because each
// remaining edit moves the diagonal by at most one. A diagonal inside the
// band reads only predecessors inside the band one depth earlier, so every
// value the banded search computes equals the unbanded search's, the first
// depth to reach both ends is the same, and the recovered path is the
// forward path. When limit is null the whole triangle is searched.
// Returns null when the band is exhausted without reaching both ends
// (only possible when limit was below the true distance).
function myersOps(a, b, n, m, limit) {
  const kFinal = n - m;
  const banded = limit !== null && limit !== undefined;
  // trace[d] holds, for every diagonal k of depth d, the furthest old-line
  // count reached on k after following its run of equal lines. Row d is
  // indexed by k + d; the two predecessors of (d, k) sit at (d - 1, k - 1)
  // and (d - 1, k + 1), i.e. at row d - 1 indices k + d - 2 and k + d.
  const trace = [];
  let vPrev = null;
  let foundD = -1;
  const dMax = banded ? limit : n + m;

  for (let d = 0; d <= dMax; d++) {
    const v = new Int32Array(2 * d + 1);
    let kLo = -d;
    let kHi = d;
    if (banded) {
      const reach = limit - d;
      if (kFinal - reach > kLo) kLo = kFinal - reach;
      if (kFinal + reach < kHi) kHi = kFinal + reach;
      if (kLo > kHi) return null;
    }
    // k steps by 2 from -d, so align the band's start to that parity.
    if (((kLo + d) & 1) !== 0) kLo++;
    for (let k = kLo, idx = kLo + d; k <= kHi; k += 2, idx += 2) {
      let x;
      if (d === 0) {
        x = 0;
      } else {
        // Deletion: one old line past the furthest (d-1)-point on k - 1.
        let xDel = NO_POINT;
        let delOk = false;
        if (k > -d) {
          const pv = vPrev[idx - 2];
          if (pv >= 0) {
            xDel = pv + 1;
            delOk = xDel <= n;
          }
        }
        // Insertion: one new line past the furthest (d-1)-point on k + 1.
        let xIns = NO_POINT;
        let insOk = false;
        if (k < d) {
          const pv = vPrev[idx];
          if (pv >= 0) {
            xIns = pv;
            insOk = xIns - k <= m;
          }
        }
        if (delOk && insOk) {
          // Deletion wins the tie.
          x = xDel >= xIns ? xDel : xIns;
        } else if (delOk) {
          x = xDel;
        } else if (insOk) {
          x = xIns;
        } else {
          // No path of d edits reaches this diagonal.
          x = NO_POINT;
        }
      }
      if (x !== NO_POINT) {
        // Follow every run of lines equal in both as far as it goes.
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) {
          x++;
          y++;
        }
      }
      v[idx] = x;
      if (x === n && x - k === m) {
        foundD = d;
        trace.push(v);
        break;
      }
    }
    if (foundD >= 0) break;
    trace.push(v);
    vPrev = v;
  }
  if (foundD < 0) return null;

  // Walk the trace back from (n, m), re-deciding each step exactly as the
  // forward search did, so the recovered path is the forward path.
  const rev = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const prev = trace[d - 1];
    const dm1 = d - 1;
    const k = x - y;
    // Deletion candidate: from diagonal k - 1.
    let pxDel = 0;
    let pyDel = 0;
    let delOk = false;
    let xDel = NO_POINT;
    const iDel = k - 1 + dm1;
    if (iDel >= 0 && iDel < prev.length) {
      const pv = prev[iDel];
      if (pv >= 0) {
        const xd = pv + 1;
        if (xd <= n) {
          xDel = xd;
          delOk = true;
          pxDel = xd;
          pyDel = xd - k;
        }
      }
    }
    // Insertion candidate: from diagonal k + 1.
    let pxIns = 0;
    let pyIns = 0;
    let insOk = false;
    let xIns = NO_POINT;
    const iIns = k + 1 + dm1;
    if (iIns >= 0 && iIns < prev.length) {
      const pv = prev[iIns];
      if (pv >= 0) {
        const yi = pv - k;
        if (yi <= m) {
          xIns = pv;
          insOk = true;
          pxIns = pv;
          pyIns = yi;
        }
      }
    }
    if (delOk && (!insOk || xDel >= xIns)) {
      // The kept run from (pxDel, pyDel) to (x, y), then one deletion.
      const keeps = x - pxDel;
      for (let i = 0; i < keeps; i++) rev.push(0);
      rev.push(1);
      x = pxDel - 1;
      y = pyDel;
    } else if (insOk) {
      // The kept run from (pxIns, pyIns) to (x, y), then one insertion.
      const keeps = x - pxIns;
      for (let i = 0; i < keeps; i++) rev.push(0);
      rev.push(2);
      x = pxIns;
      y = pyIns - 1;
    } else {
      throw new Error('myers backtrack: no predecessor');
    }
  }
  // The opening run of equal lines, from (0, 0) to the depth-0 point.
  for (let i = 0; i < x; i++) rev.push(0);
  rev.reverse();
  return rev;
}

// Forward-only Myers distance on interned slices, for the tiny gaps the
// patience pass leaves: no trace, just the previous row. Ties do not matter
// for a distance, but the same deletion-wins rule is used as the search.
// bufs holds two reusable rows, each at least 2*(n+m)+1 long.
function myersDist(a, b, n, m, bufs) {
  if (n === 0) return m;
  if (m === 0) return n;
  let prev = bufs.r0;
  let cur = bufs.r1;
  let x = 0;
  while (x < n && x < m && a[x] === b[x]) x++;
  prev[0] = x;
  if (x === n && x === m) return 0;
  for (let d = 1; d <= n + m; d++) {
    for (let k = -d, idx = 0; k <= d; k += 2, idx += 2) {
      let best = -1;
      if (k > -d) {
        const pv = prev[idx - 2];
        if (pv >= 0) {
          const xd = pv + 1;
          if (xd <= n) best = xd;
        }
      }
      if (k < d) {
        const pv = prev[idx];
        if (pv >= 0) {
          const xi = pv;
          if (xi - k <= m && xi > best) best = xi;
        }
      }
      if (best < 0) {
        cur[idx] = -1;
        continue;
      }
      let y = best - k;
      while (best < n && y < m && a[best] === b[y]) {
        best++;
        y++;
      }
      cur[idx] = best;
      if (best === n && y === m) return d;
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return n + m;
}

// An upper bound on the edit distance between interned slices a[0..n),
// b[0..m): the cost of the patience script. Lines occurring exactly once in
// each slice, taken in increasing order on both sides (their longest
// increasing subsequence), are kept as anchors; the gaps between consecutive
// anchors are solved exactly, and the anchors plus the gap scripts form a
// valid edit script, so the total is never below the true distance. Returns
// null when there is nothing to bound (both slices empty).
function patienceUpperBound(a, b, n, m, distinct) {
  if (n === 0 && m === 0) return 0;
  const cA = new Int32Array(distinct);
  const cB = new Int32Array(distinct);
  for (let i = 0; i < n; i++) cA[a[i]]++;
  for (let j = 0; j < m; j++) cB[b[j]]++;
  const posB = new Int32Array(distinct).fill(-1);
  for (let j = 0; j < m; j++) if (cB[b[j]] === 1) posB[b[j]] = j;
  // Longest increasing subsequence of the unique lines' B positions, in A
  // order, with parent pointers to recover the anchors.
  const parent = new Int32Array(n).fill(-1);
  const tails = [];
  for (let i = 0; i < n; i++) {
    const id = a[i];
    if (cA[id] !== 1 || posB[id] < 0) continue;
    const v = posB[id];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (posB[a[tails[mid]]] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) parent[i] = tails[lo - 1];
    if (lo === tails.length) tails.push(i);
    else tails[lo] = i;
  }
  const anchors = [];
  let cur = tails.length ? tails[tails.length - 1] : -1;
  while (cur >= 0) {
    anchors.push(cur);
    cur = parent[cur];
  }
  anchors.reverse();
  // Gap sizes first, so the reusable distance rows can be sized once.
  const gaps = [];
  let maxGap = 0;
  let pa = 0;
  let pb = 0;
  for (let t = 0; t <= anchors.length; t++) {
    const ai = t < anchors.length ? anchors[t] : n;
    const bi = t < anchors.length ? posB[a[anchors[t]]] : m;
    const gn = ai - pa;
    const gm = bi - pb;
    if (gn > 0 || gm > 0) {
      gaps.push([pa, pb, gn, gm]);
      if (gn + gm > maxGap) maxGap = gn + gm;
    }
    pa = ai + 1;
    pb = bi + 1;
  }
  const bufs = {
    r0: new Int32Array(2 * maxGap + 1),
    r1: new Int32Array(2 * maxGap + 1),
  };
  let total = 0;
  for (const g of gaps) {
    total += myersDist(a.subarray(g[0], g[0] + g[2]), b.subarray(g[1], g[1] + g[3]), g[2], g[3], bufs);
  }
  return total;
}

// Render the patch for one pair of texts from its op codes:
function buildPatch(oldLines, newLines, ops) {
  const N = oldLines.length;
  const M = newLines.length;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < ops.length; i++) {
    if (ops[i] === 1) deleted++;
    else if (ops[i] === 2) inserted++;
  }
  const header =
    'makefun-diff/1 old=' + N + ' new=' + M + ' hunks=';
  if (deleted === 0 && inserted === 0) {
    return header + '0 deleted=0 inserted=0\n';
  }

  // Change runs: maximal stretches of non-kept ops.
  const runs = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i] !== 0) {
      const s = i;
      while (i < ops.length && ops[i] !== 0) i++;
      runs.push([s, i]);
    } else {
      i++;
    }
  }
  // Within each run, deletions come before insertions.
  for (const run of runs) {
    let dels = 0;
    for (let j = run[0]; j < run[1]; j++) if (ops[j] === 1) dels++;
    for (let j = run[0]; j < run[0] + dels; j++) ops[j] = 1;
    for (let j = run[0] + dels; j < run[1]; j++) ops[j] = 2;
  }

  // Group runs into hunks: runs at most 6 kept lines apart share a hunk.
  const groups = [];
  let gStart = 0;
  for (let r = 1; r < runs.length; r++) {
    if (runs[r][0] - runs[r - 1][1] > 6) {
      groups.push([gStart, r]);
      gStart = r;
    }
  }
  groups.push([gStart, runs.length]);

  // Prefix counts, so every hunk header is a subtraction, not a scan.
  const oldPref = new Int32Array(ops.length + 1);
  const newPref = new Int32Array(ops.length + 1);
  for (let j = 0; j < ops.length; j++) {
    oldPref[j + 1] = oldPref[j] + (ops[j] !== 2 ? 1 : 0);
    newPref[j + 1] = newPref[j] + (ops[j] !== 1 ? 1 : 0);
  }

  const out = [];
  out.push(header + groups.length + ' deleted=' + deleted + ' inserted=' + inserted + '\n');
  for (const group of groups) {
    const firstRun = runs[group[0]];
    const lastRun = runs[group[1] - 1];
    // Up to 3 kept lines before the first run and after the last.
    let hStart = firstRun[0];
    let c = 0;
    while (hStart > 0 && c < 3 && ops[hStart - 1] === 0) {
      hStart--;
      c++;
    }
    let hEnd = lastRun[1];
    c = 0;
    while (hEnd < ops.length && c < 3 && ops[hEnd] === 0) {
      hEnd++;
      c++;
    }
    const os = 1 + oldPref[hStart];
    const ol = oldPref[hEnd] - oldPref[hStart];
    const ns = 1 + newPref[hStart];
    const nl = newPref[hEnd] - newPref[hStart];
    out.push('@ ' + os + ' ' + ol + ' ' + ns + ' ' + nl + '\n');
    let oi = oldPref[hStart];
    let ni = newPref[hStart];
    for (let j = hStart; j < hEnd; j++) {
      const op = ops[j];
      let line;
      let mark;
      if (op === 0) {
        line = oldLines[oi++];
        ni++;
        mark = '=';
      } else if (op === 1) {
        line = oldLines[oi++];
        mark = '-';
      } else {
        line = newLines[ni++];
        mark = '+';
      }
      if (line.charCodeAt(line.length - 1) === 10) {
        out.push(mark + line);
      } else {
        // A line ending its text with no newline: written with one,
        // followed by a "%" line.
        out.push(mark + line + '\n%\n');
      }
    }
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  const oldLines = splitLines(input.old);
  const newLines = splitLines(input.new);
  const ab = intern(oldLines, newLines);
  const a = ab[0];
  const b = ab[1];
  const N = a.length;
  const M = b.length;

  // Common prefix, then common suffix of the lines left.
  let p = 0;
  while (p < N && p < M && a[p] === b[p]) p++;
  let so = N;
  let sn = M;
  while (so > p && sn > p && a[so - 1] === b[sn - 1]) {
    so--;
    sn--;
  }

  const n2 = so - p;
  const m2 = sn - p;
  const midA = a.subarray(p, so);
  const midB = b.subarray(p, sn);
  let middle;
  if (n2 === 0) {
    middle = new Array(m2).fill(2);
  } else if (m2 === 0) {
    middle = new Array(n2).fill(1);
  } else if (n2 + m2 >= 10000) {
    // Band the search by a patience script's cost; fall back to the whole
    // triangle if the band ever fails to reach both ends.
    let limit = null;
    try {
      limit = patienceUpperBound(midA, midB, n2, m2, ab[2]);
    } catch (e) {
      limit = null;
    }
    middle = limit !== null ? myersOps(midA, midB, n2, m2, limit) : null;
    if (middle === null) middle = myersOps(midA, midB, n2, m2, null);
  } else {
    middle = myersOps(midA, midB, n2, m2, null);
  }
  const ops = new Uint8Array(p + middle.length + (N - so));
  for (let i = 0; i < middle.length; i++) ops[p + i] = middle[i];
  return buildPatch(oldLines, newLines, ops);
}
