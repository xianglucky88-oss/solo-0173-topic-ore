import { terms } from '../text/terms.js';

// 站点保留原始文档和完整逐词元序列在本地，只对外发送词项 -> 文档频次/全局频次的计数摘要。
export function localFrequencyReport(documents) {
  if (!Array.isArray(documents) || documents.length === 0) throw new RangeError('A site must hold at least one document');
  const frequency = new Map();
  const documentsWithTerm = new Map();
  const tokenized = documents.map((document) => {
    if (typeof document?.id !== 'string' || !document.id) throw new RangeError('Invalid document id');
    const words = terms(document.text);
    return { id: document.id, words };
  });
  const ids = new Set();
  for (const document of tokenized) {
    if (ids.has(document.id)) throw new RangeError(`Duplicate document id: ${document.id}`);
    ids.add(document.id);
    const localSeen = new Set();
    for (const word of document.words) {
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
      localSeen.add(word);
    }
    for (const word of localSeen) documentsWithTerm.set(word, (documentsWithTerm.get(word) ?? 0) + 1);
  }
  return Object.freeze({
    siteDocuments: tokenized.length,
    terms: Object.freeze([...frequency.keys()].sort().map((term) => Object.freeze({
      term,
      occurrences: frequency.get(term),
      documents: documentsWithTerm.get(term),
    }))),
  });
}

// 汇总各站点摘要：稀有词在单站点可能被丢弃，但合并频次达到阈值后进入统一词表。
// 排序规则与 src/text/lexicon.js 完全一致，保证与整批集中训练得到同一个词表和编号。
export function federateVocabulary(reports, minOccurrences = 1) {
  if (!Array.isArray(reports) || reports.length === 0) throw new RangeError('At least one site report is required');
  if (!Number.isInteger(minOccurrences) || minOccurrences < 1) throw new RangeError('Invalid minimum occurrence');
  const occurrences = new Map();
  const documents = new Map();
  for (const report of reports) {
    if (!report || !Array.isArray(report.terms)) throw new RangeError('Invalid site frequency report');
    for (const entry of report.terms) {
      if (typeof entry?.term !== 'string' || !Number.isInteger(entry.occurrences) || entry.occurrences < 1) {
        throw new RangeError('Invalid frequency entry');
      }
      occurrences.set(entry.term, (occurrences.get(entry.term) ?? 0) + entry.occurrences);
      documents.set(entry.term, (documents.get(entry.term) ?? 0) + (entry.documents ?? 0));
    }
  }
  const tokens = Object.freeze([...occurrences.keys()]
    .filter((term) => occurrences.get(term) >= minOccurrences)
    .sort());
  if (tokens.length < 1 || tokens.length > 20000) throw new RangeError('Expected 1–20000 retained terms');
  const index = new Map(tokens.map((term, id) => [term, id]));
  return Object.freeze({
    tokens,
    index,
    minOccurrences,
    siteCount: reports.length,
    documentCount: reports.reduce((sum, report) => sum + report.siteDocuments, 0),
    globalFrequency: Object.freeze(new Map(tokens.map((term) => [term, occurrences.get(term)]))),
    documentFrequency: Object.freeze(new Map(tokens.map((term) => [term, documents.get(term)]))),
  });
}

// 站点在本地按统一词表编码，原文和未登录词序列不出站点。
export function encodeLocally(documents, vocabulary) {
  const index = vocabulary.index;
  return documents.map((document) => {
    const symbols = [];
    let omitted = 0;
    for (const word of terms(document.text)) {
      const id = index.get(word);
      if (id === undefined) omitted++;
      else symbols.push(id);
    }
    return Object.freeze({ id: document.id, symbols: Object.freeze(symbols), omitted });
  });
}
