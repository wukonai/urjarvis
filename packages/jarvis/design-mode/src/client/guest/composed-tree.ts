/**
 * Picker script part, page world: walks the composed tree across shadow roots and slots. Copied from Orca
 * `src/shared/browser/element-grab/browser-composed-tree-script.ts` at commit 4db0a2f4 (MIT, Copyright (c) 2026
 * Lovecast Inc., see `LICENSE-ORCA`).
 */

// Why: page-named form controls (e.g. <form name="host">) shadow DOM properties in the page's
// world, so each value is type-checked before the walk follows it.
export const COMPOSED_TREE_SCRIPT = `  function composedParent(element) {
    var slot = element.assignedSlot;
    if (slot && slot.localName === 'slot') return slot;
    var parent = element.parentNode;
    if (parent && parent.nodeType === 11) return parent.host || null;
    return parent && parent.nodeType === 1 ? parent : null;
  }

  // Scroll events don't leave a shadow root, so trackers listen on each open root above the target.
  function shadowRootsAbove(element) {
    var roots = [];
    for (var node = element; node; node = composedParent(node)) {
      var parent = node.parentNode;
      if (parent && parent.nodeType === 11 && parent.host) roots.push(parent);
    }
    return roots;
  }
`
