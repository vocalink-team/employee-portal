/* VOCALINK BPM CHECK - 画面の制御。音声と記録はこのページの外へ送らない。 */
(function () {
  'use strict';

  const A = window.BpmAnalysis, T = window.SongTools;
  const MAX_BYTES = 300 * 1024 * 1024; // これ以上はブラウザのメモリ不足で落ちるおそれがある
  const DECODE_RATE = 22050;           // 読み込みの時点でレートを落とし、メモリを節約する
  const STORE = 'vocalink-bpm-check:history:v1';
  const EXTENSIONS = /\.(wav|mp3|m4a|ogg|flac)$/i;
  const ROLES = { original: '原曲', inst: 'インスト' };
  const LEVELS = { high: '高め', mid: '中くらい', low: '低め' };

  const $ = (id) => document.getElementById(id);
  const all = (selector) => [...document.querySelectorAll(selector)];
  const checked = (name) => document.querySelector(`input[name=${name}]:checked`).value;
  const check = (name, value) => { document.querySelector(`input[name=${name}][value=${value}]`).checked = true; };
  const nextPaint = () => new Promise((resolve) => setTimeout(resolve, 30));

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((c) => c != null));
    return node;
  }
  function show(id, message) { $(id).textContent = message || ''; $(id).hidden = !message; }
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  /** 画面にそのまま出せるエラー */
  class UserError extends Error {}

  const emptySong = () => ({ results: { original: null, inst: null }, audio: { original: null, inst: null }, view: 'original', recordId: null, dirty: false });
  let song = emptySong();
  let loaded = null; // 読み込んだ音源。まだ解析していないものも含む
  let job = null;    // 実行中の読み込みか解析

  /* ---------- 01 音源の読み込みと解析 ---------- */

  $('pick').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', () => {
    const files = [...$('file').files];
    $('file').value = ''; // 同じファイルを続けて選べるようにする
    openFiles(files);
  });

  // 枠の外に落としても、ブラウザがファイルを開いてページが切り替わらないようにする
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    $('drop').classList.add('is-over');
  });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('is-over'); });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    $('drop').classList.remove('is-over');
    openFiles([...e.dataTransfer.files]);
  });

  function openFiles(files) {
    if (!files.length) return;
    runJob(`「${files[0].name}」を読み込んでいます…`, async () => {
      const audio = await readFile(files[0]);
      return () => {
        setLoaded(audio);
        $('status').textContent = files.length > 1 ? '1つずつ調べます。最初のファイルだけを読み込みました。' : '読み込みました。範囲を選んで解析してください。';
        $('start').focus({ preventScroll: true });
        $('loaded').scrollIntoView({ block: 'nearest' });
      };
    });
  }

  all('[data-sample]').forEach((button) => button.addEventListener('click', () => runJob('サンプルを作っています…', async () => {
    const audio = A.generateSample(button.dataset.sample);
    return () => { setLoaded(audio); analyzeLoaded(); };
  })));

  async function readFile(file) {
    if (!EXTENSIONS.test(file.name) && !file.type.startsWith('audio/')) throw new UserError('対応していない形式です。WAV / MP3 / M4A / OGG / FLACの音声ファイルを選んでください。');
    if (!file.size) throw new UserError('ファイルの中身が空です。書き出しが途中で止まっていないか確認してください。');
    if (file.size > MAX_BYTES) throw new UserError('ファイルが大きすぎます。300MB以下のファイルを選んでください。');
    let bytes;
    try { bytes = await file.arrayBuffer(); } catch (e) { throw new UserError('ファイルを読み込めませんでした。移動や削除をしていないか確認して、もう一度選んでください。'); }
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Offline) throw new UserError('このブラウザは音声の解析に対応していません。最新のChrome、Edge、Safari、Firefoxで開いてください。');
    let context;
    try { context = new Offline(1, 1, DECODE_RATE); } catch (e) { context = new Offline(1, 1, 44100); }
    let buffer;
    try { buffer = await context.decodeAudioData(bytes); } catch (e) {
      throw new UserError('このファイルは、お使いのブラウザで開けませんでした。壊れているか、ブラウザが対応していない形式です。WAVで書き出し直すか、別のブラウザで試してください。');
    }
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    return { name: file.name, samples: A.mixToMono(channels), sampleRate: buffer.sampleRate };
  }

  function setLoaded(audio) {
    loaded = { ...audio, duration: audio.samples.length / audio.sampleRate };
    $('loaded').hidden = false;
    $('loaded-name').textContent = loaded.name;
    $('loaded-info').textContent = `長さ ${clock(loaded.duration)}（${Math.floor(loaded.duration)}秒）`;
    $('long-note').hidden = loaded.duration <= A.SETTINGS.longSeconds;
    $('range-start').value = 0;
    $('range-end').value = $('range-start').max = $('range-end').max = Math.floor(loaded.duration);
    check('range', 'all');
    $('custom-range').hidden = true;
  }

  all('input[name=range]').forEach((r) => r.addEventListener('change', () => { $('custom-range').hidden = checked('range') !== 'custom'; }));
  $('start').addEventListener('click', analyzeLoaded);

  function selectedRange() {
    const mode = checked('range');
    if (mode === 'all') return { start: 0, end: loaded.duration };
    if (mode === 'head') return { start: 0, end: Math.min(60, loaded.duration) };
    const start = $('range-start').valueAsNumber, end = $('range-end').valueAsNumber;
    if (!(start >= 0) || !(end > start)) throw new UserError('開始と終了の秒数を確認してください。終了は、開始より後にしてください。');
    if (start >= loaded.duration) throw new UserError(`開始は、曲の長さ（${Math.floor(loaded.duration)}秒）より前にしてください。`);
    return { start, end: Math.min(end, loaded.duration) };
  }

  function analyzeLoaded() {
    const role = checked('role'), audio = loaded;
    runJob(`「${audio.name}」を解析しています…`, async (signal) => {
      const r = await A.analyze({ samples: audio.samples, sampleRate: audio.sampleRate, ...selectedRange() }, { signal, onProgress: (p) => { $('progress').value = p * 100; } });
      return () => {
        song.results[role] = {
          fileName: audio.name, start: r.start, end: r.end,
          bpm: r.tempo.bpm, bpmCandidates: r.tempo.candidates, bpmLevel: r.tempo.level, half: r.tempo.half, double: r.tempo.double,
          key: r.key.key, keyCandidates: r.key.candidates, keyLevel: r.key.level, tuningCents: r.key.tuningCents, chroma: r.chroma
        };
        song.audio[role] = { samples: audio.samples, sampleRate: audio.sampleRate, start: r.start, end: r.end, envelope: r.envelope, fps: r.fps };
        song.view = role;
        song.dirty = true;
        stopMetronome();
        render();
        $('status').textContent = `${ROLES[role]}の解析が終わりました。BPMは${r.tempo.bpm ?? '判定なし'}、キーは${r.key.key ? r.key.key.name : '判定なし'}です。`;
        $('result').scrollIntoView();
        $('result-title').focus({ preventScroll: true });
      };
    });
  }

  /** taskは、完了時に画面へ反映する関数を返す。途中で別の作業が始まったら、古いほうは捨てる */
  async function runJob(message, task) {
    if (job) job.abort();
    const mine = job = new AbortController();
    show('error', '');
    $('status').textContent = '';
    $('working').hidden = false;
    $('working-text').textContent = message;
    $('progress').removeAttribute('value');
    all('[data-sample], #start').forEach((b) => { b.disabled = true; });
    let apply = null;
    try {
      await nextPaint();
      if (!mine.signal.aborted) apply = await task(mine.signal);
    } catch (e) {
      if (mine === job && e.name !== 'AbortError') {
        const known = e instanceof UserError || e instanceof A.AnalysisError;
        if (!known) console.error(e);
        show('error', known ? e.message : '解析中に問題が起きました。音源が長く、メモリが足りない可能性があります。短く切ったファイルか、パソコンのブラウザで試してください。');
      }
    }
    if (mine !== job) return;
    endJob();
    if (apply) apply();
  }
  function endJob() {
    job = null;
    $('working').hidden = true;
    all('[data-sample], #start').forEach((b) => { b.disabled = false; });
  }
  $('cancel').addEventListener('click', () => {
    if (!job) return;
    job.abort();
    endJob();
    $('status').textContent = 'キャンセルしました。';
    $('pick').focus();
  });

  /* ---------- 02 結果 ---------- */

  const current = () => song.results[song.view];
  const comparison = () => {
    const { original: a, inst: b } = song.results;
    return a && b ? { tempo: A.compareTempo(a.bpm, b.bpm), key: A.compareKey(a.chroma, b.chroma) } : null;
  };

  function choice({ label, detail, share, pressed, disabled, onClick }) {
    const bar = el('i');
    bar.style.width = `${share || 0}%`;
    const button = el('button', { type: 'button', className: 'choice', disabled: !!disabled, onclick: onClick }, bar, el('span', { textContent: label }), el('small', { textContent: detail }));
    button.setAttribute('aria-pressed', String(!!pressed));
    return button;
  }

  function render() {
    const r = current();
    $('result').hidden = !r;
    if (r) {
      const both = song.results.original && song.results.inst;
      $('view-switch').hidden = !both;
      check('view', song.view);
      $('result-file').textContent = `${ROLES[song.view]}：${r.fileName}（${clock(r.start)}〜${clock(r.end)}を解析）`;
      renderBpm(r);
      renderKey(r);
      renderCompare();
      if (r.bpm) $('metro-bpm').value = r.bpm;
    }
    const audio = song.audio[song.view];
    $('metro-song').disabled = !audio;
    if (!audio) $('metro-song').checked = false;
    $('metro-song-note').textContent = audio ? '解析した範囲を鳴らし、推定した拍の位置に重ねます。' : r ? '履歴には音源を保存していません。もう一度解析すると使えます。' : '音源を解析すると使えます。';
    renderSave();
  }

  /** 再描画でボタンが作り直されても、キーボードの位置を保つ */
  function keepFocus(list, draw) {
    const index = [...list.children].indexOf(document.activeElement);
    draw();
    if (index >= 0) list.children[index]?.focus();
  }

  function renderBpm(r) {
    $('bpm-value').textContent = r.bpm ? String(r.bpm) : '判定できません';
    $('bpm-level').textContent = r.bpm ? `1位の確からしさ：${LEVELS[r.bpmLevel]}` : '拍がはっきりしない音源です。タップテンポで測ってください。';
    const pick = (bpm) => () => { song.results[song.view].bpm = bpm; song.dirty = true; stopMetronome(); render(); };
    keepFocus($('bpm-list'), () => $('bpm-list').replaceChildren(...r.bpmCandidates.map((c) => choice({ label: `${c.bpm} BPM`, detail: `${c.share}%`, share: c.share, pressed: c.bpm === r.bpm, onClick: pick(c.bpm) }))));
    keepFocus($('bpm-related'), () => $('bpm-related').replaceChildren(...[['×2', r.double], ['÷2', r.half]].filter(([, c]) => c).map(([sign, c]) => choice({
      label: `${sign}　${c.bpm}`, detail: c.inRange ? '' : '範囲外', disabled: !c.inRange, pressed: c.bpm === r.bpm, onClick: pick(c.bpm)
    }))));
  }

  function renderKey(r) {
    const key = r.key;
    $('key-value').replaceChildren(...(key ? [key.name, el('small', { textContent: key.camelot })] : ['判定できません']));
    $('key-level').textContent = key ? `1位の確からしさ：${LEVELS[r.keyLevel]}` : '音の高さがはっきりしない音源です。伴奏のある範囲で試してください。';
    keepFocus($('key-list'), () => $('key-list').replaceChildren(...r.keyCandidates.map((k) => choice({
      label: k.name, detail: `${k.camelot}　${k.share}%`, share: k.share, pressed: key.tonic === k.tonic && key.mode === k.mode,
      onClick: () => { song.results[song.view].key = k; song.dirty = true; render(); }
    }))));
    $('key-tools').hidden = !key;
    $('key-relative').textContent = key ? `${key.name}と平行調の${A.relativeKey(key).name}は、使う音が同じなので区別が難しい組み合わせです。曲の終わりで落ち着く音も確かめてください。` : '';
    $('key-tuning').textContent = key && Math.abs(r.tuningCents) >= 10 ? `曲全体のピッチが、標準（A＝440Hz）より約${Math.abs(r.tuningCents)}セント${r.tuningCents > 0 ? '高め' : '低め'}です。` : '';
    if (!key) return;
    all('.key-name').forEach((n) => { n.textContent = key.name; });
    renderPiano(key);
    const names = A.noteNames(key), root = 60 + key.tonic - (key.tonic > 6 ? 12 : 0);
    $('chords').replaceChildren(
      el('button', { type: 'button', className: 'btn small', textContent: `ルート音 ${names[key.tonic]}`, onclick: () => playNotes([root]) }),
      ...A.mainChords(key).map((c) => el('button', { type: 'button', className: 'btn small', textContent: `${c.degree}　${c.name}`, onclick: () => playNotes(c.notes.map((n) => root + n)) }))
    );
    $('chord-note').textContent = key.mode === 'minor' ? '短調のVは、曲でよく使われる和声短音階の形です。上の鍵盤にない音を1つ含みます。' : '';
    $('transpose').replaceChildren(...A.transposeTable(key).map((t) => {
      const head = el('th', { scope: 'row', textContent: t.semitones ? T.signed(t.semitones) : '±0' });
      return el('tr', { className: t.semitones ? '' : 'now' }, head, el('td', { textContent: t.name }), el('td', { textContent: t.camelot }));
    }));
  }

  function renderPiano(key) {
    const notes = A.scaleNotes(key), names = A.noteNames(key), OCTAVES = 2, white = 100 / (7 * OCTAVES);
    let x = 0;
    $('piano').replaceChildren(...Array.from({ length: 12 * OCTAVES }, (_, i) => {
      const pc = i % 12, black = [1, 3, 6, 8, 10].includes(pc), on = notes.includes(pc);
      const node = el('span', { className: `${black ? 'black' : 'white'}${on ? ' on' : ''}${pc === key.tonic ? ' root' : ''}`, textContent: on || !black ? names[pc] : '' });
      node.style.width = `${black ? white * 0.64 : white}%`;
      node.style.left = `${black ? x * white - white * 0.32 : x++ * white}%`;
      return node;
    }));
    $('piano').setAttribute('aria-label', `${key.name}のスケール：${notes.map((n) => names[n]).join('、')}`);
  }

  function renderCompare() {
    const c = comparison(), { original: a, inst: b } = song.results;
    $('compare').hidden = !c;
    if (!c) return;
    const row = (name, x, y, verdict, status) => el('tr', {}, el('th', { scope: 'row', textContent: name }), el('td', { textContent: x }), el('td', { textContent: y }),
      el('td', { textContent: verdict, className: status === 'different' ? 'is-diff' : status === 'unknown' ? '' : 'is-same' }));
    $('compare-body').replaceChildren(
      row('BPM', T.tempoText(a), T.tempoText(b), T.tempoVerdict(c.tempo), c.tempo.status),
      row('キー', T.keyText(a), T.keyText(b), T.keyVerdict(c.key), c.key.status)
    );
    const back = -c.key.semitones;
    $('compare-note').textContent = c.key.status === 'different'
      ? `インストはキーを変更したものかもしれません。原曲に合わせるには${T.signed(back)}半音です。`
      : 'キーの一致は、判定したキー名ではなく、12音の強さの並びを重ねて調べています。';
  }

  all('input[name=view]').forEach((r) => r.addEventListener('change', () => { song.view = checked('view'); stopMetronome(); render(); }));

  /* ---------- 音を鳴らす ---------- */

  let audioContext = null;
  async function getContext() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!audioContext) audioContext = new Context();
    if (audioContext.state !== 'running') await audioContext.resume();
    return audioContext;
  }

  function beep(context, { at, seconds, frequency, volume, type = 'sine', group }) {
    const osc = context.createOscillator(), gain = context.createGain();
    osc.type = type;
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(volume, at + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    osc.connect(gain).connect(context.destination);
    osc.start(at);
    osc.stop(at + seconds);
    if (group) { group.add(osc); osc.onended = () => group.delete(osc); }
  }

  const sounding = new Set();
  async function playNotes(notes) {
    const context = await getContext();
    sounding.forEach((o) => o.stop());
    notes.forEach((n) => beep(context, { at: context.currentTime + 0.03, seconds: 1.6, frequency: 440 * Math.pow(2, (n - 69) / 12), volume: 0.16, type: 'triangle', group: sounding }));
  }

  /* ---------- 03 メトロノームとタップテンポ ---------- */

  let metro = null, metroRequest = 0;

  function stopMetronome() {
    metroRequest++;
    if (metro) {
      clearInterval(metro.timer);
      metro.clicks.forEach((o) => o.stop());
      if (metro.source) { metro.source.onended = null; metro.source.stop(); }
      metro = null;
    }
    $('metro').textContent = '再生';
    $('metro').setAttribute('aria-pressed', 'false');
  }

  async function startMetronome() {
    stopMetronome();
    const bpm = $('metro-bpm').valueAsNumber, { minBpm, maxBpm } = A.SETTINGS, request = metroRequest;
    if (!(bpm >= minBpm && bpm <= maxBpm)) return show('metro-error', `BPMは${minBpm}〜${maxBpm}で入力してください。`);
    show('metro-error', '');
    const context = await getContext();
    if (request !== metroRequest) return; // 準備中に止められた
    const audio = $('metro-song').checked ? song.audio[song.view] : null, begin = context.currentTime + 0.1;
    let source = null, first = begin;
    if (audio) {
      const from = Math.round(audio.start * audio.sampleRate), part = audio.samples.subarray(from, Math.round(audio.end * audio.sampleRate));
      const buffer = context.createBuffer(1, part.length, audio.sampleRate);
      buffer.copyToChannel(part, 0);
      source = context.createBufferSource();
      source.buffer = buffer;
      const gain = context.createGain();
      gain.gain.value = 0.7;
      source.connect(gain).connect(context.destination);
      source.start(begin);
      source.onended = stopMetronome;
      first += A.estimatePhase(audio.envelope, audio.fps, bpm);
    }
    let beat = 0;
    const clicks = new Set();
    // タイマーは遅れることがあるため、少し先の拍までまとめて予約する
    const schedule = () => {
      const until = context.currentTime + (document.hidden ? 1.6 : 0.25);
      for (let at = first + beat * 60 / bpm; at < until; at = first + ++beat * 60 / bpm) {
        if (at < context.currentTime) continue;
        const strong = !audio && beat % 4 === 0; // 曲に重ねるときは小節の頭がわからないので、強弱を付けない
        beep(context, { at, seconds: 0.06, frequency: strong ? 1760 : 1175, volume: 0.5, type: 'square', group: clicks });
      }
    };
    metro = { source, clicks, timer: setInterval(schedule, 50) };
    schedule();
    $('metro').textContent = '停止';
    $('metro').setAttribute('aria-pressed', 'true');
  }

  $('metro').addEventListener('click', () => (metro ? stopMetronome() : startMetronome()));
  $('metro-bpm').addEventListener('change', () => { if (metro) startMetronome(); });
  $('metro-song').addEventListener('change', () => { if (metro) startMetronome(); });

  let taps = [];
  function tap(time) {
    if (taps.length && time - taps[taps.length - 1] > 3000) taps = []; // 3秒あいたら測り直す
    taps = [...taps, time].slice(-16);
    renderTap();
  }
  function renderTap() {
    const bpm = A.tapTempo(taps);
    $('tap-value').textContent = bpm ? bpm.toFixed(1) : 'タップ';
    $('tap-count').textContent = taps.length < 4 ? (taps.length ? `あと${4 - taps.length}回以上押してください` : '曲に合わせて4回以上押してください') : `直近${taps.length}回の平均`;
    $('tap-use').disabled = !(taps.length >= 4 && bpm >= A.SETTINGS.minBpm && bpm <= A.SETTINGS.maxBpm);
  }
  // 指やマウスは押した瞬間で測る。clickだけが届くのはキーボードなどの操作
  $('tap').addEventListener('pointerdown', (e) => { if (e.button === 0) tap(e.timeStamp); });
  $('tap').addEventListener('click', (e) => { if (e.detail === 0) tap(e.timeStamp); });
  $('tap-reset').addEventListener('click', () => { taps = []; renderTap(); });
  $('tap-use').addEventListener('click', () => { $('metro-bpm').value = A.tapTempo(taps); startMetronome(); });

  /* ---------- 04 インスト探し ---------- */

  const field = (name) => T.clean(document.querySelector(`[data-song=${name}]`).value);
  all('[data-song]').forEach((input) => input.addEventListener('input', () => {
    all(`[data-song=${input.dataset.song}]`).forEach((other) => { if (other !== input) other.value = input.value; });
    song.dirty = true;
    renderLinks();
  }));

  const outside = (props, ...children) => el('a', { target: '_blank', rel: 'noopener noreferrer', ...props }, ...children);
  function renderLinks() {
    const sites = T.buildSearchLinks({ title: field('title'), artist: field('artist') });
    $('links-empty').hidden = sites.length > 0;
    $('links').hidden = !sites.length;
    $('links').replaceChildren(...sites.map((s) => el('li', {},
      el('div', {}, el('h3', { textContent: s.name }), el('p', { textContent: s.note })),
      el('div', { className: 'actions' },
        outside({ className: 'btn primary', href: s.main.url, textContent: `「${s.main.term}」で探す` }),
        ...s.variants.map((v) => outside({ className: 'chip', href: v.url, textContent: v.term }))))));
  }

  const SOURCE = ['src-url', 'src-category', 'src-credit', 'src-commercial', 'src-memo'];
  SOURCE.forEach((id) => $(id).addEventListener('input', () => { song.dirty = true; show('src-url-error', ''); renderSave(); }));

  /** 何も入力していなければnull */
  function readSource() {
    const raw = T.clean($('src-url').value), url = raw ? T.normalizeUrl(raw) : '';
    if (url === null) {
      show('src-url-error', 'URLは、https:// か http:// で始まる形で入力してください。');
      $('src-url').focus();
      throw new UserError('インストのURLを確認してください。');
    }
    const source = { url, category: $('src-category').value, credit: $('src-credit').value, commercial: $('src-commercial').value, memo: $('src-memo').value.trim() || T.UNKNOWN };
    const touched = url || source.category !== '不明' || [source.credit, source.commercial, source.memo].some((v) => v !== T.UNKNOWN);
    return touched ? source : null;
  }
  function writeSource(source) {
    const s = source || { url: '', category: '不明', credit: T.UNKNOWN, commercial: T.UNKNOWN, memo: '' };
    $('src-url').value = s.url;
    $('src-category').value = s.category;
    $('src-credit').value = s.credit;
    $('src-commercial').value = s.commercial;
    $('src-memo').value = s.memo === T.UNKNOWN ? '' : s.memo;
    show('src-url-error', '');
  }

  /* ---------- 05 記録 ---------- */

  let records = [], storeError = '';
  try {
    const raw = localStorage.getItem(STORE);
    try {
      const data = JSON.parse(raw || '[]');
      if (!Array.isArray(data)) throw new Error('形式が違う');
      records = data.filter((r) => r && typeof r === 'object' && r.id);
    } catch (e) {
      localStorage.setItem(`${STORE}:broken`, raw); // 上書きで失わないよう、読めない記録を別に残す
      storeError = '前回までの履歴を読み込めませんでした。新しい履歴として始めます。';
    }
  } catch (e) { storeError = 'このブラウザの設定では履歴を保存できません。結果のコピーは使えます。'; }

  function store(next) {
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch (e) {
      throw new UserError('履歴を保存できませんでした。ブラウザの保存容量か、プライベートモードなどの設定を確認してください。');
    }
    records = next;
    renderHistory();
  }

  function buildRecord() {
    return { title: field('title'), artist: field('artist'), original: song.results.original, inst: song.results.inst, comparison: comparison(), source: readSource() };
  }

  function renderSave() {
    const { original, inst } = song.results, line = (r) => (r ? `${T.tempoText(r)} / ${T.keyText(r)}` : '未解析');
    const rows = [['原曲', line(original)], ['インスト', line(inst)], ['インストのURL', T.clean($('src-url').value) || '未入力']];
    $('save-summary').replaceChildren(...rows.map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }))));
    $('save-title').textContent = song.recordId ? '保存済みの曲を更新する' : '今の内容を保存する';
    $('save').textContent = song.recordId ? '上書き保存' : '履歴に保存';
  }

  function guard(action) {
    show('save-error', '');
    $('save-status').textContent = '';
    try { action(); } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      show('save-error', e instanceof UserError ? e.message : '処理中に問題が起きました。ページを開き直して試してください。');
    }
  }

  $('save').addEventListener('click', () => guard(() => {
    const record = buildRecord();
    if (!record.original && !record.inst && !record.source) throw new UserError('保存する内容がありません。音源を解析するか、インストのURLを入力してください。');
    if (!record.title) {
      document.querySelector('#records [data-song=title]').focus();
      throw new UserError('曲名を入力してください。');
    }
    const id = song.recordId || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    store([{ id, savedAt: new Date().toISOString(), ...record }, ...records.filter((r) => r.id !== id)]);
    song.recordId = id;
    song.dirty = false;
    renderSave();
    $('save-status').textContent = `「${record.title}」を保存しました。`;
  }));

  async function copyText(text) {
    $('copy-manual').hidden = true;
    try {
      await navigator.clipboard.writeText(text);
      $('save-status').textContent = 'コピーしました。';
    } catch (e) {
      $('copy-text').value = text;
      $('copy-manual').hidden = false;
      $('copy-text').focus();
      $('copy-text').select();
    }
  }
  $('copy').addEventListener('click', () => guard(() => {
    const record = buildRecord();
    if (!record.original && !record.inst && !record.source) throw new UserError('コピーする結果がありません。先に音源を解析してください。');
    copyText(T.toText(record));
  }));

  function loadSong(record) {
    if (song.dirty && !window.confirm('保存していない内容があります。破棄して進みますか？')) return false;
    if (job) { job.abort(); endJob(); }
    stopMetronome();
    song = emptySong();
    loaded = null;
    $('loaded').hidden = true;
    $('status').textContent = '';
    show('error', '');
    if (record) {
      song.results = { original: record.original ? { ...record.original } : null, inst: record.inst ? { ...record.inst } : null };
      song.view = record.original ? 'original' : 'inst';
      song.recordId = record.id;
    }
    all('[data-song]').forEach((input) => { input.value = (record && record[input.dataset.song]) || ''; });
    writeSource(record && record.source);
    check('role', record && record.original ? 'inst' : 'original'); // 原曲が済んでいれば、次はインストを調べることが多い
    renderLinks();
    render();
    return true;
  }
  $('reset').addEventListener('click', () => guard(() => { if (loadSong(null)) $('analyze').scrollIntoView(); }));

  function renderHistory() {
    $('history-count').textContent = records.length ? `${records.length}件` : '';
    $('history-empty').hidden = records.length > 0;
    $('csv').disabled = $('json').disabled = !records.length;
    $('history').replaceChildren(...records.map((r) => {
      const url = r.source && T.normalizeUrl(r.source.url), c = r.comparison;
      const line = (label, x) => x && el('p', { textContent: `${label}：${T.tempoText(x)} / ${T.keyText(x)}` });
      const button = (text, onclick) => {
        const b = el('button', { type: 'button', className: 'btn small', textContent: text, onclick: () => guard(onclick) });
        b.setAttribute('aria-label', `「${r.title}」を${text}`);
        return b;
      };
      return el('li', {},
        el('div', {},
          el('time', { dateTime: r.savedAt, textContent: new Date(r.savedAt).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }) }),
          el('h3', { textContent: r.artist ? `${r.title} / ${r.artist}` : r.title }),
          line('原曲', r.original), line('インスト', r.inst),
          c && el('p', { textContent: `比較：BPMは${T.tempoVerdict(c.tempo)}、キーは${T.keyVerdict(c.key)}` }),
          r.source && el('p', {}, `入手先：${r.source.category}　クレジット：${r.source.credit}　商用利用：${r.source.commercial}　`, url && outside({ href: url, textContent: 'インストのページを開く' })),
          r.source && el('p', { textContent: `メモ：${r.source.memo}` })),
        el('div', { className: 'actions' },
          button('呼び出す', () => { if (loadSong(r)) (r.original || r.inst ? $('result') : $('inst')).scrollIntoView(); }),
          button('コピー', () => copyText(T.toText(r))),
          button('削除', () => {
            if (!window.confirm(`「${r.title}」を履歴から削除しますか？`)) return;
            store(records.filter((x) => x.id !== r.id));
            if (song.recordId === r.id) { song.recordId = null; song.dirty = true; renderSave(); }
            $('save-status').textContent = '削除しました。';
          })));
    }));
  }

  function download(name, type, text) {
    const url = URL.createObjectURL(new Blob([text], { type })), link = el('a', { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join(''); };
  $('csv').addEventListener('click', () => download(`vocalink-bpm-check-${today()}.csv`, 'text/csv;charset=utf-8', T.toCsv(records)));
  $('json').addEventListener('click', () => download(`vocalink-bpm-check-${today()}.json`, 'application/json', T.toJson(records)));

  // ブラウザが再読み込みの前の入力を残すことがあるため、最初に画面をそろえる
  loadSong(null);
  renderHistory();
  renderTap();
  show('save-error', storeError);

  /* ---------- ヘッダーと背景 ---------- */

  const menu = document.querySelector('.site-switch');
  document.addEventListener('click', (e) => { if (!menu.contains(e.target) || e.target.closest('li a')) menu.open = false; });
  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    menu.querySelector('summary').focus();
  });

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = $('field'), g = canvas.getContext('2d'), LINK = 120; // この距離より近い点どうしを線で結ぶ
  let w = 0, h = 0, points = [], frame = 0;
  function resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2), widthChanged = w !== window.innerWidth;
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = w * ratio;
    canvas.height = h * ratio;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (!widthChanged) return; // スマートフォンのアドレスバーの伸び縮みでは点を作り直さない
    points = Array.from({ length: Math.round(Math.min(70, (w * h) / 18000)) }, () => ({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - 0.5) * 0.25, vy: (Math.random() - 0.5) * 0.25, color: Math.random() < 0.5 ? '10,10,10' : '36,87,214' }));
  }
  function draw() {
    g.clearRect(0, 0, w, h);
    points.forEach((p, i) => {
      p.x = (p.x + p.vx + w) % w;
      p.y = (p.y + p.vy + h) % h;
      g.fillStyle = `rgba(${p.color},.35)`;
      g.fillRect(p.x - 1, p.y - 1, 2, 2);
      for (const q of points.slice(i + 1)) {
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d >= LINK) continue;
        g.strokeStyle = `rgba(${p.color},${(1 - d / LINK) * 0.12})`;
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(q.x, q.y);
        g.stroke();
      }
    });
    frame = requestAnimationFrame(draw);
  }
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => { cancelAnimationFrame(frame); if (!document.hidden) draw(); });
  resize();
  draw();
})();
