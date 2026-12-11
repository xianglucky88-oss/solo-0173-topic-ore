import { terms } from '../text/terms.js';

// Each station keeps its raw documents local and publishes only a map of
// normalized term -> whole-station frequency. Merging every station's map
// yields the whole-batch frequency, which determines one identical vocabulary
// for all stations. The result equals the centralized lexicon built directly
// from the concatenated documents with the same minOccurrences.

export function localTermFrequencies(documents) {
  if (!Array.isArray(documents)) throw new RangeError('Expected local documents');
  const frequency = new Map();
  for (const document of documents) {
    if (typeof document?.id !== 'string' || !document.id) throw new RangeError('Invalid local document id');
    for (const token of terms(document.text)) frequency.set(token, (frequency.get(token) ?? 0) + 1);
  }
  return frequency;
}

export function mergeTermFrequencies(stationMaps) {
  if (!Array.isArray(stationMaps) || stationMaps.length < 1) throw new RangeError('Expected at least one station frequency map');
  const merged = new Map();
  for (const map of stationMaps) {
    if (!(map instanceof Map)) throw new RangeError('Station frequencies must be a Map');
    for (const [token, count] of map) {
      if (!Number.isInteger(count) || count < 1) throw new RangeError('Invalid station term frequency');
      merged.set(token, (merged.get(token) ?? 0) + count);
    }
  }
  return merged;
}

export function sharedLexicon(stationMaps, minOccurrences) {
  if (!Number.isInteger(minOccurrences) || minOccurrences < 1) throw new RangeError('Invalid minimum occurrence');
  const frequency = mergeTermFrequencies(stationMaps);
  const tokens = [...frequency.keys()].filter((token) => frequency.get(token) >= minOccurrences).sort();
  if (tokens.length < 1 || tokens.length > 20000) throw new RangeError('Expected 1–20000 retained terms');
  return Object.freeze(tokens);
}

// Encode one station's documents against the shared vocabulary. Raw text never
// leaves the station; only the retained symbol sequences are used locally.
export function encodeLocal(documents, tokens) {
  const index = new Map(tokens.map((token, id) => [token, id]));
  return documents.map((document) => {
    const words = terms(document.text);
    const symbols = [];
    let omitted = 0;
    for (const word of words) {
      const id = index.get(word);
      if (id === undefined) omitted++;
      else symbols.push(id);
    }
    return { id: document.id, symbols, omitted };
  });
}
