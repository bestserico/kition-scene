// The ruler and frame field when a manual seek ends playback. Run in the editor and the viewer.
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { createServer } from 'vite'

const which = process.argv[2] ?? 'chromium'
const server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: new URL('../vite.config.ts', import.meta.url).pathname, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
await server.listen()
const browser = await (which === 'webkit' ? webkit : chromium).launch()
const failed = []

async function check(viewer) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', (error) => failed.push(error.message))
  const role = viewer ? 'viewer' : 'editor'
  try {
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/dev.html${viewer ? '?role=viewer' : ''}`)
    const kit = page.frameLocator('#kit')
    await kit.locator('[data-testid="scene-viewport"][data-ready="true"]').waitFor({ timeout: 60000 })
    const timeline = kit.getByTestId('scene-timeline')
    const field = kit.getByTestId('scene-timeline-frame').locator('input')
    const ruler = kit.getByTestId('scene-timeline-ruler')
    const play = kit.getByTestId('scene-timeline-play')
    const head = kit.getByTestId('scene-timeline-playhead')
    const playing = async () => (await play.getAttribute('data-playing')) === 'true'
    const seek = async (frame) => {
      await field.fill(String(frame))
      await field.press('Enter')
    }
    // Deliver real animation callbacks with a fixed timestamp. The player stays between ticks:
    // no request is in flight when the click starts one. There is no second pointer move to
    // cover up a late pause restoring the old playhead.
    await timeline.evaluate(() => {
      const now = performance.now()
      const next = window.requestAnimationFrame.bind(window)
      window.requestAnimationFrame = (callback) => next(() => callback(now))
    })
    const settled = async () => {
      await timeline.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      await kit.locator('[data-testid="scene-timeline"][data-seeking]').waitFor({ state: 'hidden' })
    }
    const run = async (name, action, expected) => {
      if (await playing()) await play.click()
      await settled()
      await seek(18)
      await head.filter({ hasText: /^18$/ }).waitFor()
      await play.click()
      assert.ok(await playing(), 'playback started')
      await action()
      await settled()
      const state = await page.evaluate(async () => (await window.devHost.connection().ai.inspect({ origin: 'system' })).details.animation)
      const active = await playing()
      if (active || state.frame !== expected) {
        failed.push(`${role} ${name} expected ${expected}, got ${state.frame}, playing=${active}`)
        return
      }
      await head.filter({ hasText: new RegExp(`^${expected}$`) }).waitFor()
      console.log(`PASS ${role} ${name} (${which})`)
    }
    await run('single click', () => ruler.click({ position: { x: 3, y: 5 } }), 1)
    await run('typed frame', () => seek(12), 12)
    // The Timeline accepts plain numbers. A different spelling of the displayed frame
    // reports a completed entry even though the numeric value did not change.
    await run('confirm current frame', () => seek('18.0'), 18)
    await run('reject an invalid frame without stopping', async () => {
      await seek('1+17')
      assert.ok(await playing(), 'an invalid value does not seek')
      await play.click()
    }, 18)
    await run('discard an entry without stopping', async () => {
      await field.fill('18.0')
      await field.press('Escape')
      assert.ok(await playing(), 'cancelling an entry leaves playback alone')
      await play.click()
    }, 18)
    await run('seek after pause', async () => {
      await play.click()
      await seek(12)
    }, 12)
    await run('drag', async () => {
      const box = await ruler.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + 5)
      await page.mouse.down()
      await page.mouse.move(box.x + 3, box.y + 5, { steps: 4 })
      await page.mouse.up()
    }, 1)
    await run('Escape', async () => {
      await kit.locator('.kui-app').focus()
      await page.keyboard.press('Escape')
    }, 18)
    assert.equal(await page.evaluate(() => window.devHost.changes.filter((change) => change.dirty).length), 0)
  } finally {
    await context.close()
  }
}

try {
  await check(false)
  await check(true)
  assert.deepEqual(failed, [])
} finally {
  await browser.close()
  await server.close()
}
