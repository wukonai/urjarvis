---
description: "The URJARVIS profile layer over dsh-base and dsh-web-app: brand, BYOK model settings, Office, browser and multi-computer workflow rows, with phone-account sign-in and telemetry turned off."
kind: "package-bundle"
---

# @urjarvis/dsh-jarvis-bundle

English | [中文](README.zh.md)

## Summary

This bundle turns the desktop profile into URJARVIS (贾维斯). The desktop loads `dsh-base`, then `dsh-web-app`, then the upstream optional `@deepseek-ai/dsh-experimental-forge-bundle` (worktrees, the Changes view, pull request status), then this bundle; later rows replace earlier rows with the same id, so the upstream bundles stay unchanged. It applies the URJARVIS brand, keeps BYOK model configuration enabled on the Models page, turns off phone-account gates and telemetry, and adds browser, Office, worktree-worker, issue-intake, review-loop, design-mode, and multi-computer dispatch tools. Only the URJARVIS desktop profile (`apps/desktop/src/jarvis-brand.ts`) loads it.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

`apps/desktop/src/project-manager.ts` appends the bundles named by `bundles` in `apps/desktop/src/jarvis-brand.ts` after the upstream Web bundles, and `apps/desktop/src/jarvis-profile-bundles.ts` adds a brand bundle once to a profile created before a release listed it. This bundle's `cordis.patch.yml` changes these rows:

- **Brand.** It turns off `ui-brand-official` and loads `@urjarvis/dsh-client-ui-brand-jarvis` instead.
- **Telemetry.** It turns off DeepSeek's telemetry rows: `session-telemetry-otel`, `desktop-product-telemetry` and `product-analytics`.
- **Account and models (BYOK + dual-region Cloud).** It turns off DeepSeek's phone-account sign-in rows (`deepseek-account`, `llm-deepseek-account`, `web-search-deepseek`, `ui-settings-account`, `ui-account-notifications`), keeps `ui-settings-models` (`credentialOnboarding: false`), `llm-pi-ai`, `llm-deepseek`, and `web-deepseek-api` enabled for full BYOK model configuration in **Settings → Models**, and mounts `@urjarvis/dsh-account` (`urjarvis-account`) plus `@urjarvis/dsh-llm-urjarvis` (`llm-urjarvis`) for optional dual-region URJARVIS Cloud access (`wukonai.com` Global OAuth 2.0 + PKCE and `wukonai.cn` Mainland China SMS/phone) with zero forced login on startup.
- **Browser.** It loads `browser-use` and `@urjarvis/dsh-browser-urjarvis`, which runs DeepSeek's Playwright provider on the computer's own Edge or Chrome and downloads nothing.
- **Office.** It loads `@urjarvis/dsh-genoffice`, GenOffice's docx, xlsx and pptx tools from its bundled pack. DeepSeek's `office_render` and `office_convert` stay the way to look at pages and to convert to PDF.
- **Workers.** It loads `@urjarvis/dsh-worktree-workers`, whose `delegate_in_worktree` tool starts a worker agent in its own Git worktree and branch. It uses the forge bundle's worktree service, so the tool is absent when the forge bundle is off.
- **Review loop.** It loads `@urjarvis/dsh-review-loop`, which adds a button to each open pull request card of the Session panel. The button puts the broken checks, with excerpts of the failed GitHub Actions job logs, or the unresolved review threads into the chat input for the Session's agent. A button in the changes view of the Session's checkout drafts a commit message or a new change request with the Session's current model and puts it into the empty chat input for the user to check and send. Line notes saved in the same view stay in the Session's log under their lines, go to the agent as one message, and turn handled when the agent's turn completes. It uses the forge bundle's forge services and forge panel, so it does not load when the forge bundle is off.
- **Task intake.** It loads `@urjarvis/dsh-task-intake`, which adds an Issues page to the sidebar. The page lists the open GitHub issues of a Workspace's repository through the user's `gh`, or the open Linear issues of a personal API key the user connects on the page. Start opens the Workspace's new Session with a worktree request on a branch named after the issue (Linear's own branch name for a Linear issue), the issue as the title, and a first message with the issue URL drafted in the input for the user to send. It uses the forge bundle's forge services and forge panel, so it does not load when the forge bundle is off.
- **Design mode.** It loads `@urjarvis/dsh-design-mode`, which adds a pick button to the composer in the Desktop app. The button arms Orca's element picker in the page the right sidebar browser shows; a clicked element enters the composer as a quote with the page URL, selector, React source location, and text, and the user's comment follows it. The Web app's sidebar browser cannot be scripted, so the Web composer has no button.
- **Remote workers.** It loads `@urjarvis/dsh-remote-workers`, which pairs this computer with others on the local network or an overlay network (such as Tailscale) for cross-computer dispatch, accessible from the sidebar **Multi-computer dispatch** page, the composer dispatch menu, and **Settings → Other computers**. Accepting tasks from paired computers stays off until the user turns it on; only then does it listen, on port 47615. While a computer is paired, the `dispatch_to_computer` tool sends it tasks, which run there as Sessions in new worktrees of the same repository while borrowing the sending Session's model without exposing API keys.

-----

<a id="model-experience"></a>
## Model Experience

### Service and model identity

#### What the model sees

The profile omits the default Harness identity and expands `{{model}}` to the selected model ID.

##### URJARVIS persona

```markdown
You are 贾维斯智能体 (URJARVIS Agent), a coding agent. The selected model is `{{model}}`. When asked what you are or what model you use, name the selected model and explain that 贾维斯智能体 provides the service. Do not guess the upstream model or provider behind a model alias.
```

#### Token effect

The persona and selected model ID replace the two default identity sentences in each request.

#### KV Cache effect

The rendered persona stays stable for the same model selection. A different model ID changes the prompt near its start and may invalidate prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The companion URJARVIS Bot (`jarvis/bot/`) runs as its own service stack rather than a Cordis row inside this Desktop bundle.

-----

<a id="dev-note"></a>
### Dev Note

`tests/patch.spec.ts` stacks the four patch files in load order and checks the rows that result, including that every row id occurs once.
