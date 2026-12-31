// 本地关键词检索：原文切块，优先精确短语，其他命中按 BM25 排序。
export interface Chunk {
  start: number;
  end: number;
  text: string;
}

// 仅用于检索，分块、回读和展示仍以原文的 UTF-16 偏移为准。
export function fold(text: string) {
  return text.replace(/[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g, '').normalize('NFKC')
    .toLowerCase().replace(/ς/g, 'σ').replace(/−/g, '-').replace(/\s+/g, ' ');
}

/** 仅在展示命中片段时换算下标，不为整篇文档建立逐字映射。 */
function rawOffset(text: string, offset: number) {
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fold(text.slice(0, mid + 1)).length > offset) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function chunkText(text: string, size = 800, overlap = 120): Chunk[] {
  return Array.from(chunks(text, size, overlap));
}

function* chunks(text: string, size: number, overlap: number): Generator<Chunk> {
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const window = text.slice(start + Math.floor(size * 0.5), end);
      const para = window.lastIndexOf('\n\n');
      const line = window.lastIndexOf('\n');
      const sentence = Math.max(window.lastIndexOf('。'), window.lastIndexOf('. '), window.lastIndexOf('！'), window.lastIndexOf('？'));
      const cut = para !== -1 ? para + 2 : line !== -1 ? line + 1 : sentence !== -1 ? sentence + 1 : -1;
      if (cut > 0) end = start + Math.floor(size * 0.5) + cut;
    }
    yield { start, end, text: text.slice(start, end) };
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
}

const CJK = /[㐀-鿿豈-﫿]/;

export function tokenize(text: string) {
  const tokens: string[] = [];
  let word = '';
  let prevCjk = '';
  for (const ch of text.toLowerCase()) {
    if (CJK.test(ch)) {
      if (word) { tokens.push(word); word = ''; }
      tokens.push(ch);
      if (prevCjk) tokens.push(prevCjk + ch);
      prevCjk = ch;
    } else if (/[a-z0-9_À-ɏα-ω]/.test(ch)) {
      word += ch;
      prevCjk = '';
    } else {
      if (word) { tokens.push(word); word = ''; }
      prevCjk = '';
    }
  }
  if (word) tokens.push(word);
  return tokens;
}

export interface SearchDoc {
  sourceId: string;
  text: string;
}

export interface SearchHit {
  sourceId: string;
  start: number;
  end: number;
  score: number;
  snippet: string;
}

export function makeSnippet(chunk: string, query: string, terms: string[], max = 280) {
  const lower = fold(chunk);
  let pos = lower.indexOf(fold(query).trim());
  if (pos === -1) {
    for (const t of [...terms].sort((a, b) => b.length - a.length)) {
      pos = lower.indexOf(t);
      if (pos !== -1) break;
    }
  }
  const from = Math.max(0, rawOffset(chunk, Math.max(0, pos)) - Math.floor(max / 3));
  const to = Math.min(chunk.length, from + max);
  const body = chunk.slice(from, to).replace(/\s+/g, ' ').trim();
  return `${from > 0 ? '…' : ''}${body}${to < chunk.length ? '…' : ''}`;
}

export function searchDocs(docs: SearchDoc[], query: string, topK = 6): SearchHit[] {
  const q = fold(query).trim();
  if (!q) return [];
  const wanted = new Set(tokenize(q));
  const terms = Array.from(wanted);
  const keywords = q.split(' ');
  const hasBigram = terms.some(t => t.length >= 2);
  const weight = (t: string) => (CJK.test(t) && t.length === 1 && hasBigram ? 0.3 : 1);
  const df = new Map<string, number>();
  const candidates: { sourceId: string; chunk: Chunk; exact: boolean; tf: Map<string, number>; len: number; bonus: number }[] = [];
  let count = 0;
  let total = 0;
  for (const doc of docs) {
    for (const chunk of chunks(doc.text, 800, 160)) {
      const lower = fold(chunk.text);
      const exact = lower.includes(q);
      const toks = wanted.size ? tokenize(lower) : [];
      const len = toks.length || 1;
      total += len;
      count++;
      const tf = new Map<string, number>();
      for (const t of toks) if (wanted.has(t)) tf.set(t, (tf.get(t) || 0) + 1);
      if (!exact && !tf.size) continue;
      for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
      const bonus = keywords.length > 1 && keywords.every(k => lower.includes(k)) ? 2 : 0;
      candidates.push({ sourceId: doc.sourceId, chunk, exact, tf, len, bonus });
    }
  }
  if (!candidates.length) return [];
  const avgLen = total / count;
  const k1 = 1.2;
  const b = 0.75;
  const scored = candidates.map(c => {
    let score = c.bonus;
    for (const [t, f] of c.tf) {
      const freq = df.get(t)!;
      const idf = Math.log(1 + (count - freq + 0.5) / (freq + 0.5));
      score += weight(t) * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * c.len / avgLen)));
    }
    score *= 0.5 + 0.5 * (c.tf.size / Math.max(1, terms.length));
    if (c.exact) score += 4 + Math.min(q.length, 12) * 0.3;
    return { c, score };
  }).filter(x => x.score > 0.2).sort((a, b) => Number(b.c.exact) - Number(a.c.exact) || b.score - a.score);

  const picked: SearchHit[] = [];
  for (const { c, score } of scored) {
    if (picked.length >= topK) break;
    if (picked.some(p => p.sourceId === c.sourceId && c.chunk.start < p.end && c.chunk.end > p.start)) continue;
    picked.push({ sourceId: c.sourceId, start: c.chunk.start, end: c.chunk.end,
      score: Math.round(score * 100) / 100, snippet: makeSnippet(c.chunk.text, q, terms) });
  }
  return picked;
}
