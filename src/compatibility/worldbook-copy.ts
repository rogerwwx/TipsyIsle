const skeletons = new WeakMap<object[], object[]>();

/** Host snapshots are immutable; body strings need not cross the clone boundary. */
export function copyHelperEntries(entries: Record<string, any>[]) {
    let skeleton = skeletons.get(entries);
    if (!skeleton) {
        if (entries.some(entry => typeof entry?.content !== 'string')) return structuredClone(entries);
        skeleton = entries.map(entry => ({ ...entry, content: '' }));
        skeletons.set(entries, skeleton);
    }
    const copy = structuredClone(skeleton) as Record<string, any>[];
    for (let index = 0; index < copy.length; index++) copy[index].content = entries[index].content;
    return copy;
}
