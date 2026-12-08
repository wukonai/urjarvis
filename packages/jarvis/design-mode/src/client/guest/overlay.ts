/**
 * Picker script part, page world: the hover outline and label, one pick per arming, and cancellation by Escape or by
 * the cancel event. Closes the closure the foundation part opens and evaluates to a promise of the outcome. Adapted from
 * Orca `src/main/browser/element-grab/grab-guest-overlay-script.ts` at commit 4db0a2f4 (MIT, Copyright (c) 2026
 * Lovecast Inc., see `LICENSE-ORCA`): the overlay host, the hit test, and the press capture follow it; the arm-once
 * outcome, Escape, the cancel event, and the label placement are this package's.
 */

/** Window event that cancels every armed picker in the page; its detail is ignored. */
export const CANCEL_EVENT = 'urjarvis-design-mode-cancel'

/** Id of the overlay host element while a picker is armed. */
export const HOST_ID = '__urjarvis-design-mode-host'

/** The closing part of the picker script: overlay, hit test, press capture, and the outcome promise. */
export const GRAB_GUEST_OVERLAY_SCRIPT = `
  // A picker armed earlier in this page settles as cancelled before this one takes the pointer.
  window.dispatchEvent(new CustomEvent(${JSON.stringify(CANCEL_EVENT)}));

  var host = document.createElement('div');
  host.id = ${JSON.stringify(HOST_ID)};
  host.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:all;cursor:crosshair;';
  document.documentElement.appendChild(host);
  var shadow = host.attachShadow({ mode: 'closed' });

  // The top layer paints the outline above modal dialogs, popovers and fullscreen elements.
  var overlay = document.createElement('div');
  overlay.popover = 'manual';
  overlay.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;';
  shadow.appendChild(overlay);

  // A light border and dark shadow keep the outline legible on arbitrary page backgrounds.
  var highlightBox = document.createElement('div');
  highlightBox.style.cssText = 'position:fixed;border:2px solid rgba(255,255,255,0.9);border-radius:3px;pointer-events:none;display:none;background:rgba(255,255,255,0.08);box-shadow:0 0 0 1px rgba(0,0,0,0.3),0 2px 8px rgba(0,0,0,0.15);';
  overlay.appendChild(highlightBox);

  var hoverLabel = document.createElement('div');
  hoverLabel.style.cssText = 'position:fixed;padding:3px 8px;background:rgba(30,30,30,0.92);color:#e5e5e5;font:11px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;border-radius:4px;pointer-events:none;white-space:nowrap;display:none;max-width:300px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
  overlay.appendChild(hoverLabel);

  var currentEl = null;

  function updateHighlight(el) {
    if (!el || el === document.documentElement || el === document.body) {
      highlightBox.style.display = 'none';
      hoverLabel.style.display = 'none';
      currentEl = null;
      return;
    }
    currentEl = el;
    var rect = el.getBoundingClientRect();
    highlightBox.style.left = rect.x + 'px';
    highlightBox.style.top = rect.y + 'px';
    highlightBox.style.width = rect.width + 'px';
    highlightBox.style.height = rect.height + 'px';
    highlightBox.style.display = 'block';

    var role = el.getAttribute('role');
    var text = getBoundedText(el, 40);
    if (text.length > 40) text = text.slice(0, 37) + '...';
    var parts = [el.tagName.toLowerCase()];
    if (role) parts.push('role=' + role);
    if (text) parts.push('"' + text + '"');
    parts.push(Math.round(rect.width) + 'x' + Math.round(rect.height));
    hoverLabel.textContent = parts.join('  ');
    // Shown before placing, so its size is measurable: above the element when it fits, else below, inside the viewport.
    hoverLabel.style.display = 'block';
    var width = hoverLabel.offsetWidth;
    var height = hoverLabel.offsetHeight;
    var top = rect.y - height - 4 >= 0 ? rect.y - height - 4 : Math.min(rect.y + rect.height + 4, window.innerHeight - height);
    var left = Math.max(0, Math.min(rect.x, window.innerWidth - width));
    hoverLabel.style.left = left + 'px';
    hoverLabel.style.top = Math.max(0, top) + 'px';
  }

  function hitAt(x, y) {
    // Exclude the overlay from hit testing to find the page element underneath.
    host.style.pointerEvents = 'none';
    var el = document.elementFromPoint(x, y);
    // Document hit-testing stops at a shadow host; closed roots stay opaque.
    // Page code can shadow shadowRoot (e.g. a form control named "shadowRoot"); keep the deepest real hit.
    try {
      while (el && el.shadowRoot) {
        var inner = el.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === el) break;
        el = inner;
      }
    } catch (err) {
    } finally {
      host.style.pointerEvents = 'all';
    }
    return el;
  }

  function onPointerMove(e) {
    var el = hitAt(e.clientX, e.clientY);
    if (el) requestAnimationFrame(function() { if (host.isConnected) updateHighlight(el); });
  }

  // Later top-layer content stacks above the outline until it is shown again.
  function raiseOverlay(e) {
    if (e.type === 'toggle' && e.newState !== 'open') return;
    overlay.hidePopover();
    overlay.showPopover();
  }

  var settle = null;
  // Top-layer content covers the host and a modal dialog makes it inert, so the page gets that input directly.
  var PRESS_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'auxclick', 'click', 'contextmenu'];
  function onPress(e) {
    // Page-scripted clicks and keyboard activation (click detail 0, contextmenu button -1) keep their default.
    if (!e.isTrusted || (e.type === 'click' && e.detail === 0) || (e.type === 'contextmenu' && e.button === -1)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type !== 'click') return;
    var el = hitAt(e.clientX, e.clientY) || currentEl;
    if (!el || el === document.documentElement || el === document.body) return;
    var payload;
    try {
      payload = extractPayload(el);
    } catch (error) {
      settle({ kind: 'failed', reason: String(error && error.message || error) });
      return;
    }
    settle({ kind: 'picked', additive: Boolean(e.shiftKey || e.metaKey || e.ctrlKey), payload: payload });
  }

  function onKeyDown(e) {
    if (!e.isTrusted || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    settle({ kind: 'cancelled' });
  }

  function onCancel() {
    settle({ kind: 'cancelled' });
  }

  function cleanup() {
    window.removeEventListener('mousemove', onPointerMove, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('toggle', raiseOverlay, true);
    window.removeEventListener('fullscreenchange', raiseOverlay, true);
    window.removeEventListener(${JSON.stringify(CANCEL_EVENT)}, onCancel);
    PRESS_EVENTS.forEach(function(type) { window.removeEventListener(type, onPress, true); });
    try { host.remove(); } catch (e) {}
  }

  // An async function returns an intrinsic Promise even when the page replaces global Promise.
  return (async function() {
    return await new Promise(function(resolve) {
      settle = function(outcome) {
        settle = function() {};
        cleanup();
        resolve(outcome);
      };
      overlay.showPopover();
      window.addEventListener('toggle', raiseOverlay, true);
      window.addEventListener('fullscreenchange', raiseOverlay, true);
      window.addEventListener('mousemove', onPointerMove, true);
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener(${JSON.stringify(CANCEL_EVENT)}, onCancel);
      PRESS_EVENTS.forEach(function(type) { window.addEventListener(type, onPress, true); });
    });
  })();
})()`
