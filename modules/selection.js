(function attachImageMetaSelection(globalScope) {
  // Pure multi-select logic for the image list. Keys are absolute image URLs;
  // `orderedKeys` is the current visible row order (after sort/filter/search).

  function toSet(value) {
    if (value instanceof Set) return new Set(value);
    if (Array.isArray(value)) return new Set(value);
    return new Set();
  }

  function toggle(selection, key) {
    const next = toSet(selection);
    if (!key) return next;
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  }

  // Inclusive range between anchor and target in visible order. A missing
  // anchor degrades to the target alone; a missing target yields nothing.
  function range(orderedKeys, anchorKey, targetKey) {
    const keys = Array.isArray(orderedKeys) ? orderedKeys : [];
    const targetIndex = keys.indexOf(targetKey);
    if (targetIndex < 0) return [];
    const anchorIndex = keys.indexOf(anchorKey);
    if (anchorIndex < 0) return [targetKey];
    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    return keys.slice(start, end + 1);
  }

  // Drop keys that are no longer visible (filtered out, rescanned away).
  function prune(selection, visibleKeys) {
    const visible = toSet(visibleKeys);
    const next = new Set();
    for (const key of toSet(selection)) {
      if (visible.has(key)) next.add(key);
    }
    return next;
  }

  function selectAll(orderedKeys) {
    return toSet(orderedKeys);
  }

  // Selected keys in visible order (for exports and copy actions).
  function inOrder(selection, orderedKeys) {
    const selected = toSet(selection);
    return (Array.isArray(orderedKeys) ? orderedKeys : []).filter((key) => selected.has(key));
  }

  // Row click reducer.
  // state: { selected: Set|Array, anchor: string }
  // click: { key, ctrl, shift, currentKey, orderedKeys }
  // Returns { selected: Set, anchor, plain }. `plain` means a normal click:
  // the caller shows details for `key` and the multi-selection is cleared.
  // The first Ctrl/Shift click on an empty selection includes the current
  // detail row, like a file manager's focused item.
  function applyClick(state, click) {
    const key = click?.key || "";
    const ordered = Array.isArray(click?.orderedKeys) ? click.orderedKeys : [];
    const ctrl = Boolean(click?.ctrl);
    const shift = Boolean(click?.shift);
    if (!ctrl && !shift) {
      return { selected: new Set(), anchor: key, plain: true };
    }

    const base = prune(state?.selected, ordered);
    const currentKey = click?.currentKey && ordered.includes(click.currentKey) ? click.currentKey : "";
    let anchor = base.size && ordered.includes(state?.anchor) ? state.anchor : (currentKey || key);
    if (!base.size && currentKey && currentKey !== key) base.add(currentKey);

    if (shift) {
      const span = range(ordered, anchor, key);
      const selected = ctrl ? new Set([...base, ...span]) : new Set(span);
      return { selected, anchor, plain: false };
    }

    const selected = toggle(base, key);
    anchor = key;
    return { selected, anchor, plain: false };
  }

  globalScope.ImageMetaSelection = {
    toggle,
    range,
    prune,
    selectAll,
    inOrder,
    applyClick
  };
})(globalThis);
