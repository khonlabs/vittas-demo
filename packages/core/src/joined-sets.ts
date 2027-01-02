/** Puts items into sets. Two sets with an item in common are one. */
export function joinedSets<T>() {
  const parents = new Map<T, T>()

  function rootOf(item: T) {
    let root = item
    for (
      let parent = parents.get(root);
      parent !== undefined && parent !== root;
      parent = parents.get(root)
    ) {
      // Halves the way for the next one who asks
      parents.set(root, parents.get(parent) ?? parent)
      root = parent
    }
    return root
  }

  return {
    join(items: T[]) {
      for (const item of items) parents.set(rootOf(item), rootOf(items[0]!))
    },
    isJoined: (one: T, other: T) => rootOf(one) === rootOf(other),
    /** Every set, also those with a single item */
    all: () => [...Map.groupBy(parents.keys(), rootOf).values()],
  }
}
