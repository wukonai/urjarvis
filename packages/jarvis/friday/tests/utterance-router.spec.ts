import { describe, expect, it } from 'vitest'
import {
  buildRouterMessages,
  cleanTranscript,
  fallbackRouteDecision,
  formatFridayReply,
  isStopUtterance,
  parseRouterDecision,
  precheckUtterance,
  stripMarkdownFormatting,
} from '../src/utterance-router.ts'

describe('utterance-router', () => {
  it('handles noise tags, stop phrases, and both Friday and Jarvis wake words with trailing punctuation', () => {
    expect(cleanTranscript('[BLANK_AUDIO]')).toBe('')
    expect(cleanTranscript('  (cough)  你好，星期五。  ')).toBe('你好，星期五。')

    expect(isStopUtterance('停')).toBe(true)
    expect(isStopUtterance('星期五，停下！')).toBe(true)
    expect(isStopUtterance('Stop listening to music')).toBe(false)

    expect(precheckUtterance('你好，星期五。', 'natural')).toEqual({
      kind: 'wake-only',
      wokeByName: true,
      cleaned: '你好，星期五。',
    })
    expect(precheckUtterance('你好，贾维斯。', 'natural')).toEqual({
      kind: 'wake-only',
      wokeByName: true,
      cleaned: '你好，贾维斯。',
    })
    expect(precheckUtterance('Hey Friday!', 'wakeword')).toEqual({
      kind: 'wake-only',
      wokeByName: true,
      cleaned: 'Hey Friday!',
    })
  })

  it('rejects fillers and unwoken speech in wakeword mode cleanly', () => {
    expect(precheckUtterance('啧啧啧。', 'natural')).toEqual({
      kind: 'ignored',
      commandText: '啧啧啧。',
      wokeByName: false,
      ignoreReason: 'filler',
    })
    expect(precheckUtterance('打开浏览器', 'wakeword')).toEqual({
      kind: 'ignored',
      commandText: '打开浏览器',
      wokeByName: false,
      ignoreReason: 'wakeword',
    })
    expect(precheckUtterance('星期五，打开浏览器', 'wakeword')).toEqual({
      kind: 'needs-route',
      commandText: '打开浏览器',
      wokeByName: true,
    })
  })

  it('routes target-free scroll commands directly in Tier 1 while keeping targeted commands for Freefall', () => {
    expect(precheckUtterance('往下滚动两下。', 'natural')).toMatchObject({
      kind: 'fast-instant',
      commandText: '往下滚动两下。',
    })
    expect(precheckUtterance('上上滚动两下。', 'natural')).toMatchObject({
      kind: 'fast-instant',
    })
    expect(precheckUtterance('把左边的反重力软件往下滚动两下', 'natural')).toMatchObject({
      kind: 'needs-route',
    })
    expect(precheckUtterance('左边的反重力软件最小化。', 'natural')).toMatchObject({
      kind: 'needs-route',
    })
  })

  it('builds OS-aware and unified-history Tier-2 prompts and parses JSON cleanly', () => {
    const msgs = buildRouterMessages({
      commandText: '你没有最小化呀。',
      wokeByName: false,
      listeningMode: 'natural',
      executionMode: 'drive',
      platform: 'darwin',
      recentEntries: [
        {
          commandText: '把左边的反重力软件最小化',
          status: 'done',
          route: 'vision',
          mode: 'drive',
          reply: '已将左边的 Antigravity 窗口最小化',
        },
      ],
    })
    expect(msgs[0]?.content).toContain('macOS')
    expect(msgs[0]?.content).toContain('实控 (drive)')
    expect(msgs[0]?.content).toContain('Antigravity')

    const parsed = parseRouterDecision(
      '```json\n{"action":"chat","reply":"刚才我尝试用**Cmd+M**最小化了 **Antigravity**。"}\n```',
      {
        commandText: '你没有最小化呀。',
        wokeByName: false,
        withinFollowUpWindow: true,
        wakeActive: false,
      },
    )
    expect(parsed).toEqual({
      action: 'chat',
      reply: '刚才我尝试用Cmd+M最小化了 Antigravity。',
    })

    // Explicit wake word prevents bystander ignore even if model mistakenly suggests ignore.
    const protectedWake = parseRouterDecision(
      '{"action":"ignore"}',
      {
        commandText: '把反重力软件最小化。',
        wokeByName: true,
        withinFollowUpWindow: false,
        wakeActive: false,
      },
    )
    expect(protectedWake).toEqual({
      action: 'desktop',
      desktopCommand: '把反重力软件最小化。',
    })
  })

  it('handles window verbs in deterministic fallback and marks dry-run unmistakably', () => {
    expect(stripMarkdownFormatting('按 **Cmd+H** 隐藏')).toBe('按 Cmd+H 隐藏')
    expect(fallbackRouteDecision('贾维斯，把反重力软件最小化', {
      wokeByName: true,
      withinFollowUpWindow: false,
      wakeActive: false,
    })).toEqual({
      action: 'desktop',
      desktopCommand: '贾维斯，把反重力软件最小化',
    })
    expect(fallbackRouteDecision('把左边的那个', {
      wokeByName: false,
      withinFollowUpWindow: false,
      wakeActive: false,
    })).toEqual({ action: 'incomplete' })

    expect(formatFridayReply('instant: scroll 512 320 0 240 (ok, simulated)', 'dry-run'))
      .toContain('[模拟演练]')
    expect(formatFridayReply('已最小化左边窗口', 'dry-run'))
      .toContain('[模拟演练]')
    expect(formatFridayReply('instant: scroll 512 320 0 240', 'drive'))
      .toBe('✓ 已向下滚动')
  })
})
