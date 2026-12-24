'use strict';
// 実行方法: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('./analysis.js');
const T = require('./song-tools.js');

const RATE = 44100;

function clicks(bpm, seconds = 20, rate = RATE) {
  const out = new Float32Array(rate * seconds);
  for (let t = 0.2; t < seconds; t += 60 / bpm) {
    const from = Math.round(t * rate);
    for (let i = 0; i < 600 && from + i < out.length; i++) out[from + i] = 0.8 * Math.sin(2 * Math.PI * 1500 * i / rate) * Math.exp(-i / 120);
  }
  return out;
}

/** 倍音を含む和音を2秒ずつ鳴らす。shiftは半音単位の移調 */
function chords(progression, { rate = RATE, seconds = 2, shift = 0 } = {}) {
  const size = Math.round(rate * seconds), out = new Float32Array(size * progression.length);
  progression.forEach((notes, c) => {
    for (const note of notes) {
      const w = 2 * Math.PI * 440 * Math.pow(2, (note + shift - 69) / 12) / rate;
      for (let i = 0; i < size; i++) for (let h = 1; h <= 4; h++) out[c * size + i] += 0.1 / h * Math.sin(w * h * i) * Math.min(1, i / 400, (size - i) / 400);
    }
  });
  return out;
}
const C_MAJOR = [[48, 60, 64, 67], [53, 60, 65, 69], [55, 59, 62, 67], [48, 60, 64, 67]];
const A_MINOR = [[45, 57, 60, 64], [50, 57, 62, 65], [52, 56, 59, 64], [45, 57, 60, 64]];
const names = (r) => r.key.candidates.map((k) => k.name);

for (const bpm of [60, 90, 120, 150, 180, 215]) {
  test(`${bpm} BPMのクリック音を±2以内で判定する`, async () => {
    const { tempo } = await A.analyze({ samples: clicks(bpm), sampleRate: RATE });
    assert.ok(Math.abs(tempo.bpm - bpm) <= 2, `判定は${tempo.bpm}`);
    assert.ok(tempo.candidates.length <= 3);
    assert.equal(tempo.double.inRange, bpm * 2 <= 220);
    assert.equal(tempo.half.inRange, bpm / 2 >= 40);
  });
}

test('48000 Hzと22050 Hzの音でも同じBPMになる', async () => {
  for (const rate of [48000, 22050]) {
    const { tempo } = await A.analyze({ samples: clicks(128, 20, rate), sampleRate: rate });
    assert.ok(Math.abs(tempo.bpm - 128) <= 0.5, `${rate} Hzで${tempo.bpm}`);
  }
});

test('CメジャーとAマイナーの和音進行が上位候補に入る', async () => {
  const major = await A.analyze({ samples: chords(C_MAJOR), sampleRate: RATE }), minor = await A.analyze({ samples: chords(A_MINOR), sampleRate: RATE });
  assert.ok(names(major).includes('Cメジャー'), names(major).join());
  assert.ok(names(minor).includes('Aマイナー'), names(minor).join());
});

test('12種類の長調すべてで、1位が正しい', async () => {
  for (let shift = -5; shift <= 6; shift++) {
    const r = await A.analyze({ samples: chords(C_MAJOR, { shift, rate: 22050 }), sampleRate: 22050 });
    assert.equal(r.key.key.name, A.describeKey(shift, 'major').name);
  }
});

test('ピッチが半音の途中にずれた曲でも、ずれを測ってキーを判定する', async () => {
  const r = await A.analyze({ samples: chords(C_MAJOR, { shift: 0.3 }), sampleRate: RATE });
  assert.equal(r.key.key.name, 'Cメジャー');
  assert.ok(Math.abs(r.key.tuningCents - 30) <= 6, `${r.key.tuningCents}セント`);
});

