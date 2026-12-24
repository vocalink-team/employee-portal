/*
 * VOCALINK BPM CHECK - 解析ロジック
 * ブラウザ(window.BpmAnalysis)とNode.js(require)の両方で動く。画面(DOM)と通信には触れない。
 *
 * BPM: 音の立ち上がりの強さ → 自己相関 → 候補の採点
 * キー: 周波数ごとの山 → 12音の強さ(クロマ) → Krumhansl-Schmucklerのキープロファイルとの相関
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BpmAnalysis = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SETTINGS = {
    minBpm: 40,
    maxBpm: 220,
    rate: 11025,          // 解析用に落とすサンプリングレート(Hz)
    onsetSize: 512,
    onsetHop: 128,        // 約11.6ミリ秒ごとに立ち上がりを見る
    chromaSize: 8192,
    chromaHop: 4096,
    chromaLow: 60,        // キー判定に使う周波数の範囲(Hz)
    chromaHigh: 2000,
    centerBpm: 120,       // 迷ったときに優先するテンポ
    priorWidth: 1.15,     // その優先の弱さ(オクターブ)。大きいほど優先しない
    minSeconds: 4,        // これより短い音は解析しない
    longSeconds: 600,     // これより長い曲では冒頭60秒をすすめる
    sliceMs: 12           // この時間ごとに画面へ処理を返す
  };

  class AnalysisError extends Error {}

  /* ---------- 分割処理とキャンセル ---------- */

  const nextTask = typeof setImmediate === 'function'
    ? () => new Promise((resolve) => setImmediate(resolve))
    : (() => {
      // setTimeoutは連続すると遅くなるため、MessageChannelで順番を譲る
      const channel = new MessageChannel(), waiting = [];
      channel.port1.onmessage = () => waiting.shift()();
      return () => new Promise((resolve) => { waiting.push(resolve); channel.port2.postMessage(0); });
    })();

  function createPacer({ signal, onProgress } = {}) {
    let last = Date.now();
    const check = () => {
      if (!signal || !signal.aborted) return;
      const e = new Error('解析をキャンセルしました');
      e.name = 'AbortError';
      throw e;
    };
    check();
    return async (progress) => {
      if (Date.now() - last < SETTINGS.sliceMs) return;
      if (onProgress) onProgress(Math.min(1, progress));
      await nextTask();
      check();
      last = Date.now();
    };
  }

  /* ---------- 信号処理の部品 ---------- */

  /** 2のべき乗の長さのFFT。reとimを直接書き換える */
  function createFft(size) {
    const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2), rev = new Uint32Array(size);
    for (let i = 0; i < size / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / size); sin[i] = Math.sin(2 * Math.PI * i / size); }
    for (let i = 1, j = 0; i < size; i++) {
      let bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      rev[i] = j;
    }
    return (re, im) => {
      for (let i = 0; i < size; i++) {
        const j = rev[i];
        if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
      }
      for (let len = 2; len <= size; len <<= 1) {
        const half = len >> 1, step = size / len;
        for (let i = 0; i < size; i += len) {
          for (let k = 0; k < half; k++) {
            const a = i + k, b = a + half, c = cos[k * step], s = sin[k * step];
            const xr = re[b] * c + im[b] * s, xi = im[b] * c - re[b] * s;
            re[b] = re[a] - xr; im[b] = im[a] - xi;
            re[a] += xr; im[a] += xi;
          }
        }
      }
    };
  }

  const hann = (size) => Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));

  /** 左右を1つにまとめる。左右が逆位相で打ち消し合う音源では左だけを使う */
  function mixToMono(channels) {
    if (channels.length === 1) return channels[0];
    const [l, r] = channels, n = l.length, out = new Float32Array(n);
    let mid = 0, side = 0;
    for (let i = 0; i < n; i++) {
      const m = (l[i] + r[i]) / 2, s = (l[i] - r[i]) / 2;
      out[i] = m; mid += m * m; side += s * s;
    }
    return mid < side * 0.02 ? l.slice() : out;
  }

  /** 折り返し雑音を防ぐフィルターをかけながら、サンプリングレートを落とす */
  async function downsample(samples, from, to, pace) {
    if (from <= to) return { samples, rate: from };
    const ratio = from / to, PHASES = 64, half = Math.ceil(8 * ratio), taps = half * 2, cutoff = 0.9 / ratio;
    const table = [];
    for (let p = 0; p < PHASES; p++) {
      const row = new Float64Array(taps);
      let sum = 0;
      for (let i = 0; i < taps; i++) {
        const x = i - half + 1 - p / PHASES, a = Math.PI * x * cutoff;
        row[i] = (a === 0 ? 1 : Math.sin(a) / a) * (Math.abs(x) >= half ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * x / half));
        sum += row[i];
      }
      for (let i = 0; i < taps; i++) row[i] /= sum;
      table.push(row);
    }
    const n = Math.floor(samples.length / ratio), out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const pos = i * ratio, base = Math.floor(pos), row = table[Math.floor((pos - base) * PHASES)];
      const first = base - half + 1, a = Math.max(0, -first), b = Math.min(taps, samples.length - first);
      let sum = 0;
      for (let k = a; k < b; k++) sum += samples[first + k] * row[k];
      out[i] = sum;
      if ((i & 4095) === 0) await pace(i / n);
    }
    return { samples: out, rate: to };
  }

  /* ---------- BPM ---------- */

  /** 音の立ち上がりの強さを時系列で返す */
  async function onsetEnvelope(samples, rate, pace) {
    const { onsetSize: size, onsetHop: hop } = SETTINGS, fft = createFft(size), win = hann(size);
    // 低い音から高い音までを、およそ等しい音程幅の帯に分ける
    const BANDS = 24, edges = [];
    for (let b = 0; b <= BANDS; b++) edges.push(Math.max(b + 1, Math.round(40 * Math.pow(5000 / 40, b / BANDS) * size / rate)));
    const count = Math.max(0, Math.floor((samples.length - size) / hop) + 1), flux = new Float32Array(count);
    const re = new Float64Array(size), im = new Float64Array(size);
    let before = new Float64Array(BANDS), now = new Float64Array(BANDS);
    for (let f = 0; f < count; f++) {
      const at = f * hop;
      for (let i = 0; i < size; i++) { re[i] = samples[at + i] * win[i]; im[i] = 0; }
      fft(re, im);
      let sum = 0;
      for (let b = 0; b < BANDS; b++) {
        const lo = edges[b], hi = Math.min(size / 2, Math.max(lo + 1, edges[b + 1]));
        let e = 0;
        for (let k = lo; k < hi; k++) e += Math.hypot(re[k], im[k]);
        now[b] = Math.log1p(10 * e / (hi - lo));
        if (f && now[b] > before[b]) sum += now[b] - before[b];
      }
      flux[f] = sum;
      [before, now] = [now, before];
      if ((f & 63) === 0) await pace(f / count);
    }
    return { envelope: cleanEnvelope(flux, rate / hop), fps: rate / hop };
  }

  /** 前後約1秒の平均を引いて山だけを残し、軽くならす */
  function cleanEnvelope(flux, fps) {
    const n = flux.length, w = Math.round(fps / 2), sums = new Float64Array(n + 1), peaks = new Float32Array(n), out = new Float32Array(n);
    for (let i = 0; i < n; i++) sums[i + 1] = sums[i] + flux[i];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - w), b = Math.min(n, i + w + 1);
      peaks[i] = Math.max(0, flux[i] - (sums[b] - sums[a]) / (b - a));
    }
    const kernel = [0.06, 0.24, 0.4, 0.24, 0.06];
    for (let i = 0; i < n; i++) for (let k = -2; k <= 2; k++) out[i] += (peaks[i + k] || 0) * kernel[k + 2];
    return out;
  }

  async function autocorrelation(x, maxLag, pace) {
    const n = x.length, out = new Float64Array(maxLag + 1);
    let mean = 0;
    for (let i = 0; i < n; i++) mean += x[i] / n;
    const y = Float32Array.from(x, (v) => v - mean);
    for (let lag = 0; lag <= maxLag; lag++) {
      let sum = 0;
      for (let i = 0; i < n - lag; i++) sum += y[i] * y[i + lag];
      out[lag] = sum / (n - lag);
      if ((lag & 7) === 0) await pace(lag / maxLag);
    }
    const zero = out[0];
    if (zero > 0) for (let i = 0; i <= maxLag; i++) out[i] /= zero;
    return out;
  }

  /** 立ち上がりの時系列からテンポの候補を選ぶ */
  async function estimateBpm(envelope, fps, pace) {
    const none = { bpm: null, candidates: [], half: null, double: null, level: 'none' };
    const maxLag = Math.min(Math.floor(envelope.length * 0.6), Math.ceil(12 * fps));
    if (maxLag < 60 * fps / SETTINGS.minBpm) return none;
    const acf = await autocorrelation(envelope, maxLag, pace);
    if (!(acf[0] > 0)) return none;

    const at = (lag) => {
      if (lag >= maxLag) return 0;
      const i = Math.floor(lag), t = lag - i;
      return Math.max(0, acf[i] * (1 - t) + acf[i + 1] * t);
    };
    // 1拍、2拍、3拍…とずらしたときに、どれだけ重なるか
    const comb = (bpm, beats, weight) => {
      const period = 60 * fps / bpm;
      let sum = 0, total = 0;
      for (let k = 1; k <= beats && k * period < maxLag; k++) { sum += at(k * period) * weight(k); total += weight(k); }
      return total ? sum / total : 0;
    };
    const support = (bpm) => {
      const period = 60 * fps / bpm, one = at(period);
      return one ? Math.sqrt(one * comb(bpm, 4, (k) => 1 / k)) : 0;
    };
    const score = (bpm) => {
      const period = 60 * fps / bpm, one = at(period);
      if (!one) return 0;
      // 拍の1/2や1/3でも同じくらい重なるなら、拍を粗く数えすぎている
      const finer = Math.min(1, Math.max(at(period / 2), at(period / 3)) / one);
      const far = Math.log2(bpm / SETTINGS.centerBpm) / SETTINGS.priorWidth;
      return support(bpm) * (1 - 0.4 * finer) * Math.exp(-0.5 * far * far);
    };

    const grid = [];
    for (let bpm = SETTINGS.minBpm; bpm <= SETTINGS.maxBpm; bpm *= 1.0025) grid.push({ bpm, score: score(bpm) });
    const refine = (bpm) => {
      // 遠くの拍まで使うほど細かく決まるので、範囲を狭めながら拍数を増やす
      for (const [beats, width] of [[4, 0.015], [8, 0.006], [16, 0.003], [32, 0.0015]]) {
        let best = bpm, top = -1;
        for (let s = -20; s <= 20; s++) {
          const b = bpm * (1 + width * s / 20), v = comb(b, beats, () => 1);
          if (v > top) { top = v; best = b; }
        }
        bpm = best;
      }
      return Math.min(SETTINGS.maxBpm, Math.max(SETTINGS.minBpm, bpm));
    };

    const found = [];
    grid.map((g, i) => ({ ...g, i }))
      .filter(({ score: s, i }) => s > 0 && s >= (grid[i - 1]?.score ?? 0) && s >= (grid[i + 1]?.score ?? 0))
      .sort((a, b) => b.score - a.score)
      .forEach((g) => {
        if (found.length >= 3) return;
        const bpm = refine(g.bpm);
        if (found.every((f) => Math.abs(f.bpm / bpm - 1) > 0.04)) found.push({ bpm, score: g.score });
      });
    // 拍のない音でも偶然の重なりは出る。短い音ほど偶然が大きい
    const floor = Math.max(0.08, 3 * Math.sqrt(4 / envelope.length));
    if (!found.length || support(found[0].bpm) < floor) return none;

    const total = found.reduce((s, f) => s + f.score, 0), round = (b) => Math.round(b * 10) / 10;
    const candidates = found.map((f) => ({ bpm: round(f.bpm), share: Math.round(100 * f.score / total) }));
    const clear = support(found[0].bpm), margin = found[1] ? found[1].score / found[0].score : 0;
    const top = found[0].bpm;
    const related = (bpm) => ({ bpm: round(bpm), inRange: bpm >= SETTINGS.minBpm && bpm <= SETTINGS.maxBpm });
    return {
      bpm: candidates[0].bpm, candidates, half: related(top / 2), double: related(top * 2),
      level: clear > 0.35 && margin < 0.75 ? 'high' : clear > 0.18 && margin < 0.92 ? 'mid' : 'low'
    };
  }

  /** 解析範囲の先頭から最初の拍までの秒数。メトロノームを曲に合わせるために使う */
  function estimatePhase(envelope, fps, bpm) {
    const period = 60 * fps / bpm, end = Math.min(envelope.length, Math.round(30 * fps)), steps = Math.max(8, Math.round(period));
    let best = 0, top = -1;
    for (let s = 0; s < steps; s++) {
      const offset = period * s / steps;
      let sum = 0;
      for (let p = offset; p < end; p += period) sum += envelope[Math.round(p)] || 0;
      if (sum > top) { top = sum; best = offset; }
    }
    // 窓の途中で立ち上がりを捉えるため、窓の半分強を足す
    return ((best / fps + SETTINGS.onsetSize * 0.6 / SETTINGS.rate) % (60 / bpm));
  }

  /* ---------- キー ---------- */

  // Krumhansl & Kessler(1982)のキープロファイル
  const PROFILES = {
    major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    minor: [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
  };
  const TONICS = {
    major: ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F#', 'G', 'A♭', 'A', 'B♭', 'B'],
    minor: ['C', 'C#', 'D', 'E♭', 'E', 'F', 'F#', 'G', 'G#', 'A', 'B♭', 'B']
  };
  const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
  const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const mod12 = (n) => ((n % 12) + 12) % 12;

  function correlation(a, b) {
    const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
    let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y; }
    return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
  }

  /** 12音それぞれの強さ(Cから半音順、最大1)と、A=440Hzからのずれを返す */
  async function chromagram(samples, rate, pace) {
    const { chromaSize: size, chromaHop: hop, chromaLow: low, chromaHigh: high } = SETTINGS;
    const fft = createFft(size), win = hann(size), re = new Float64Array(size), im = new Float64Array(size), mag = new Float64Array(size / 2);
    const fine = new Float64Array(120); // 1オクターブを10セントごとに分ける
    const from = Math.ceil(low * size / rate), to = Math.min(size / 2 - 2, Math.floor(high * size / rate));
    const count = Math.max(1, Math.floor((samples.length - size) / hop) + 1);
    for (let f = 0; f < count; f++) {
      const at = f * hop;
      let energy = 0;
      for (let i = 0; i < size; i++) { const v = samples[at + i] || 0; re[i] = v * win[i]; im[i] = 0; energy += v * v; }
      if (energy / size > 1e-7) { // 無音は数えない
        fft(re, im);
        let max = 0;
        for (let k = from - 1; k <= to + 1; k++) { mag[k] = Math.hypot(re[k], im[k]); if (mag[k] > max) max = mag[k]; }
        const peaks = [];
        let sum = 0;
        for (let k = from; k <= to; k++) {
          if (mag[k] < max * 0.02 || mag[k] <= mag[k - 1] || mag[k] < mag[k + 1]) continue;
          const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(mag[k]), c = Math.log(mag[k + 1] + 1e-12);
          const freq = (k + 0.5 * (a - c) / (a - 2 * b + c || -1)) * rate / size, weight = Math.sqrt(mag[k]);
          peaks.push([12 * Math.log2(freq / 440) + 69, weight]);
          sum += weight;
        }
        // 山が多すぎるところは雑音や打楽器とみなし、軽く扱う
        const trust = Math.min(1, 40 / peaks.length);
        for (const [pitch, weight] of peaks) fine[Math.round((((pitch % 12) + 12) % 12) * 10) % 120] += trust * weight / sum;
      }
      if ((f & 3) === 0) await pace(f / count);
    }
    // 半音のあいだでの位置を平均して、曲全体のピッチのずれを求める
    let x = 0, y = 0;
    fine.forEach((v, i) => { x += v * Math.cos(2 * Math.PI * i / 10); y += v * Math.sin(2 * Math.PI * i / 10); });
    const shift = Math.atan2(y, x) / (2 * Math.PI), chroma = new Array(12).fill(0);
    fine.forEach((v, i) => {
      const pos = i / 10 - shift, near = Math.round(pos), away = pos - near;
      chroma[mod12(near)] += v * Math.exp(-0.5 * (away / 0.2) ** 2);
    });
    const max = Math.max(...chroma);
    return { chroma: max > 0 ? chroma.map((v) => Math.round(1000 * v / max) / 1000) : chroma, tuningCents: max > 0 ? Math.round(shift * 100) : 0 };
  }

  function estimateKey(chroma) {
    const all = [];
    for (const mode of ['major', 'minor']) for (let tonic = 0; tonic < 12; tonic++) {
      all.push({ tonic, mode, score: correlation(chroma, PROFILES[mode].map((_, i) => PROFILES[mode][mod12(i - tonic)])) });
    }
    all.sort((a, b) => b.score - a.score);
    if (all[0].score < 0.4) return { key: null, candidates: [], level: 'none' };
    const top = all.slice(0, 3), weights = top.map((k) => Math.exp(8 * (k.score - top[0].score))), total = weights.reduce((s, w) => s + w, 0);
    const candidates = top.map((k, i) => ({ ...describeKey(k.tonic, k.mode), share: Math.round(100 * weights[i] / total) }));
    const gap = top[0].score - top[1].score;
    return { key: candidates[0], candidates, level: top[0].score > 0.75 && gap > 0.08 ? 'high' : top[0].score > 0.6 && gap > 0.03 ? 'mid' : 'low' };
  }

  /* ---------- キーの知識 ---------- */

  function describeKey(tonic, mode) {
    const t = mod12(tonic), relative = mode === 'major' ? t : mod12(t + 3); // Camelotの番号は平行調で同じ
    return { tonic: t, mode, name: `${TONICS[mode][t]}${mode === 'major' ? 'メジャー' : 'マイナー'}`, camelot: `${(relative * 7 + 7) % 12 + 1}${mode === 'major' ? 'B' : 'A'}` };
  }
  const relativeKey = (key) => (key.mode === 'major' ? describeKey(key.tonic - 3, 'minor') : describeKey(key.tonic + 3, 'major'));
  const scaleNotes = (key) => (key.mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10]).map((i) => mod12(key.tonic + i));
  /** そのキーで♯と♭のどちらを使って書くか */
  const FLAT_KEYS = { major: [1, 3, 5, 8, 10], minor: [0, 2, 3, 5, 7, 10] };
  const noteNames = (key) => (FLAT_KEYS[key.mode].includes(key.tonic) ? FLAT : SHARP);
  /** 主要三和音。短調のVは、実際の曲で多い和声短音階の形(長三和音)にする */
  function mainChords(key) {
    const names = noteNames(key), minor = key.mode === 'minor';
    return [['I', 0, minor], ['IV', 5, minor], ['V', 7, false]].map(([degree, step, isMinor]) => {
      const pc = mod12(key.tonic + step);
      return { degree: isMinor ? degree.toLowerCase() : degree, name: names[pc] + (isMinor ? 'm' : ''), notes: [0, isMinor ? 3 : 4, 7].map((i) => step + i) };
    });
  }
  const transposeTable = (key, range = 6) => Array.from({ length: range * 2 + 1 }, (_, i) => ({ semitones: i - range, ...describeKey(key.tonic + i - range, key.mode) }));

  /* ---------- 原曲とインストの比較 ---------- */

  function compareTempo(a, b) {
    if (!a || !b) return { status: 'unknown' };
    const near = (x, y) => Math.abs(x - y) <= Math.max(0.6, y * 0.006);
    if (near(b, a)) return { status: 'same' };
    if (near(b, a * 2) || near(b, a / 2)) return { status: 'octave' };
    return { status: 'different', diff: Math.round((b - a) * 10) / 10, percent: Math.round((b / a - 1) * 1000) / 10 };
  }

  /** 12音の強さの並びを半音ずつずらして重ね、インストが何半音ずれているかを求める(+は高い) */
  function compareKey(a, b) {
    if (!a || !b || !Math.max(...a) || !Math.max(...b)) return { status: 'unknown' };
    const list = [];
    for (let s = -5; s <= 6; s++) list.push({ semitones: s, score: correlation(a.map((_, i) => a[mod12(i - s)]), b) });
    list.sort((x, y) => y.score - x.score);
    if (list[0].score < 0.6 || list[0].score - list[1].score < 0.08) return { status: 'unknown' };
    return { status: list[0].semitones === 0 ? 'same' : 'different', semitones: list[0].semitones };
  }

  /* ---------- タップテンポ ---------- */

  /** タップした時刻(ミリ秒)の並びからBPMを計算する。押し損ねの影響を抑えるため、中央値から外れた間隔は除く */
  function tapTempo(times) {
    if (times.length < 2) return null;
    const gaps = times.slice(1).map((t, i) => t - times[i]).filter((g) => g > 0);
    if (!gaps.length) return null;
    const middle = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)], kept = gaps.filter((g) => Math.abs(g / middle - 1) < 0.25);
    return Math.round(600000 / (kept.reduce((s, g) => s + g, 0) / kept.length)) / 10;
  }

  /* ---------- まとめて解析 ---------- */

  /**
   * @param {{samples: Float32Array, sampleRate: number, start?: number, end?: number}} input startとendは秒
   * @param {{signal?: AbortSignal, onProgress?: (ratio: number) => void}} options
   */
  async function analyze({ samples, sampleRate, start = 0, end = samples.length / sampleRate }, options = {}) {
    const pace = createPacer(options), part = (from, to) => (p) => pace(from + (to - from) * p);
    const a = Math.max(0, Math.round(start * sampleRate)), b = Math.min(samples.length, Math.round(end * sampleRate));
    if (!(b - a >= SETTINGS.minSeconds * sampleRate)) throw new AnalysisError(`解析する範囲が短すぎます。${SETTINGS.minSeconds}秒以上にしてください。`);
    const low = await downsample(samples.subarray(a, b), sampleRate, SETTINGS.rate, part(0, 0.35));
    let peak = 0;
    for (let i = 0; i < low.samples.length; i++) { const v = Math.abs(low.samples[i]); if (v > peak) peak = v; }
    if (peak < 1e-4) throw new AnalysisError('解析する範囲に音が入っていません。別の範囲を選んでください。');
    const data = low.samples.map((v) => v / peak); // 音量の違いで結果が変わらないようにそろえる
    const { envelope, fps } = await onsetEnvelope(data, low.rate, part(0.35, 0.65));
    const tempo = await estimateBpm(envelope, fps, part(0.65, 0.75));
    const { chroma, tuningCents } = await chromagram(data, low.rate, part(0.75, 1));
    if (options.onProgress) options.onProgress(1);
    return { start: a / sampleRate, end: b / sampleRate, tempo, key: { ...estimateKey(chroma), tuningCents }, chroma, envelope, fps };
  }

  /* ---------- 合成音声 ---------- */

  const SAMPLES = {
    c120: { name: 'サンプル1（120 BPM・Cメジャー）', bpm: 120, key: 'Cメジャー', chords: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [0, 4, 7]] },
    a90: { name: 'サンプル2（90 BPM・Aマイナー）', bpm: 90, key: 'Aマイナー', chords: [[-3, 0, 4], [2, 5, 9], [4, 7, 11], [-3, 0, 4]] }
  };

  /** ドラム、ベース、和音の短い伴奏を作る。同じ種類なら毎回同じ音になる */
  function generateSample(kind, { sampleRate = 22050, bars = 12 } = {}) {
    const { bpm, chords, name } = SAMPLES[kind], beat = 60 / bpm, n = Math.round(bars * 4 * beat * sampleRate), out = new Float32Array(n);
    let seed = 20261224;
    const noise = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2147483648 - 1; };
    const add = (at, seconds, wave) => {
      const from = Math.round(at * sampleRate), to = Math.min(n, from + Math.round(seconds * sampleRate));
      for (let i = from; i < to; i++) out[i] += wave((i - from) / sampleRate);
    };
    const tone = (at, seconds, pitch, volume, decay) => {
      const w = 2 * Math.PI * 440 * Math.pow(2, (pitch - 69) / 12);
      add(at, seconds, (t) => volume * Math.min(1, t / 0.008) * Math.min(1, (seconds - t) / 0.02) * Math.exp(-t * decay) * (Math.sin(w * t) + 0.35 * Math.sin(2 * w * t) + 0.12 * Math.sin(3 * w * t)));
    };
    for (let b = 0; b < bars * 4; b++) {
      const at = b * beat, chord = chords[Math.floor(b / 4) % chords.length];
      if (b % 4 === 0) chord.forEach((p) => tone(at, beat * 4, 60 + p, 0.1, 0.4));
      tone(at, beat * 0.9, 36 + chord[0] + (chord[0] < 0 ? 12 : 0), 0.2, 2);
      tone(at + beat / 2, beat * 0.45, 72 + chord[b % 3], 0.06, 5);
      add(at, 0.18, (t) => 0.5 * Math.exp(-t * 24) * Math.sin(2 * Math.PI * (48 * t + 3.2 * (1 - Math.exp(-t * 35)))));
      if (b % 2) add(at, 0.12, (t) => 0.16 * Math.exp(-t * 32) * noise());
      for (const half of [0, 0.5]) add(at + half * beat, 0.04, (t) => 0.06 * Math.exp(-t * 110) * noise());
    }
    return { name, samples: out, sampleRate };
  }

  return {
    SETTINGS, SAMPLES, AnalysisError, analyze, mixToMono, estimateKey, estimatePhase, describeKey, relativeKey, scaleNotes, noteNames,
    mainChords, transposeTable, compareTempo, compareKey, tapTempo, generateSample
  };
});
