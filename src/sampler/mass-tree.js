// Updating a leaf recomputes its ancestors from their children. This makes the
// sums independent of update history and reproducible after checkpoint restore.
export function massTree(weights) {
  const width = 2 ** Math.ceil(Math.log2(weights.length));
  const nodes = new Float64Array(width * 2);
  nodes.set(weights, width);
  for (let i = width - 1; i > 0; i--) nodes[i] = nodes[i * 2] + nodes[i * 2 + 1];

  return {
    total: () => nodes[1],
    replace(topic, value) {
      let index = width + topic;
      nodes[index] = value;
      while (index > 1) {
        index >>= 1;
        nodes[index] = nodes[index * 2] + nodes[index * 2 + 1];
      }
    },
    select(target) {
      let index = 1;
      while (index < width) {
        const left = index * 2;
        if (target < nodes[left] || nodes[left + 1] === 0) index = left;
        else { target -= nodes[left]; index = left + 1; }
      }
      return index - width;
    },
  };
}