for (const [kind, { bpm, key }] of Object.entries(A.SAMPLES)) {
  test(`サンプル${kind}は${bpm} BPM・${key}になる`, async () => {
    const r = await A.analyze(A.generateSample(kind));
    assert.ok(Math.abs(r.tempo.bpm - bpm) <= 0.2, `判定は${r.tempo.bpm}`);
    assert.equal(r.key.key.name, key);
    // サンプルは0秒から拍が始まる
    const beat = 60 / bpm, phase = A.estimatePhase(r.envelope, r.fps, r.tempo.bpm);
    assert.ok(Math.min(phase, beat - phase) < 0.03, `拍の位置は${phase}秒`);
  });
}

test('雑音ではBPMとキーを決めつけない', async () => {
  let seed = 1;
  const samples = Float32Array.from({ length: RATE * 15 }, () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 8589934592 - 0.25; });
  const r = await A.analyze({ samples, sampleRate: RATE });
  assert.equal(r.tempo.bpm, null);
  assert.ok(['none', 'low'].includes(r.key.level));
});

test('無音と短すぎる範囲は、理由を付けて断る', async () => {
  await assert.rejects(A.analyze({ samples: new Float32Array(RATE * 10), sampleRate: RATE }), A.AnalysisError);
  await assert.rejects(A.analyze({ samples: clicks(120), sampleRate: RATE, start: 5, end: 7 }), A.AnalysisError);
});

test('指定した範囲だけを解析する', async () => {
  const samples = new Float32Array(RATE * 40);
  samples.set(clicks(90), 0);
  samples.set(clicks(150), RATE * 20);
  const r = await A.analyze({ samples, sampleRate: RATE, start: 20, end: 40 });
  assert.ok(Math.abs(r.tempo.bpm - 150) <= 2, `判定は${r.tempo.bpm}`);
  assert.deepEqual([r.start, r.end], [20, 40]);
});

test('進捗を知らせ、途中でキャンセルできる', async () => {
  const stop = new AbortController(), seen = [];
  await assert.rejects(A.analyze({ samples: clicks(120, 60), sampleRate: RATE }, { signal: stop.signal, onProgress: (p) => { seen.push(p); if (seen.length === 3) stop.abort(); } }), { name: 'AbortError' });
  assert.equal(seen.length, 3);
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
});

test('左右が逆位相でも音が消えない', () => {
  const l = Float32Array.from([0.5, -0.5, 0.5]), r = l.map((v) => -v);
  assert.deepEqual([...A.mixToMono([l, r])], [...l]);
});

test('Camelot表記、平行調、スケール、移調表', () => {
  const c = A.describeKey(0, 'major'), a = A.describeKey(9, 'minor');
  assert.equal(c.camelot, '8B');
  assert.equal(a.camelot, '8A');
  assert.equal(A.describeKey(6, 'major').camelot, '2B');
  assert.equal(A.describeKey(8, 'minor').camelot, '1A');
  assert.equal(A.relativeKey(c).name, 'Aマイナー');
  assert.equal(A.relativeKey(a).name, 'Cメジャー');
  assert.deepEqual(A.scaleNotes(A.describeKey(7, 'major')), [7, 9, 11, 0, 2, 4, 6]);
  assert.deepEqual(A.mainChords(c).map((x) => x.name), ['C', 'F', 'G']);
  assert.deepEqual(A.mainChords(a).map((x) => x.name), ['Am', 'Dm', 'E']);
  const table = A.transposeTable(c);
  assert.equal(table.length, 13);
  assert.equal(table.find((t) => t.semitones === -3).name, 'Aメジャー');
  assert.equal(table.find((t) => t.semitones === 2).name, 'Dメジャー');
});

test('キー変更済みのインストを、半音の数と向きで見つける', async () => {
  const base = await A.analyze({ samples: chords(C_MAJOR), sampleRate: RATE });
  for (const shift of [-3, 0, 2]) {
    const inst = await A.analyze({ samples: chords(C_MAJOR, { shift }), sampleRate: RATE });
    assert.deepEqual(A.compareKey(base.chroma, inst.chroma), { status: shift ? 'different' : 'same', semitones: shift });
  }
  assert.equal(A.compareKey(new Array(12).fill(1), base.chroma).status, 'unknown');
});

