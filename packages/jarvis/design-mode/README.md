---
description: "Design mode: in the Desktop app, a composer button picks an element in the right sidebar browser's page and adds it to the message as a quote with the page URL, the element's selector, React source location, and text, for the user to comment on."
kind: "package-reference"
---

# @urjarvis/dsh-design-mode

English | [中文](README.zh.md)

## Summary

This plugin brings Orca's design mode to the Desktop app. A pick button (从边栏浏览器选取元素) beside the composer's mode controls arms Orca's element picker in the page the right sidebar browser shows. The user hovers to see an outline, clicks an element, and the composer gets a quote with the page URL, selector, React source location, and text; the comment is what the user types after it. The URJARVIS bundle loads it as row `design-mode`.

## Table of Contents

- [Use this package](#use-this-package)
- [Pick elements](#pick-elements)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The URJARVIS bundle (`@urjarvis/dsh-jarvis-bundle`) enables the plugin. Its Host half does nothing; the browser half registers the button only when the page runs in the Desktop app with its sidebar browser bridge (`dshDesktop.browser`, protocol version 1). The Web app's sidebar browser shows pages in a cross-origin frame that no script of the app may enter, so the Web composer has no button. To load it without the bundle, add the row to a profile patch:

```yaml
plugins:
  $patch:
    - id: design-mode
      name: '@urjarvis/dsh-design-mode'
```

It has no configuration.

<a id="pick-elements"></a>
### Pick elements

Open the page in the right sidebar's browser tab, then press the button in the composer of the same Session. The button stays pressed while the picker is armed, and the page shows a crosshair, an outline around the element under the pointer, and a label with its tag, role, text, and size. A click adds that element to the composer as a quote and returns the keyboard to the composer for the comment. A click with Shift, Ctrl, or Cmd adds the element and keeps picking. Escape in the page, a second press of the button, a navigation of the page, or closing its tab stops picking. Clicks while picking do not reach the page.

Each quote shows the page address and the element in the composer and reaches the model as these lines, in a Markdown blockquote:

```text
**Browser element:** <Pricing> button "Start trial"
**URL:** https://shop.example/pricing
**Selector:** `main > section.plans > button.cta`
**Source:** src/components/Pricing.tsx:42:7
**Text:** "Start trial"
```

`Source` and the component names in angle brackets appear when the page is a React development build with source locations. `Selected text` replaces `Text` when the user selected text in the element. The URL keeps the scheme, host, and path only, and only for `http` and `https` pages.

The composer notices name the failures: no browser page in the active sidebar tab, a page that refused the script, an element the picker could not read, and a composer that does not accept a quote while it sends.

-----

<a id="model-experience"></a>
## Model Experience

### Picked element quotes

#### What the model sees

Nothing until the user sends the message. The message then carries each picked element as a Markdown blockquote with the lines above, followed by the user's own text. The plugin adds no tool, system prompt text, or session event of its own; the composer sends the quote as part of the user message, which the session log records. The picker in the page also collects computed styles, nearby text, and an HTML snippet; the browser half drops them, so only the fields above reach the message.

##### Example sent message

```markdown
> **Browser element:** <Pricing> button "Start trial"
> **URL:** https://shop.example/pricing
> **Selector:** `main > section.plans > button.cta`
> **Source:** src/components/Pricing.tsx:42:7
> **Text:** "Start trial"

Make this button the brand color.
```

#### Token effect

A quote is about 40 to 120 tokens, most of it the selector and text; the picker bounds the selector to 720 characters and the text to 220.

#### KV Cache effect

The quote is part of the newest user message, so it changes no earlier prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Desktop only.** The Web app's sidebar browser cannot be scripted, and the agent's own browser (`@deepseek-ai/dsh-browser-use`) has no page the user can see in the app.
- **One element per click, no region.** Orca's region capture and screenshot attachment are not ported; the quote carries text only.
- **Page world.** The picker runs where the page's own scripts run, so a page can change what it returns; the browser half keeps only the quoted fields, bounds each one, and drops unusual URLs.
- **Open shadow roots only.** The hit test enters open shadow roots; elements in closed shadow roots and in nested frames are picked as their host or frame element.
- **Escape needs the page focused.** Pressing the button moves focus into the page; after the user clicks back into the composer, Escape there does not stop picking, and the button does.
- **No automated Electron test.** `tests/pick-script.e2e.ts` runs the picker script in Chromium, and the jsdom tests cover the browser half with a stand-in guest element; the step from the button to Electron's `<webview>` was checked by hand in the Desktop app.

-----

<a id="dev-note"></a>
### Dev Note

`src/client/guest/` holds the picker script: the foundation, composed-tree, content, element-context, and React parts are copied from Orca's `src/main/browser/element-grab/` and `src/shared/browser/element-grab/` at commit `4db0a2f4` (MIT, Copyright (c) 2026 Lovecast Inc.; `LICENSE-ORCA` carries the license). `overlay.ts` follows Orca's overlay script and adds this package's arm-once outcome, Escape, the cancel event, and the label placement. The quote follows Orca's `browser-annotation-output.ts` without page details. The browser half finds the guest element as `webview[data-sidebar-browser-frame="webview"]` inside the active tab body `[data-sidebar-right-tab="<tab id>"]` of `@deepseek-ai/dsh-client-ui-sidebar-right`, both set by upstream packages this one does not change, and calls Electron's `executeJavaScript`. `tests/picker.client.spec.ts` pins that lookup and the picker's runs with a stand-in guest; `tests/mount.client.spec.tsx` pins the registration, the Desktop gate, and the button; `tests/quote.client.spec.ts` pins the accepted result fields and the quote text. `tests/pick-script.e2e.ts` runs in `pnpm run test:e2e`; where the installed Playwright browser does not match the workspace Playwright, set `DSH_PLAYWRIGHT_EXECUTABLE_PATH`.
