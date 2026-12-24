/*
 * VOCALINK BPM CHECK - 検索リンクの生成と、記録の書き出し
 * ブラウザ(window.SongTools)とNode.js(require)の両方で動く。通信はしない。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SongTools = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const UNKNOWN = '未確認';
  const SUFFIXES = ['オフボーカル', 'インスト', 'off vocal', 'instrumental', 'カラオケ音源', '歌ってみた用'];

  // 検索先。URLの形が変わったときは、ここだけ直す。
  // mainは最初にすすめる検索語。piaproは語を足すと0件になりやすいので、曲名と作者名だけで探す(null)
  const SITES = [
    { id: 'piapro', name: 'piapro', note: 'ボカロ曲の作者が配布するオフボーカル', withArtist: false, main: null, url: (q) => `https://piapro.jp/search/audio/?kw=${q}` },
    { id: 'booth', name: 'BOOTH', note: '作者や制作者による有料・無料の配布', withArtist: false, main: 'オフボーカル', url: (q) => `https://booth.pm/ja/search/${q}` },
    { id: 'youtube', name: 'YouTube', note: '公式のオフボーカル、インスト動画', withArtist: true, main: 'オフボーカル 公式', url: (q) => `https://www.youtube.com/results?search_query=${q}` },
    { id: 'niconico', name: 'ニコニコ動画', note: '歌ってみた用の音源、オフボーカル配布', withArtist: false, main: 'オフボーカル', url: (q) => `https://www.nicovideo.jp/search/${q}` },
    { id: 'google', name: 'Google', note: '作者のサイトや配布ページをまとめて探す', withArtist: true, main: 'オフボーカル 配布', url: (q) => `https://www.google.com/search?q=${q}` }
  ];

  /** 前後と連続する空白を整え、URLにできない壊れた文字を除く */
  const clean = (value) => [...String(value ?? '')].filter((c) => !/^[\uD800-\uDFFF]$/.test(c)).join('').replace(/\s+/g, ' ').trim();
  const joinTerm = (...parts) => parts.map(clean).filter(Boolean).join(' ');

  const searchTerms = (title) => (clean(title) ? SUFFIXES.map((s) => joinTerm(title, s)) : []);

  /** 検索先ごとのリンク。曲名がなければ空を返す */
  function buildSearchLinks({ title, artist }) {
    if (!clean(title)) return [];
    return SITES.map((site) => {
      const link = (term) => ({ term, url: site.url(encodeURIComponent(term)) });
      const main = link(site.main ? joinTerm(title, site.withArtist ? artist : '', site.main) : joinTerm(title, artist));
      const terms = SUFFIXES.map((s) => joinTerm(title, site.withArtist ? artist : '', s));
      // 作者名を外して検索する先では、作者名で絞る検索も選べるようにする
      if (!site.withArtist && clean(artist)) terms.push(joinTerm(title, artist));
      return { id: site.id, name: site.name, note: site.note, main, variants: terms.filter((t) => t !== main.term).map(link) };
    });
  }

  /** http(s)のURLだけを受け付ける。使えないときはnull */
  function normalizeUrl(value) {
    try {
      const url = new URL(clean(value));
      return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
    } catch (e) { return null; }
  }

  /* ---------- 記録の書き出し ---------- */

  const signed = (n) => (n > 0 ? `+${n}` : String(n));

  function tempoVerdict(c) {
    return { same: '一致', octave: '一致（倍・半分の数え方の違い）', different: `違う（${signed(c.diff)} BPM）` }[c.status] || '判断できません';
  }
  function keyVerdict(c) {
    return { same: '一致', different: `違う（原曲より${signed(c.semitones)}半音）` }[c.status] || '判断できません';
  }

  const tempoText = (r) => (r && r.bpm ? `${r.bpm} BPM` : '判定なし');
  const keyText = (r) => (r && r.key ? `${r.key.name}（${r.key.camelot}）` : '判定なし');
  const listText = (list, text) => (list.length ? list.map((c) => `${text(c)} ${c.share}%`).join(' / ') : 'なし');

  function toText(record) {
    const lines = ['VOCALINK BPM CHECK', `曲名：${record.title || '未入力'}`, `アーティスト：${record.artist || '未入力'}`];
    for (const [label, r] of [['原曲', record.original], ['インスト', record.inst]]) {
      if (!r) continue;
      lines.push('', `【${label}】${r.fileName}`, `BPM：${tempoText(r)}`, `　候補：${listText(r.bpmCandidates, (c) => c.bpm)}`,
        `キー：${keyText(r)}`, `　候補：${listText(r.keyCandidates, (c) => `${c.name}（${c.camelot}）`)}`);
    }
    if (record.comparison) lines.push('', '【原曲とインストの比較】', `BPM：${tempoVerdict(record.comparison.tempo)}`, `キー：${keyVerdict(record.comparison.key)}`);
    const s = record.source;
    if (s) lines.push('', '【インストの入手先】', `URL：${s.url || '未入力'}`, `区分：${s.category}`, `クレジット表記：${s.credit}`, `商用利用：${s.commercial}`, `メモ：${s.memo}`);
    lines.push('', '判定は推定です。曲によっては誤判定します。最終確認は耳とDAWで行ってください。');
    return lines.join('\n');
  }

  const COLUMNS = [
    ['保存日時', (r) => r.savedAt], ['曲名', (r) => r.title], ['アーティスト', (r) => r.artist],
    ['原曲ファイル', (r) => r.original?.fileName], ['原曲BPM', (r) => r.original?.bpm], ['原曲キー', (r) => r.original?.key?.name], ['原曲Camelot', (r) => r.original?.key?.camelot],
    ['インストファイル', (r) => r.inst?.fileName], ['インストBPM', (r) => r.inst?.bpm], ['インストキー', (r) => r.inst?.key?.name], ['インストCamelot', (r) => r.inst?.key?.camelot],
    ['BPM比較', (r) => r.comparison && tempoVerdict(r.comparison.tempo)], ['キー比較', (r) => r.comparison && keyVerdict(r.comparison.key)],
    ['インストURL', (r) => r.source?.url], ['入手先の区分', (r) => r.source?.category], ['クレジット表記', (r) => r.source?.credit], ['商用利用', (r) => r.source?.commercial], ['利用条件メモ', (r) => r.source?.memo]
  ];

  function csvCell(value) {
    let text = value == null ? '' : String(value);
    // 表計算ソフトが数式として実行しないようにする
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }
  /** Excelで文字化けしないよう、先頭にBOMを付ける */
  const toCsv = (records) => `\uFEFF${[COLUMNS.map(([name]) => name), ...records.map((r) => COLUMNS.map(([, get]) => get(r)))].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const toJson = (records) => JSON.stringify({ service: 'VOCALINK BPM CHECK', version: 1, records }, null, 2);

  return { UNKNOWN, SUFFIXES, clean, searchTerms, buildSearchLinks, normalizeUrl, signed, tempoVerdict, keyVerdict, tempoText, keyText, toText, toCsv, toJson };
});
