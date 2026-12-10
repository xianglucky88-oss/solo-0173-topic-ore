export function storageReport(counts) {
  const occupied = (rows) => rows.reduce((total, row) => total + row.size, 0);
  const documentCells = occupied(counts.byDoc);
  const wordCells = occupied(counts.byWord);
  return {
    documentCells, wordCells,
    denseCells: counts.totals.length * (counts.byDoc.length + counts.byWord.length),
    occupiedCells: documentCells + wordCells,
  };
}
