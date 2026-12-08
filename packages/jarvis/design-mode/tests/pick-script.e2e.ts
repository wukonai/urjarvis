/**
 * The picker script in Chromium: trusted pointer and key input settle one outcome, page-scripted input does not, and
 * the overlay leaves the page once the picker settles.
 */
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CANCEL_SCRIPT, HOST_ID, PICK_SCRIPT } from '../src/client/guest/script.ts'
import { readOutcome } from '../src/client/payload.ts'

const PAGE = `<!doctype html>
<title>Pricing</title>
<main>
  <h1>Plans</h1>
  <button class="cta" aria-label="Start trial">Start   trial
  now</button>
  <section id="card"><p>Fast and simple</p></section>
  <div id="widget"></div>
  <dialog id="modal"><button id="inside">Close</button></dialog>
</main>
<script>
  {
    const root = document.getElementById('widget').attachShadow({ mode: 'open' })
    root.innerHTML = '<span id="deep" style="display:inline-block;width:80px;height:20px">Deep</span>'
  }
</script>`

let browser: Browser
let page: Page

beforeAll(async () => {
  const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
  browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
  page = await browser.newPage({ viewport: { width: 800, height: 600 } })
})

afterAll(async () => {
  await browser.close()
})

beforeEach(async () => {
  await page.setContent(PAGE)
})

/** Arm the picker and wait for its overlay; the outcome stays pending until the picker settles. */
async function arm(): Promise<{ readonly outcome: Promise<unknown> }> {
  const outcome = page.evaluate(PICK_SCRIPT)
  await page.waitForSelector(`#${HOST_ID}`, { state: 'attached' })
  return { outcome }
}

async function clickAt(selector: string, modifiers: Array<'Shift' | 'Control' | 'Meta'> = []): Promise<void> {
  const box = await page.locator(selector).boundingBox()
  if (box === null) throw new Error(`${selector} has no box`)
  for (const key of modifiers) await page.keyboard.down(key)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  for (const key of modifiers) await page.keyboard.up(key)
}

const hostCount = async (): Promise<number> => await page.locator(`#${HOST_ID}`).count()

describe('the picker script in Chromium', () => {
  it('returns the clicked element without letting the page see the click, then removes its overlay', async () => {
    await page.evaluate(() => {
      Object.assign(window, { clicks: 0 })
      document.querySelector('.cta')?.addEventListener('click', () => { Object.assign(window, { clicks: 1 }) })
    })
    const { outcome: pending } = await arm()
    await clickAt('.cta')
    const outcome = readOutcome(await pending)
    expect(outcome).toMatchObject({
      kind: 'picked',
      additive: false,
      payload: {
        page: { title: 'Pricing' },
        target: { tagName: 'button', textSnippet: expect.stringContaining('Start') as string, accessibility: { role: 'button', accessibleName: 'Start trial' } },
      },
    })
    if (outcome?.kind !== 'picked') throw new Error('expected a pick')
    expect(await page.locator(outcome.payload.target.selector).evaluate(element => element.getAttribute('class'))).toBe('cta')
    expect(await page.evaluate(() => Reflect.get(window, 'clicks') as number)).toBe(0)
    expect(await hostCount()).toBe(0)
  })

  it('marks a pick with a modifier key as additive', async () => {
    const { outcome: pending } = await arm()
    await clickAt('#card p', ['Shift'])
    expect(readOutcome(await pending)).toMatchObject({ kind: 'picked', additive: true, payload: { target: { tagName: 'p' } } })
  })

  it('reaches into open shadow roots', async () => {
    const { outcome: pending } = await arm()
    await clickAt('#deep')
    expect(readOutcome(await pending)).toMatchObject({ kind: 'picked', payload: { target: { tagName: 'span', textSnippet: 'Deep' } } })
  })

  it('settles as cancelled on Escape and on the cancel script', async () => {
    const escaped = await arm()
    await page.keyboard.press('Escape')
    expect(await escaped.outcome).toEqual({ kind: 'cancelled' })
    expect(await hostCount()).toBe(0)
    const cancelled = await arm()
    await page.evaluate(CANCEL_SCRIPT)
    expect(await cancelled.outcome).toEqual({ kind: 'cancelled' })
  })

  it('cancels a picker armed earlier in the page when armed again', async () => {
    const { outcome: first } = await arm()
    const second = page.evaluate(PICK_SCRIPT)
    expect(await first).toEqual({ kind: 'cancelled' })
    await clickAt('h1')
    expect(readOutcome(await second)).toMatchObject({ kind: 'picked', payload: { target: { tagName: 'h1' } } })
    expect(await hostCount()).toBe(0)
  })

  it('ignores clicks and keys that page code sends', async () => {
    const { outcome: pending } = await arm()
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>('.cta')?.click()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(await hostCount()).toBe(1)
    await clickAt('h1')
    expect(readOutcome(await pending)).toMatchObject({ kind: 'picked', payload: { target: { tagName: 'h1' } } })
  })

  it('picks inside a modal dialog above the overlay', async () => {
    await page.evaluate(() => { document.querySelector<HTMLDialogElement>('#modal')?.showModal() })
    const { outcome: pending } = await arm()
    await clickAt('#inside')
    expect(readOutcome(await pending)).toMatchObject({ kind: 'picked', payload: { target: { tagName: 'button', textSnippet: 'Close' } } })
    expect(await page.evaluate(() => document.querySelector<HTMLDialogElement>('#modal')?.open)).toBe(true)
  })
})
