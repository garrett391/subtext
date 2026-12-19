/**
 * One slice of the all-pairs neighbour search, run in a worker thread.
 *
 * Every row in [start, end) is compared with every row in the corpus, and the
 * best `candidates` matches are kept. The vectors are unit length, so the dot
 * product is the cosine. Rows are taken a block at a time and columns streamed
 * past the block, which keeps the block in cache and the arithmetic busy.
 */
import { parentPort, workerData } from 'node:worker_threads';

const { buffer, rows: N, dims: D, start, end, candidates: M } = workerData;
const X = new Float32Array(buffer);
const BLOCK = 256; // rows held while the corpus streams past
const TILE = 1024; // columns streamed past one block before moving on
const LANES = 8; // rows computed together per column

const count = end - start;
const topIdx = new Int32Array(count * M).fill(-1);
const topSim = new Float32Array(count * M).fill(-Infinity);
const minVal = new Float32Array(count).fill(-Infinity);
const minPos = new Int32Array(count);

function offer(local, j, s) {
  const base = local * M;
  const at = minPos[local];
  topIdx[base + at] = j;
  topSim[base + at] = s;
  let lowest = Infinity;
  let pos = 0;
  for (let m = 0; m < M; m++) {
    const v = topSim[base + m];
    if (v < lowest) {
      lowest = v;
      pos = m;
    }
  }
  minVal[local] = lowest;
  minPos[local] = pos;
}

let lastReport = Date.now();
for (let blockStart = start; blockStart < end; blockStart += BLOCK) {
  const blockEnd = Math.min(end, blockStart + BLOCK);
  for (let tileStart = 0; tileStart < N; tileStart += TILE) {
    const tileEnd = Math.min(N, tileStart + TILE);
    for (let r0 = blockStart; r0 < blockEnd; r0 += LANES) {
      const lanes = Math.min(LANES, blockEnd - r0);
      // Short lanes repeat the last real row so the inner loop has no branches;
      // their results are ignored below.
      const o = [];
      for (let l = 0; l < LANES; l++) o.push((r0 + Math.min(l, lanes - 1)) * D);
      const [o0, o1, o2, o3, o4, o5, o6, o7] = o;
      for (let j = tileStart; j < tileEnd; j++) {
        const oj = j * D;
        let a0 = 0, a1 = 0, a2 = 0, a3 = 0, a4 = 0, a5 = 0, a6 = 0, a7 = 0;
        for (let k = 0; k < D; k++) {
          const x = X[oj + k];
          a0 += X[o0 + k] * x;
          a1 += X[o1 + k] * x;
          a2 += X[o2 + k] * x;
          a3 += X[o3 + k] * x;
          a4 += X[o4 + k] * x;
          a5 += X[o5 + k] * x;
          a6 += X[o6 + k] * x;
          a7 += X[o7 + k] * x;
        }
        // Spelled out rather than looped so nothing is allocated per pair.
        const l0 = r0 - start;
        if (j !== r0 && a0 > minVal[l0]) offer(l0, j, a0);
        if (lanes > 1 && j !== r0 + 1 && a1 > minVal[l0 + 1]) offer(l0 + 1, j, a1);
        if (lanes > 2 && j !== r0 + 2 && a2 > minVal[l0 + 2]) offer(l0 + 2, j, a2);
        if (lanes > 3 && j !== r0 + 3 && a3 > minVal[l0 + 3]) offer(l0 + 3, j, a3);
        if (lanes > 4 && j !== r0 + 4 && a4 > minVal[l0 + 4]) offer(l0 + 4, j, a4);
        if (lanes > 5 && j !== r0 + 5 && a5 > minVal[l0 + 5]) offer(l0 + 5, j, a5);
        if (lanes > 6 && j !== r0 + 6 && a6 > minVal[l0 + 6]) offer(l0 + 6, j, a6);
        if (lanes > 7 && j !== r0 + 7 && a7 > minVal[l0 + 7]) offer(l0 + 7, j, a7);
      }
    }
  }
  if (Date.now() - lastReport > 1000 || blockEnd === end) {
    lastReport = Date.now();
    parentPort.postMessage({ type: 'progress', done: blockEnd - start });
  }
}

parentPort.postMessage({ type: 'done', topIdx, topSim }, [topIdx.buffer, topSim.buffer]);
