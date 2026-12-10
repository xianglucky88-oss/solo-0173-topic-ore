export function terms(text) {
  if (typeof text !== 'string' || text.length > 250000) throw new RangeError('Invalid document text');
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
}