test('BPMの比較は、倍と半分を同じテンポとして扱う', () => {
  assert.equal(A.compareTempo(120, 120.3).status, 'same');
  assert.equal(A.compareTempo(180, 90).status, 'octave');
  assert.deepEqual(A.compareTempo(120, 126), { status: 'different', diff: 6, percent: 5 });
  assert.equal(A.compareTempo(null, 120).status, 'unknown');
});

test('タップテンポは、押し損ねがあっても大きくずれない', () => {
  assert.equal(A.tapTempo([0]), null);
  assert.equal(A.tapTempo([0, 500, 1000, 1500]), 120);
  assert.equal(A.tapTempo([0, 500, 1000, 2000, 2500, 3000]), 120);
});

test('検索リンクは、日本語と記号を含む曲名でも元の検索語に戻せる', () => {
  for (const title of ['千本桜', 'A&B=C?#1/2', '100%勇気 + "愛"', 'ロキ（Rock\'n\'Roll）', '🎤うた🎶']) {
    const sites = T.buildSearchLinks({ title, artist: 'みきとP' });
    assert.deepEqual(sites.map((s) => s.id).sort(), ['booth', 'google', 'niconico', 'piapro', 'youtube']);
    for (const site of sites) for (const { term, url } of [site.main, ...site.variants]) {
      const u = new URL(url);
      assert.equal(u.protocol, 'https:');
      assert.equal(u.hash, '');
      const query = { youtube: 'search_query', google: 'q', piapro: 'kw' }[site.id];
      assert.equal(query ? u.searchParams.get(query) : decodeURIComponent(u.pathname.split('/').pop()), term);
      assert.ok(term.startsWith(title));
    }
  }
});

test('検索語のバリエーションとアーティスト名の扱い', () => {
  assert.deepEqual(T.searchTerms('曲名'), ['曲名 オフボーカル', '曲名 インスト', '曲名 off vocal', '曲名 instrumental', '曲名 カラオケ音源', '曲名 歌ってみた用']);
  const google = T.buildSearchLinks({ title: ' 曲名　', artist: '作者' }).find((s) => s.id === 'google');
  assert.equal(google.main.term, '曲名 作者 オフボーカル 配布');
  assert.equal(google.main.url, `https://www.google.com/search?q=${encodeURIComponent('曲名 作者 オフボーカル 配布')}`);
  const piapro = T.buildSearchLinks({ title: '曲名', artist: '作者' }).find((s) => s.id === 'piapro');
  assert.equal(piapro.main.url, `https://piapro.jp/search/audio/?kw=${encodeURIComponent('曲名 作者')}`);
  assert.equal(piapro.variants.length, 6);
  assert.deepEqual(T.buildSearchLinks({ title: '　', artist: '作者' }), []);
  assert.doesNotThrow(() => T.buildSearchLinks({ title: '壊れた文字\uD83C', artist: '' }));
});

test('保存できるURLはhttpとhttpsだけ', () => {
  assert.equal(T.normalizeUrl(' https://example.com/曲 '), 'https://example.com/%E6%9B%B2');
  for (const bad of ['', 'example.com', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd']) assert.equal(T.normalizeUrl(bad), null);
});

test('CSVは、カンマ、改行、引用符、数式を安全に書き出す', () => {
  const result = { fileName: 'a.wav', bpm: 120, bpmCandidates: [], key: A.describeKey(0, 'major'), keyCandidates: [] };
  const csv = T.toCsv([{ savedAt: 'x', title: '=1+1', artist: 'a,"b"\nc', original: result, comparison: { tempo: { status: 'same' }, key: { status: 'different', semitones: -2 } } }]);
  assert.ok(csv.startsWith('\uFEFF保存日時,曲名,'));
  assert.ok(csv.includes("x,'=1+1,\"a,\"\"b\"\"\nc\",a.wav,120,Cメジャー,8B,"));
  assert.ok(csv.includes('違う（原曲より-2半音）'));
  assert.equal(JSON.parse(T.toJson([{ title: '曲' }])).records[0].title, '曲');
});
