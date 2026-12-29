import { question as readerQuestion, body as readerBody } from './reading-fixture.mjs'
// End-to-end checks against the bundled UI, application Worker, HTTPS, a real
// workerd SQLite object and its live WebSocket. Identity and inference use offline fixtures.
import { pairs } from './search-fixture.mjs'
import { compareCollection } from '../shared/collection.ts'
import { chromium, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, mkdirSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
const listener = createServer()
listener.listen(0, '127.0.0.1')
await once(listener, 'listening')
const port = listener.address().port
listener.close()
await once(listener, 'close')
const origin = 'https://127.0.0.1:' + port
const app = origin + '/app/'
const child = spawn(process.execPath, ['test/ui-server.mjs'], {
  env: { ...process.env, UI_PORT: String(port), POGGLE_TEST_AI: '1' },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const errors = []
const captures = 'generated/browser'
const access = '__Host-poggle-session'
const withMedia = existsSync('generated/site/icon.png')
const button = (node, name) => node.getByRole('button', { name, exact: true })
const heading = (node, name) => node.getByRole('heading', { name, exact: true })
const field = (node, name) => node.getByLabel(name, { exact: true })
const dialog = (node) => node.getByRole('dialog')
const click = async (node, name) => button(node, name).first().click()
const show = async (node, name) => expect(heading(node, name).first()).toBeVisible({ timeout: 8000 })
const shot = (page, name) =>
  page.screenshot({ path: captures + '/' + name + '.png', animations: 'disabled' })
const stage = (name) => console.log('ok', name)
let focused, browser, ready
mkdirSync(captures, { recursive: true })
async function newPage(role, width = 1366, height = 900) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width, height },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  if (role)
    await context.addCookies([
      {
        name: access,
        url: origin + '/',
        value: 'demo.' + role,
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
      },
    ])
  const p = await context.newPage()
  p.setDefaultTimeout(7000)
  p.on('dialog', async (d) => {
    if (d.type() === 'confirm' || d.type() === 'beforeunload') await d.accept()
    else {
      errors.push('Unexpected dialog')
      await d.dismiss()
    }
  })
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', async (r) => {
    if (r.status() >= 400 && new URL(r.url()).origin === origin) {
      let code, op
      try {
        code = (await r.json()).error?.code
        op = r.request().postDataJSON()?.op
      } catch {}
      const msg = [r.status(), new URL(r.url()).pathname, op, code].join(' ')
      console.error('Request error', msg)
      errors.push(msg)
    }
  })
  return p
}
async function go(p, path) {
  focused = p
  await p.goto(app + path)
  await p.locator('#workspace-content h1').first().waitFor({ state: 'visible' })
}
async function waitLive(p) {
  await expect(p.getByRole('button', { name: /^Notifications/ }).first()).toHaveAttribute('title', /live/, {
    timeout: 12000,
  })
}
async function save(p, name = 'Save changes') {
  const promise = p.waitForResponse(
    async (r) => r.url().endsWith('/command') && r.request().postData()?.includes('.save"'),
  )
  await click(p, name)
  const r = await promise
  assert.equal(r.status(), 200)
  await expect(p.getByText('Up to date')).toBeVisible()
}
async function formSubmit(p, name) {
  const dlg = dialog(p)
  await click(dlg, name)
  await expect(dlg).toBeHidden({ timeout: 6500 })
}
async function fit(p, at) {
  const size = await p.evaluate(() => [
    document.body.scrollWidth,
    innerWidth,
    document.querySelector('main').scrollWidth,
    document.querySelector('main').clientWidth,
  ])
  assert.ok(
    size[0] <= size[1] && size[2] <= size[3] + 2,
    'Horizontal overflow at ' + at + ' ' + size.join(' '),
  )
}
async function checkRunnerConfig(p, project, small = false) {
  await go(p, 'settings/agents?tab=fleet&scope=' + project)
  await expect(field(p, 'Executor profile')).toBeVisible()
  await expect(field(p, 'Runner project')).toHaveValue(project)
  await go(p, 'settings/agents')
  const snippet = p.locator('pre.code-block').first()
  await expect(snippet).toContainText('POGGLE_TOKEN')
  await click(p, 'Node')
  await field(p, 'Runner project').selectOption('')
  await expect(snippet).toHaveCount(0)
  await field(p, 'Runner project').selectOption(project)
  await expect(snippet).toContainText('POGGLE_TRANSPORT=mcp')
  await expect(snippet).toContainText('POGGLE_PROJECT=' + project)
  await expect(snippet).not.toContainText('TOKEN=')
  await click(p, 'Project API')
  await expect(snippet).toContainText('POGGLE_TRANSPORT=api')
  const apiEnvironment = await snippet.innerText()
  await click(p, 'Admetos team')
  await expect(button(p, 'Project API')).toHaveCount(0)
  await expect(button(p, 'With report')).toHaveCount(0)
  await expect(snippet).toContainText('POGGLE_TEAM=admetos')
  await expect(snippet).toContainText('POGGLE_ORG=org_acme')
  await expect(p.getByText(/no confirmed team connection/)).toBeVisible()
  await expect(p.getByText(/node --env-file=runner.env/)).toBeVisible()
  await snippet.evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await fit(p, 'team configuration')
  await shot(p, small ? 'mobile-team-runner' : 'team-runner')
  await click(p, 'HTTP body')
  const data = JSON.parse(await snippet.innerText())
  assert.equal(data.params.name, 'admetos_call')
  assert.equal(data.params.arguments.name, 'poggle_view')
  assert.equal(data.params.arguments.arguments.scope.project, project)
  await click(p, 'Codex')
  await expect(snippet).toContainText('https://admetos.si/mcp/admetos')
  await expect(snippet).toContainText('ADMETOS_MCP_TOKEN')
  await expect(snippet).not.toContainText('POGGLE_TOKEN')
  await click(p, 'Direct')
  await expect(snippet).toContainText('mcp/apps/poggle')
  await expect(snippet).not.toContainText('ADMETOS_MCP_TOKEN')
  await click(p, 'Fleet')
  await expect(field(p, 'Executor profile')).toBeVisible()
  await field(p, 'Executor profile').fill('ledger-v1')
  await field(p, 'Task skill').fill('ledger')
  await field(p, 'Parallel slots').fill('2')
  await field(p, 'Verification standard').selectOption({ label: 'Release check · v1 · release' })
  const downloadProfile = button(p, 'Download profile')
  await expect(downloadProfile).toBeVisible()
  await field(p, 'Parallel slots').fill('129')
  await expect(downloadProfile).toHaveCount(0)
  await field(p, 'Parallel slots').fill('2')
  await expect(downloadProfile).toBeVisible()
  if (process.env.POGGLE_FLOW === 'gateway') await expect(p.getByText(/1 of 2 slots matched/)).toBeVisible()
  await field(p, 'Task skill').fill('unlisted')
  await expect(p.getByText('No ready tasks match this skill and standard.')).toBeVisible()
  await field(p, 'Task skill').fill('ledger')
  await expect(downloadProfile).toBeVisible()
  const spec = p.waitForEvent('download')
  await downloadProfile.click()
  const dataFile = await spec
  const profile = JSON.parse(readFileSync(await dataFile.path(), 'utf8'))
  assert.equal(dataFile.suggestedFilename(), 'poggle-fleet-ledger-v1.json')
  const { Poggle, fleetOptions, fleetProfileDigest, approvedFleetOptions } =
    await import('../generated/site/skills/poggle/scripts/poggle.mjs')
  const config = new Poggle({
    transport: 'mcp',
    token: 'short-lived-synthetic-fixture',
    project,
    org: 'org_acme',
  })
  const parsed = fleetOptions(config, profile)
  assert.deepEqual(parsed.slots, [{ skills: ['ledger'] }, { skills: ['ledger'] }])
  assert.equal(parsed.match.suites[0].slug, 'release')
  assert.equal(parsed.maxWallMs, 300000)
  assert.equal(parsed.maxJobs, 8)
  assert.throws(() => fleetOptions(config, { ...profile, token: 'unused' }), { code: 'invalid_profile' })
  assert.throws(() => fleetOptions(config, { ...profile, project: 'another' }), { code: 'scope_changed' })
  await p
    .getByRole('region', { name: 'Fleet profile' })
    .evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await fit(p, 'fleet profile')
  await shot(p, small ? 'mobile-fleet-config' : 'fleet-config')
  const panel = p.getByRole('region', { name: 'Fleet profile' })
  await click(panel, 'Mixed skills')
  await expect(field(panel, 'Group 1 skills')).toHaveValue('ledger')
  await expect(field(panel, 'Parallel slots')).toHaveAttribute('readonly', '')
  await click(panel, 'Add group')
  await expect(field(panel, 'Group 2 skills')).toBeFocused()
  await expect(downloadProfile).toHaveCount(0)
  await field(panel, 'Group 2 skills').fill('ledger')
  await expect(panel.getByRole('alert')).toContainText('Same skills as group 1')
  await expect(panel.locator('.fleet-coverage')).toHaveCount(0)
  await field(panel, 'Executor profile').fill('')
  await field(panel, 'Group 1 skills').fill('ledger, verify')
  await field(panel, 'Group 2 skills').fill('publish')
  await field(panel, 'Group 2 slots').fill('2')
  await expect(downloadProfile).toHaveCount(0)
  await panel.locator('.fleet-coverage summary').click()
  await expect(panel.locator('.fleet-coverage')).toContainText('All 3 skills')
  await expect(panel.locator('.fleet-coverage')).toContainText(
    'ledger, verify need 2 slots but share only 1.',
  )
  await panel.locator('.fleet-coverage').evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await fit(p, 'shared backup before configuring a runner')
  await shot(p, small ? 'mobile-fleet-backup' : 'fleet-backup')
  await panel.locator('.fleet-coverage summary').click()
  await field(panel, 'Executor profile').fill(profile.profile)
  await field(panel, 'Group 1 skills').fill('ledger')
  await field(panel, 'Group 2 skills').fill('verify, ledger')
  await field(panel, 'Group 2 slots').fill('129')
  await expect(downloadProfile).toHaveCount(0)
  await field(panel, 'Group 2 slots').fill('1')
  await expect(downloadProfile).toBeVisible()
  await expect(field(panel, 'Parallel slots')).toHaveValue('3')
  await expect(panel.getByRole('list', { name: 'First batch by group' }).locator('li')).toHaveCount(2)
  const capture = p.waitForEvent('download')
  await downloadProfile.click()
  const mixed = JSON.parse(readFileSync(await (await capture).path(), 'utf8'))
  assert.equal(mixed.type, 'poggle.fleet.v2')
  assert.deepEqual(mixed.groups, [
    { skills: ['ledger'], slots: 2 },
    { skills: ['verify', 'ledger'], slots: 1 },
  ])
  const profilePin = await fleetProfileDigest(mixed)
  const verified = await approvedFleetOptions(config, mixed, { profilePin })
  assert.deepEqual(verified.slots, [
    { skills: ['ledger'] },
    { skills: ['verify', 'ledger'] },
    { skills: ['ledger'] },
  ])
  await panel.evaluate((n) => n.scrollIntoView({ block: 'start' }))
  await fit(p, 'mixed skill groups')
  await shot(p, small ? 'mobile-fleet-mix' : 'fleet-mix')
  await panel.locator('.fleet-coverage summary').click()
  await expect(panel.locator('.fleet-coverage')).toContainText('A skill depends on one slot')
  await expect(panel.locator('.fleet-coverage')).toContainText('If group 2 is offline, verify has no slot.')
  await panel.locator('.fleet-coverage').evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await fit(p, 'fleet skill coverage')
  await shot(p, small ? 'mobile-fleet-coverage' : 'fleet-coverage')
  await panel.locator('.fleet-coverage summary').click()
  await panel.locator('.fleet-handoff summary').click()
  await expect(panel.locator('.fleet-handoff')).toContainText(profilePin)
  await expect(panel.locator('.fleet-handoff')).toContainText('check-fleet --summary')
  await panel.locator('.fleet-handoff').evaluate((n) => n.scrollIntoView({ block: 'center' }))
  await fit(p, 'fleet review commands')
  if (small) {
    await p.setViewportSize({ width: 320, height: 680 })
    await fit(p, 'minimum phone fleet preview')
    await shot(p, 'small-fleet-mix')
    await p.setViewportSize({ width: 390, height: 844 })
  } else await shot(p, 'fleet-mix-review')
  await expect(button(p, 'With report')).toHaveCount(0)
  await click(p, 'Project API')
  await expect(button(p, 'Separate read')).toHaveAttribute('aria-pressed', 'true')
  await expect(panel.locator('.fleet-env')).toHaveText(apiEnvironment)
  const getProfile = async () => {
    const file = p.waitForEvent('download')
    await downloadProfile.click()
    return JSON.parse(readFileSync(await (await file).path(), 'utf8'))
  }
  const separate = await getProfile()
  assert.deepEqual(separate, { ...mixed, transport: 'api' })
  await click(p, 'With report')
  await button(p, 'With report').evaluate((n) => n.scrollIntoView({ block: 'center' }))
  await fit(p, 'attached evidence controls')
  await shot(p, small ? 'mobile-reports' : 'reports')
  if (small) {
    await p.setViewportSize({ width: 320, height: 680 })
    await fit(p, 'minimum phone report controls')
    const line = await p.locator('.runner-controls .setting-row').last().locator('p').boundingBox()
    assert.ok(line.height < 74, 'Evidence explanation must fit the phone width')
    await shot(p, 'small-reports')
    await p.setViewportSize({ width: 390, height: 844 })
  }
  const apiPlan = await getProfile()
  assert.deepEqual(apiPlan, { ...separate, observe: 'attached' })
  const approved = await fleetProfileDigest(apiPlan)
  assert.notEqual(approved, profilePin)
  assert.notEqual(approved, await fleetProfileDigest(separate))
  const projectClient = new Poggle({
    transport: 'api',
    token: 'short-lived-synthetic-fixture',
    project,
    org: 'org_acme',
  })
  const active = await approvedFleetOptions(projectClient, apiPlan, { profilePin: approved })
  assert.equal(active.observe, 'attached')
  await expect(panel.locator('.fleet-handoff')).toContainText(approved)
  await expect(panel.locator('.fleet-handoff')).toContainText('attached')
  await expect(panel.locator('.fleet-handoff')).toContainText('--env-file=runner.env')
  await expect(panel.locator('.fleet-handoff a')).toHaveAttribute(
    'href',
    'https://docs.admetos.si/poggle/submission-checks',
  )
  await panel.locator('.fleet-handoff').evaluate((n) => n.scrollIntoView({ block: 'center' }))
  await fit(p, 'attached runner handoff')
  await shot(p, small ? 'mobile-report-handoff' : 'report-handoff')
  await click(p, 'Project MCP')
  await expect(button(p, 'With report')).toHaveCount(0)
  await expect(panel.locator('.fleet-handoff')).toContainText(profilePin)
  await click(p, 'Project API')
  await expect(button(p, 'Separate read')).toHaveAttribute('aria-pressed', 'true')
  await click(p, 'Project MCP')
  await click(panel, 'Remove group 1')
  await expect(field(panel, 'Group 1 skills')).toHaveValue('verify, ledger')
  await click(panel, 'One skill')
  await expect(field(panel, 'Task skill')).toHaveValue('ledger')
  await expect(field(panel, 'Parallel slots')).toHaveValue('2')
  await expect(downloadProfile).toBeVisible()
  await field(p, 'Runner project').selectOption('')
  await expect(downloadProfile).toHaveCount(0)
  await field(p, 'Runner project').selectOption(project)
  await expect(field(p, 'Task skill')).toHaveValue('')
  await expect(field(p, 'Verification standard')).toHaveValue('')
  await click(p, 'MCP')
  await expect(snippet).toContainText('POGGLE_TOKEN')
  await fit(p, 'project configuration')
  for (const [name, path] of [
    ['Plan a mixed fleet', 'fleet-mix'],
    ['Verify each submission', 'submissions'],
    ['Review a product read plan', 'source-review'],
  ]) {
    await expect(p.getByRole('link', { name })).toHaveAttribute(
      'href',
      '/skills/poggle-' + path + '/SKILL.md',
    )
  }
  const fleet = p.getByRole('link', { name: 'Run and recover a fleet' })
  await expect(fleet).toHaveAttribute('href', '/skills/poggle-fleet/SKILL.md')
  await fleet.scrollIntoViewIfNeeded()
  await fit(p, 'fleet guide')
  await shot(p, small ? 'mobile-fleet-guide' : 'fleet-guide')
}
async function exercise() {
  const ready = new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('Test origin did not start')), 30000)
    child.stdout.on('data', (buffer) => {
      if (buffer.toString().includes('Test origin')) {
        clearTimeout(timer)
        ok()
      }
    })
    child.once('exit', () => {
      clearTimeout(timer)
      fail(new Error('Server ended before test'))
    })
  })
  await ready
  const seeded = JSON.parse(readFileSync('generated/localhost/' + port + '/test-data.json', 'utf8'))
  browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      ...(process.env.POGGLE_VOICE_FIXTURE
        ? ['--use-file-for-fake-audio-capture=' + process.env.POGGLE_VOICE_FIXTURE]
        : []),
    ],
    executablePath:
      process.env.CHROME_BIN || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
  })
  if (['graph', 'archive'].includes(process.env.POGGLE_FLOW)) {
    await checkTrace()
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'activation') {
    await checkActivation(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'incidents') {
    await checkIncidents(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'products') {
    await checkSourcePlans(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'gateway') {
    await checkRunnerConfig(await newPage('owner'), seeded.project)
    await checkRunnerConfig(await newPage('owner', 390, 844), seeded.project, true)
    stage('project and team connection templates')
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'reader') {
    await checkReader(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'processors') {
    await checkProcessors(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'effects') {
    await checkEffects(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'streams') {
    await checkSubscriptions(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'metrics') {
    await checkMonitoring(seeded, true)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'capacity') {
    await checkCapacity()
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'workflow') {
    await checkWorkflow(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'voice') {
    await checkDictation()
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'library') {
    await checkLibrary(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'search') {
    await checkSearch(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'memory') {
    await checkMemory(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'tools') {
    await checkTools(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'clients') {
    await checkClients(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'rollout') {
    await checkRollout(seeded)
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'rubric') {
    await checkRubric()
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'map') {
    await checkMap()
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.POGGLE_FLOW === 'changes') {
    await reviewChanges(seeded)
    assert.deepEqual(errors, [])
    return
  }
  const owner = await newPage()
  focused = owner
  await owner.goto(origin)
  await show(owner, 'Sign in to Poggle')
  await owner.getByRole('link', { name: 'Continue with Admetos' }).click()
  await show(owner, 'Welcome back, Daniel')
  await waitLive(owner)
  await shot(owner, 'overview')
  await click(owner, 'Switch workspace, Admetos')
  await owner
    .locator('.popover-switch')
    .getByRole('button', { name: /Personal/ })
    .click()
  await expect(owner.getByRole('button', { name: 'Switch workspace, Personal' })).toBeVisible()
  await expect(owner.getByText('Checkout reliability', { exact: true })).toHaveCount(0)
  await owner.route('https://admetos.si/oauth2/authorize?state=spaces.test*', (route) => {
    const u = new URL(route.request().url())
    return route.fulfill({ status: 302, headers: { location: origin + '/auth/callback' + u.search } })
  })
  await click(owner, 'Personal Spaces')
  await click(owner, 'Connect Personal Spaces')
  await expect(owner.locator('.personal-footer')).toContainText('Read only')
  await owner.locator('.private-list button').filter({ hasText: 'Poggle' }).first().click()
  await owner.locator('[data-record="planning"]').click()
  await show(owner, 'Deployment decision')
  await expect(button(owner, 'Add checkpoint')).toHaveCount(0)
  await click(owner, 'Enable checkpoints')
  await expect(owner.locator('.personal-footer')).toContainText('Read and checkpoint')
  await click(owner, 'Add checkpoint')
  await dialog(owner).locator('[name="title"]').fill('Confirm delivery')
  await dialog(owner).locator('[name="body"]').fill('Compare checksums after the release.')
  await formSubmit(owner, 'Save checkpoint')
  await expect(owner.locator('.checkpoint')).toContainText('Compare checksums after the release.')
  await shot(owner, 'personal-checkpoint')
  await owner
    .locator('.reader p')
    .first()
    .evaluate((el) => {
      const r = document.createRange()
      r.setStart(el.firstChild, 0)
      r.setEnd(el.firstChild, 15)
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(r)
    })
  await click(owner, 'Save selection')
  await expect(dialog(owner).locator('[name="body"]')).toHaveValue('Record the exac')
  await expect(dialog(owner).locator('select')).toHaveCount(0)
  await formSubmit(owner, 'Create note')
  await expect(owner.locator('.reader')).toContainText('Record the exac')
  await expect(owner.locator('.reader')).not.toContainText('delivery revision')
  await click(owner, 'Personal Spaces')
  await click(owner, 'Disconnect')
  await expect(button(owner, 'Connect Personal Spaces')).toBeVisible()
  stage('separate Personal Spaces consent, exact private selection, checkpoint and disconnect')
  await click(owner, 'Switch workspace, Personal')
  await owner
    .locator('.popover-switch')
    .getByRole('button', { name: /Admetos/ })
    .click()
  await show(owner, 'Welcome back, Daniel')
  stage('OAuth callback, workspace switching and isolation')
  const reviewer = await newPage('reviewer')
  await go(reviewer, 'review')
  await waitLive(reviewer)
  await expect(button(reviewer, 'Monitoring')).toHaveCount(0)
  await go(owner, 'work')
  await click(owner, 'Compare checkout traces')
  await expect(owner.getByText(/different person must review/)).toBeVisible()
  await expect(button(owner, 'Accept work')).toHaveCount(0)
  await click(reviewer, 'Compare checkout traces')
  await show(reviewer, 'Independent decision')
  await shot(reviewer, 'independent-review')
  await click(reviewer, 'Accept work')
  await dialog(reviewer)
    .locator('textarea')
    .fill('Compared the submitted output and exact standard revision.')
  await dialog(reviewer).getByRole('checkbox').check()
  await formSubmit(reviewer, 'Accept work')
  await expect(owner.getByText('Review decision')).toBeVisible({ timeout: 10000 })
  await click(owner, 'Full record')
  await click(owner, 'Verify signature')
  await expect(owner.getByText('Signature and record verified')).toBeVisible()
  await expect(owner.getByText('Accepted by a reviewer')).toBeVisible()
  await shot(owner, 'verified')
  await click(reviewer.locator('main'), 'Review queue')
  await expect(reviewer.getByText('No reviews waiting')).toBeVisible()
  stage('contributor separation, other-tab changes, receipt signature and reviewed evidence')
  focused = owner
  await go(owner, 'projects')
  await click(owner, 'New project')
  await field(owner, 'Name').fill('Agent acceptance')
  await dialog(owner).locator('[name=goal]').fill('Inspect and publish the exact delivery evidence.')
  await formSubmit(owner, 'Create project')
  await show(owner, 'Agent acceptance')
  const project = owner.url().split('/project/').pop().split('?')[0]
  assert.match(project, /^prj_/)
  await owner.locator('.tabs').getByText('Standards').click()
  await click(owner, 'New standard')
  const dlg = dialog(owner)
  await dlg.locator('[name=name]').fill('Delivery checks')
  await dlg.locator('[name=slug]').fill('delivery')
  await field(dlg, 'Test ID').fill('receipt')
  await field(dlg, 'Expected value').fill('confirmed')
  await click(dlg, 'Add test')
  await field(dlg, 'Test ID').last().fill('amount')
  await field(dlg, 'Check').last().selectOption('numeric')
  await field(dlg, 'Expected number').fill('48')
  await formSubmit(owner, 'Publish standard')
  await show(owner, 'Delivery checks')
  await click(owner, 'Check output')
  await dlg.locator('[name=source]').fill('urn:admetos:operate:task:order-159')
  await click(dlg, 'By case')
  await field(dlg, 'Output').fill('{"receipt":"confirmed","amount":49}')
  await formSubmit(owner, 'Run verification')
  await expect(owner.getByText('1 of 2 passed')).toBeVisible()
  await click(owner, 'Verify signature')
  await expect(owner.getByText('Signature and record verified')).toBeVisible()
  await expect(owner.getByText('No independent acceptance')).toBeVisible()
  stage('publishing mixed checks, standalone failure, verifiable denial')
  await go(owner, 'notes?project=' + project)
  await click(owner, 'New note')
  await field(dlg, 'Title').fill('Source controls')
  await dlg
    .locator('[name=body]')
    .fill('## Release\n\nUse **reviewed** evidence only.\n\n- Item one\n- Item two')
  await formSubmit(owner, 'Create note')
  await show(owner, 'Source controls')
  await show(owner, 'Release')
  const note = owner.url().split('/note/').pop().split('?')[0]
  await click(owner, 'Create linked task')
  await field(dlg, 'Title').fill('Record the delivery')
  await field(dlg, 'Acceptance criteria').fill('A receipt and posted amount must match.')
  await click(dlg, 'Skill, resources and cost')
  await dlg.locator('[name=resources]').fill('ledger:shipment, test:billing')
  await dlg.locator('[name=suite]').selectOption('delivery')
  await field(dlg, 'Require independent reproduction').check()
  await formSubmit(owner, 'Create task')
  await show(owner, 'Record the delivery')
  await expect(owner.getByText('ledger:shipment', { exact: true }).first()).toBeVisible()
  await expect(owner.getByText('Source controls')).toBeVisible()
  const task = owner.url().split('/task/').pop().split('?')[0]
  await click(owner, 'Start task')
  await click(owner, 'Extend')
  await expect(owner.getByText('Assignment extended')).toBeVisible()
  await click(owner, 'Checkpoint')
  await dlg.locator('textarea[name=progress]').fill('Retrieved confirmation.')
  await dlg.locator('textarea[name=next]').fill('Cross-check the amount.')
  await dlg.locator('[name=tokens]').fill('106')
  await formSubmit(owner, 'Save checkpoint')
  await show(owner, 'Latest checkpoint')
  await click(owner, 'Hand off')
  await dlg.locator('[name=progress]').fill('Receipt ready.')
  await dlg.locator('[name=next]').fill('Report amount from the ledger.')
  await formSubmit(owner, 'Hand off task')
  await expect(button(owner, 'Start task')).toBeVisible()
  await click(owner, 'Start task')
  await click(owner, 'Submit output')
  await dlg.locator('[name=progress]').fill('Compared payment and receipt.')
  await click(dlg, 'By case')
  await field(dlg, 'Output').fill('{"receipt":"confirmed","amount":48}')
  await formSubmit(owner, 'Submit output')
  await expect(owner.getByText('2 of 2 passed')).toBeVisible()
  focused = reviewer
  await click(reviewer, 'Record the delivery')
  await expect(button(reviewer, 'Accept work')).toBeDisabled()
  await expect(reviewer.getByText('Waiting for a witness')).toBeVisible()
  await shot(reviewer, 'reproduction-pending')
  const supervisor = await newPage('verifier')
  await go(supervisor, 'settings/access')
  await click(supervisor, 'Connect agent')
  await field(dialog(supervisor), 'Agent name').fill('Ledger check')
  await field(dialog(supervisor), 'Project').selectOption(project)
  await click(dialog(supervisor), 'Project token')
  await click(dialog(supervisor), 'Independent witness')
  await shot(supervisor, 'witness-access')
  const secret = await formSubmitGrant(supervisor)
  const blind = async (op, input) => {
    const reply = await supervisor.request.post(origin + '/api/v1/command', {
      headers: { authorization: 'Bearer ' + secret },
      data: { op, input, key: crypto.randomUUID() },
    })
    assert.equal(reply.status(), 200)
    return (await reply.json()).data
  }
  const { lease } = await blind('witness', { action: 'claim', task })
  assert.ok(!JSON.stringify(lease).includes('confirmed'))
  assert.equal((await blind('witness.read', { view: 'note', session: lease.session, id: note })).version, 1)
  const witnessed = await blind('witness', {
    action: 'submit',
    session: lease.session,
    usage: { tokens: 0, cents: 0 },
    method: 'ledger/v1',
    artifact: { outputs: { amount: 48, receipt: 'confirmed' } },
  })
  assert.equal(witnessed.outcome, 'matched')
  await supervisor.close()
  focused = reviewer
  await expect(button(reviewer, 'Accept work')).toBeEnabled()
  await expect(reviewer.getByText('Exact match', { exact: true })).toBeVisible()
  await shot(reviewer, 'reproduced')
  stage('independent sponsor, blind assignment, matched result and live review gate')
  await click(reviewer, 'Accept work')
  await dialog(reviewer).locator('textarea').fill('Reproduced the receipt and amount check.')
  await dialog(reviewer).getByRole('checkbox').check()
  await formSubmit(reviewer, 'Accept work')
  await show(owner, 'Review decision')
  await click(owner, 'Full record')
  await click(owner, 'Verify signature')
  await expect(owner.getByText('Signature and record verified')).toBeVisible()
  await expect(owner.getByText('Exact match', { exact: true }).first()).toBeVisible()
  await shot(owner, 'reproduction-proof')
  const receiptUrl = owner.url()
  stage('checkpoint, renew, handoff, exact resubmission, second-person decision')
  await go(owner, 'note/' + note)
  await click(owner, 'Edit')
  await dlg.locator('[name=body]').fill('Updated scope\n\nVerify refund records as well.')
  await formSubmit(owner, 'Save revision')
  await owner.getByText('Updated scope').first().waitFor()
  await click(owner, 'Compare')
  await expect(owner.locator('.note-diff .added').first()).toContainText('Updated scope')
  await owner.goto(receiptUrl)
  await expect(owner.getByText(/This result is historical/)).toBeVisible()
  await click(owner, 'Verify signature')
  await expect(owner.getByText('Signature and record verified')).toBeVisible()
  await expect(owner.getByText('No current acceptance')).toBeVisible()
  await go(owner, 'task/' + task)
  await expect(button(owner, 'Start task')).toBeVisible()
  stage('source revision, comparison, stale-proof rejection and requeue')
  await go(owner, 'notes?mine=yes')
  await expect(owner.getByText('Planning notes')).toBeVisible()
  await click(owner, 'Planning notes')
  await click(owner, 'Share excerpt')
  assert.equal(await dlg.locator('textarea').inputValue(), '')
  await field(dlg, 'Title').fill('Approved excerpt')
  await dlg.locator('[name=body]').fill('Only this one line is shared.')
  await formSubmit(owner, 'Share excerpt')
  await go(reviewer, 'notes')
  await expect(reviewer.getByText('Approved excerpt')).toBeVisible()
  await expect(reviewer.getByText('Planning notes')).toHaveCount(0)
  stage('private notes, explicit excerpt sharing and limited audience')
  await go(owner, 'work?project=' + project)
  await click(owner, 'Plan tasks')
  for (let i = 1; i <= 2; i++) {
    await field(dlg, 'Task ' + i + ' title').fill('Plan stage ' + i)
    await field(dlg, 'Task ' + i + ' acceptance').fill('Evidence for ' + i)
  }
  await dlg.locator('.plan-options summary').first().click()
  await field(dlg, 'Task 1 resources').fill('staging:demo, ledger:shipment')
  await field(dlg, 'Task 1 skill').fill('test')
  await click(dlg, 'step1')
  await shot(owner, 'shared-resources')
  await formSubmit(owner, 'Create plan')
  await show(owner, 'Work graph')
  await click(owner, 'List')
  await owner.locator('.graph-list').getByText('Plan stage 1').click()
  await expect(owner.locator('.graph-group').getByText('Plan stage 2')).toBeVisible()
  await click(owner, 'Impact')
  await expect(owner.getByText(/Downstream impact/)).toBeVisible()
  await click(owner, 'Map')
  await shot(owner, 'graph')
  await click(owner, 'Open task')
  await show(owner, 'Plan stage 1')
  await expect(owner.getByText('staging:demo', { exact: true }).first()).toBeVisible()
  await owner.keyboard.press('Control+k')
  await dialog(owner).getByRole('searchbox').fill('Plan stage 2')
  await dialog(owner).getByText('Plan stage 2', { exact: true }).click()
  await show(owner, 'Plan stage 2')
  await expect(owner.getByText('Waiting for prerequisite work to be accepted.')).toBeVisible()
  await expect(button(owner, 'Start task')).toHaveCount(0)
  stage('ordered planning, impact graph, search, dependency fences')
  await go(owner, 'settings/appearance')
  await click(owner, 'Light')
  await click(owner, 'Roomy')
  await field(owner, 'Accent').selectOption('green')
  await save(owner)
  await owner.reload()
  await expect(owner.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(owner.locator('html')).toHaveAttribute('data-density', 'roomy')
  await shot(owner, 'appearance-light')
  await go(owner, 'settings/defaults')
  await field(owner, 'Start page').selectOption('review')
  await save(owner)
  await owner.goto(app)
  await show(owner, 'Review queue')
  await go(owner, 'settings/notifications')
  if (withMedia) {
    const audioFile = JSON.parse(readFileSync('.private/assignments.json', 'utf8'))['wizard-complete']
    const response = owner.waitForResponse((r) => r.url().endsWith(audioFile) && r.ok())
    await field(owner, 'Reviews sound').selectOption('wizard-complete')
    await response
    await save(owner)
    await owner.reload()
    await expect(field(owner, 'Reviews sound')).toHaveValue('wizard-complete')
  }
  await go(owner, 'settings/workspace')
  await click(owner, 'Fleet')
  await save(owner, 'Save policy')
  await owner.reload()
  await expect(field(owner, 'Concurrent sessions')).toHaveValue('512')
  await expect(field(owner, 'Sessions per worker')).toHaveValue('16')
  await expect(owner.getByRole('switch', { name: 'Require independent review' })).toBeChecked()
  stage('persistent themes, sound files, start page and fleet policy')
  await checkRunnerConfig(owner, seeded.project)
  await expect(owner.getByText('https://admetos.si/mcp/apps/poggle', { exact: true })).toBeVisible()
  await expect(owner.getByRole('link', { name: 'Review a result archive' })).toHaveAttribute(
    'href',
    '/skills/poggle-results/SKILL.md',
  )
  const download = owner.waitForEvent('download')
  await owner.getByRole('link', { name: 'Download Node client' }).click()
  const sdk = await download
  assert.equal(sdk.suggestedFilename(), 'poggle.mjs')
  assert.ok(
    readFileSync(await sdk.path()).equals(readFileSync('generated/site/skills/poggle/scripts/poggle.mjs')),
  )
  await expect(owner.getByText('Admetos MCP catalog')).toBeVisible()
  await click(owner, 'Codex')
  await expect(owner.locator('pre.code-block').first()).toContainText('bearer_token_env_var')
  const kit = owner.waitForEvent('download')
  await owner.getByRole('link', { name: 'Download agent kit' }).click()
  const archive = await kit
  assert.equal(archive.suggestedFilename(), 'poggle-kit.zip')
  assert.ok(readFileSync(await archive.path()).equals(readFileSync('generated/site/skills/poggle-kit.zip')))
  await shot(owner, 'client-setup')
  await go(owner, 'settings/access')
  await click(owner, 'Connect agent')
  await field(dlg, 'Agent name').fill('Independent runner')
  await click(dlg, 'Project token')
  await formSubmitGrant(owner)
  await expect(owner.getByText('Independent runner')).toBeVisible()
  const grant = owner.locator('.grant').filter({ hasText: 'Independent runner' })
  await click(grant, 'Revoke')
  await formSubmit(owner, 'Revoke access')
  await expect(grant.getByText('Revoked', { exact: true })).toBeVisible()
  await go(owner, 'monitor')
  await show(owner, 'Delivery and collection')
  await click(owner, '6 hours')
  await show(owner, 'Delivery and collection')
  await go(owner, 'settings/account')
  await click(owner, 'Sign out of Poggle')
  await show(owner, 'Sign in to Poggle')
  assert.equal(
    (await owner.context().cookies()).some((c) => c.name === access),
    false,
  )
  stage('grant lifecycle, settings, telemetry range and logout')
  const mobile = await newPage('owner', 390, 844)
  for (const path of [
    'overview',
    'work',
    'settings/appearance',
    'settings/notifications',
    'settings/workspace',
    'settings/agents',
    'settings/access',
    'monitor',
    'sessions',
    'projects',
    'notes',
    'graph?project=' + seeded.project,
    'activity',
    'analytics',
    'task/' + seeded.tasks[0].id,
  ]) {
    await go(mobile, path)
    await wait(160)
    await fit(mobile, path)
    if (path === 'settings/agents') await shot(mobile, 'mobile-setup')
  }
  await click(mobile, 'Show navigation')
  await click(mobile, 'Projects')
  await show(mobile, 'Projects')
  await click(mobile, 'Create')
  await click(dialog(mobile), 'Task Give a worker a brief and acceptance criteria.')
  await show(mobile, 'New task')
  await shot(mobile, 'mobile-task')
  stage('15 mobile routes, drawer and create')
  await checkMap()
  await checkMemory(seeded)
  await checkSearch(seeded)
  await checkLibrary(seeded)
  await checkTools(seeded)
  await checkClients(seeded)
  await checkRollout(seeded)
  await reviewChanges(seeded)
  await checkWorkflow(seeded)
  await checkDictation()
  await checkSubscriptions(seeded)
  await checkEffects(seeded)
  await checkSourcePlans(seeded)
  await checkProcessors(seeded)
  await checkReader(seeded)
  await checkMonitoring(seeded, false)
  await checkTrace()
  await checkActivation(seeded)
  await checkIncidents(seeded)
  await checkRubric()
  await checkCapacity()
  assert.deepEqual(errors, [])
}
async function checkRollout({ tasks }) {
  const p = await newPage('owner'),
    peer = await newPage('reviewer')
  await go(p, 'task/' + tasks[0].id)
  await waitLive(p)
  await click(p, 'New rollout')
  const put = async (name, value, page = p) =>
    dialog(page)
      .locator('[name="' + name + '"]')
      .fill(value)
  const ready = async (label) => expect(button(p, label)).toBeVisible({ timeout: 6500 })
  await put('title', 'Checkout rehearsal')
  await put('build', 'checkout-41')
  await put('steps', 'Compare the approved output\nConfirm the rollback rehearsal')
  await put(
    'done',
    'The independent reviewer checks the rollout record and a measured interval meets every limit.',
  )
  await put('budgetCents', '200')
  await shot(p, 'rollout-create')
  await formSubmit(p, 'Open rollout')
  await show(p, 'Checkout rehearsal')
  const url = p.url().split('/app/')[1]
  await go(peer, url)
  await waitLive(peer)
  const step = async (name, text, page = p, extra = {}) => {
    focused = page
    await click(page, name)
    await put('evidence', text, page)
    for (const k of Object.keys(extra)) await put(k, String(extra[k]), page)
    await formSubmit(page, name)
  }
  await step('Record step', 'The candidate matches the approved output.')
  await expect(p.locator('.rollout-steps li .met')).toHaveCount(1)
  await step('Record step', 'Rollback rehearsal confirmed on staging.')
  await step('Request review', 'Ready for independent comparison.')
  await expect(button(peer, 'Approve rollout')).toBeVisible()
  await expect(button(p, 'Approve rollout')).toHaveCount(0)
  await step('Approve rollout', 'Checked source, result and rollback evidence.', peer)
  await ready('Start canary')
  await step('Start canary', 'Watching the first staging interval.')
  await step('Record measurement', 'Reported by the staging canary.', p, {
    samples: 300,
    errors: 1,
    latencyMs: 380,
    spentCents: 125,
    exposure: 3,
  })
  await ready('Complete rollout')
  await fit(p, 'rollout')
  await shot(p, 'rollout')
  const mobile = await newPage('reviewer', 390, 844)
  await go(mobile, url)
  await fit(mobile, 'rollout')
  await expect(mobile.locator('.run-guidance')).toContainText('meets all limits')
  await shot(mobile, 'mobile-rollout')
  await step('Complete rollout', 'All readings are within the approved limits.')
  await expect(peer.locator('.decision-events').getByText('Checks complete')).toBeVisible({ timeout: 7000 })
  await go(p, 'rollouts')
  await expect(p.getByText('Checkout rehearsal', { exact: true }).first()).toBeVisible()
  await click(p, 'New rollout')
  await expect(dialog(p).getByPlaceholder('Find an accepted task')).toBeVisible()
  await click(dialog(p), 'Cancel')
  await Promise.all([p, peer, mobile].map((x) => x.context().close()))
  stage('two-person rollout, canary, observed recording, live decision and mobile evidence')
}
async function checkMap() {
  for (let width of [1280, 375]) {
    const p = await newPage('reviewer', width, 875)
    await go(p, 'overview')
    await p.keyboard.press('?')
    await show(p, 'Help & shortcuts')
    await click(dialog(p), 'Product map')
    await show(p, 'Product map')
    const first = p.locator('.map-toggle').first()
    await first.click()
    await fit(p, 'map')
    await shot(p, width === 1280 ? 'map' : 'mobile-map')
    await field(p, 'Availability').selectOption('approval')
    assert.ok((await p.locator('.map-entry').count()) > 0)
    await field(p, 'Availability').selectOption('')
    await p.getByPlaceholder('Find a capability or command').fill('witness.read')
    await expect(p.locator('.map-entry')).toHaveCount(1)
    await first.click()
    await click(p, 'Open Review queue')
    await show(p, 'Review queue')
    await go(p, 'map/52')
    await expect(p.locator('.map-body')).toContainText('administrator can open Monitoring')
    await expect(button(p, 'Open Monitoring')).toHaveCount(0)
    await click(p, 'All capabilities')
    await p.context().close()
  }
  stage('mobile and desktop product map, permission-aware links and focused command search')
  await checkPaths()
}
async function checkPaths() {
  const title = async (p, text) => expect(p.locator('.pm-body h2')).toHaveText(text)
  const search = (p) => p.locator('.pm-search input')
  const browse = async (p) => {
    if ((await p.locator('.pm-drawer').isVisible()) && !(await search(p).isVisible()))
      await p.locator('.pm-drawer').click()
  }
  const chooseTab = async (p, tab) => {
    const picker = p.getByLabel('Product map section', { exact: true })
    if (await picker.isVisible()) await picker.selectOption(tab)
    else await p.locator('.pm-tabs a[href*="tab=' + tab + '"]').click()
    await expect(p.locator('.pm-reader')).toHaveAttribute('data-tab', tab)
  }
  const checkFit = async (p, name) => {
    const size = await p.evaluate(() => [
      document.body.scrollWidth,
      window.innerWidth,
      ...[...document.querySelectorAll('.pm-body,.pm-work,.pm-switch,.pm-tabs,.pm-nav,.pm-layout')].map(
        (el) => el.scrollWidth - el.clientWidth,
      ),
    ])
    assert.ok(size[0] <= size[1] + 1 && size.slice(2).every((n) => n < 3), name + ' overflows ' + size)
    await shot(p, name)
  }
  const current = JSON.parse(readFileSync('generated/site/poggle-blueprint.json', 'utf8'))
  let offline
  for (const width of [1410, 1024, 390]) {
    const p = await newPage('reviewer', width, 885)
    const key = 'paths-' + width
    await go(p, 'map')
    await click(p, 'Work paths')
    await title(p, 'Assign work and accept the result')
    await fit(p, key)
    await checkFit(p, key)
    await p.keyboard.press('/')
    await expect(search(p)).toBeFocused()
    await search(p).fill('dependency')
    await search(p).press('/')
    await expect(search(p)).toHaveValue('dependency/')
    await search(p).press('Escape')
    await expect(search(p)).toHaveValue('')
    await search(p).fill('Verify a dependency')
    await expect(p.locator('.pm-leaf').first()).toHaveText('Verify a dependency chain')
    await search(p).press('Enter')
    await title(p, 'Verify a dependency chain')
    await expect(p.locator('.pm-body')).toBeVisible()
    await p.locator('.pm-steps summary').last().click()
    await p.locator('.pm-step:visible a').last().click()
    await title(p, 'Signed prerequisite check')
    await checkFit(p, key + '-component')
    await p.locator('.pm-body').getByText('Signed prerequisite checks', { exact: true }).click()
    await title(p, 'Signed prerequisite checks')
    await p.goBack()
    await title(p, 'Signed prerequisite check')
    await p.goBack()
    await title(p, 'Verify a dependency chain')
    await chooseTab(p, 'capabilities')
    await browse(p)
    await search(p).fill('result.page')
    await search(p).press('Enter')
    await title(p, 'Review a result archive')
    await p.locator('.pm-body').getByText('result.page', { exact: true }).click()
    await title(p, 'result.page')
    await checkFit(p, key + '-operation')
    await click(p, 'Revision ' + current.revision)
    await expect(p.getByText(current.digest, { exact: true })).toBeVisible()
    await click(p, 'Close revision')
    await chooseTab(p, 'paths')
    await browse(p)
    const branch = p.locator('.pm-group').first()
    await branch.focus()
    await p.keyboard.press('ArrowLeft')
    await expect(branch).toHaveAttribute('aria-expanded', 'false')
    await p.keyboard.press('ArrowRight')
    await p.keyboard.press('ArrowDown')
    await expect(p.locator('.pm-leaf').first()).toBeFocused()
    await p.keyboard.press('ArrowLeft')
    await expect(branch).toBeFocused()
    await checkFit(p, key + '-browse')
    const download = p.waitForEvent('download')
    await p.getByRole('link', { name: 'Download offline map' }).click()
    const file = await download
    assert.equal(file.suggestedFilename(), 'Poggle-product-map.html')
    offline = readFileSync(await file.path())
    assert.ok(offline.equals(readFileSync('generated/site/poggle-blueprint.bin')))
    await file.delete()
    await go(p, 'map/paths?tab=paths&root=fleet')
    await title(p, 'Run a fleet and recover interrupted jobs')
    await click(p, 'Capability list')
    await expect(p.locator('.map-entry')).toHaveCount(Object.keys(current.records).length)
    await p.context().close()
  }
  stage('work paths, roles, component drill down, command references, keyboard search and private download')
  const p = await newPage('', 1366, 900)
  focused = p
  const requests = []
  p.on('request', (q) => requests.push(q.url()))
  await p.context().setOffline(true)
  await p.setContent(offline.toString('utf8'))
  await title(p, 'Assign work and accept the result')
  await checkFit(p, 'paths-offline')
  await click(p, 'Switch to light mode')
  await p.getByRole('button', { name: 'Revision ' + current.revision }).click()
  const file = p.waitForEvent('download')
  await click(p, 'Save inventory')
  const job = await file
  assert.deepEqual(JSON.parse(readFileSync(await job.path())), current)
  await job.delete()
  await click(p, 'Close revision')
  await chooseTab(p, 'operations')
  await search(p).fill('result.page')
  await search(p).press('Enter')
  await title(p, 'result.page')
  await p.setViewportSize({ width: 360, height: 780 })
  await checkFit(p, 'paths-offline-operation')
  await chooseTab(p, 'paths')
  await browse(p)
  await search(p).fill('revisit')
  await search(p).press('Enter')
  await title(p, 'Compare an archive with live work')
  await checkFit(p, 'paths-offline-history')
  assert.deepEqual(requests, [])
  await p.context().close()
  stage(
    'offline map renders from the exact downloaded bytes, saves the same inventory and makes no requests',
  )
}
async function reviewChanges({ project, shared }) {
  const owner = await newPage('owner'),
    reviewer = await newPage('reviewer')
  const input = async (page, name, text) => field(dialog(page), name).fill(text)
  await go(owner, 'changes?project=' + project)
  await waitLive(owner)
  await click(owner, 'Review rules')
  await dialog(owner).locator('[name=protected]').check()
  await dialog(owner).locator('[name=allowAgents]').check()
  await shot(owner, 'note-rules')
  await formSubmit(owner, 'Save rules')
  await go(owner, 'note/' + shared.id + '?project=' + project)
  await show(owner, 'Checkout acceptance criteria')
  await expect(button(owner, 'Edit')).toHaveCount(0)
  await click(owner, 'Propose change')
  await input(owner, 'Change title', 'Retain independent replay evidence')
  await input(
    owner,
    'Reason',
    'The support team needs to reconcile retries against one immutable order receipt.',
  )
  await input(
    owner,
    'Proposed content',
    'The saved order must survive a client restart.\n\nRecord the order ID, original receipt and replay outcome.\nInclude an independent review before releasing.',
  )
  await formSubmit(owner, 'Request review')
  await show(owner, 'Retain independent replay evidence')
  await expect(button(owner, 'Approve change')).toHaveCount(0)
  await go(reviewer, 'changes')
  await waitLive(reviewer)
  await shot(reviewer, 'change-queue')
  await click(reviewer, 'Retain independent replay evidence')
  await expect(reviewer.getByRole('heading', { name: /^Proposed revisions/ })).toBeVisible()
  await expect(reviewer.locator('.added').first()).toContainText('original receipt')
  await click(reviewer, 'Preview')
  await expect(reviewer.locator('.markdown-body')).toContainText('independent review')
  await click(reviewer, 'Compare')
  await click(reviewer, 'Comment')
  await input(reviewer, 'Comment', 'The replay now identifies the exact original receipt.')
  await formSubmit(reviewer, 'Post comment')
  await expect(owner.getByText('The replay now identifies the exact original receipt.')).toBeVisible()
  await shot(reviewer, 'change-diff')
  await reviewer.setViewportSize({ width: 390, height: 844 })
  await fit(reviewer, 'change')
  await shot(reviewer, 'mobile-change')
  await click(reviewer, 'Approve change')
  await input(reviewer, 'Reason', 'Verified the receipt and recovery requirements.')
  await formSubmit(reviewer, 'Approve revision')
  await expect(button(owner, 'Publish change')).toBeVisible()
  focused = owner
  await click(owner, 'Publish change')
  await input(owner, 'Reason', 'The review applies to the current checkout requirements.')
  await formSubmit(owner, 'Publish revisions')
  await expect(button(owner, 'Propose undo')).toBeVisible()
  await click(owner, 'Propose undo')
  await input(owner, 'Reason', 'Re-evaluate release policy.')
  await formSubmit(owner, 'Request reversal')
  await show(owner, 'Undo Retain independent replay evidence')
  await click(owner, 'View original change')
  await show(owner, 'Retain independent replay evidence')
  await click(owner, 'Open note · v2')
  await show(owner, 'Checkout acceptance criteria')
  await expect(owner.locator('.markdown-body')).toContainText('independent review')
  await owner.context().close()
  await reviewer.context().close()
  focused = undefined
  stage('protected notes, proposal comparison, live comments, peer approval, publish and guarded undo')
}
async function formSubmitGrant(p) {
  const dlg = dialog(p)
  await click(dlg, 'Grant access')
  await show(p, 'Agent connected')
  const value = await field(p, 'One-time project token').inputValue()
  assert(value.length > 28)
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  await click(dlg, 'Copy scope variables')
  const scope = await p.evaluate(() => navigator.clipboard.readText())
  assert.ok(!scope.includes(value))
  assert.match(scope, /^POGGLE_ORG=org_acme\nPOGGLE_PROJECT=prj_\w+\nPOGGLE_ACTOR=agent:pga_\w+$/)
  await p.getByLabel('I saved the token securely.').check()
  await click(p, 'Done')
  await expect(dialog(p)).toBeHidden()
  return value
}
try {
  await exercise()
} catch (error) {
  if (focused) {
    const hasSecret = await focused.locator('input[type=password]').count()
    if (!hasSecret) await shot(focused, 'failure')
    console.error('On', new URL(focused.url()).pathname, 'errors', errors)
  }
  throw error
} finally {
  await browser?.close()
  child.kill('SIGINT')
}

async function checkClients({ tasks, project }) {
  const p = await newPage('owner')
  focused = p
  await go(p, 'settings/access')
  await click(p, 'Connect agent')
  await field(dialog(p), 'Agent name').fill('Client observation')
  await field(dialog(p), 'Project').selectOption(project)
  await click(dialog(p), 'Project token')
  const secret = await formSubmitGrant(p)
  await go(p, 'task/' + tasks[0].id)
  await click(p, 'Full record')
  await click(p, 'Compare clients')
  await click(p, 'Check records')
  await expect(p.getByText('1 of 3 graded')).toBeVisible()
  const id = new URL(p.url()).pathname.split('/').at(-1)
  const rpc = async (path, data) => {
    const r = await p.request.post(origin + path, { headers: { authorization: 'Bearer ' + secret }, data })
    assert.equal(r.status(), 200)
    return r.json()
  }
  const op = 'delivery',
    input = { id }
  const record = (await rpc('/api/v1/command', { op, input })).data
  const mcp = JSON.parse(
    (
      await rpc('/api/mcp', {
        jsonrpc: '2.0',
        method: 'tools/call',
        id: 1,
        params: { name: 'view', arguments: { view: op, input } },
      })
    ).result.content[0].text,
  )
  assert.equal(record.observation.surface, 'api')
  assert.equal(mcp.observation.surface, 'mcp')
  assert.deepEqual(record.expected, mcp.expected)
  const api = field(p, 'API observation'),
    mc = field(p, 'MCP observation')
  await api.fill(JSON.stringify(record.observation))
  await mc.fill(JSON.stringify({ ...mcp.observation, chargeCount: 2 }))
  await click(p, 'Check records')
  await expect(p.getByText('mcp · chargeCount=2')).toBeVisible()
  await mc.fill(JSON.stringify(mcp.observation))
  await expect(p.getByText('mcp · chargeCount=2')).toHaveCount(0)
  await click(p, 'Check records')
  await expect(p.getByText('All three readbacks agree with this submission.')).toBeVisible()
  await fit(p, 'delivery')
  await p.locator('.compare-clients').evaluate((e) => e.scrollIntoView({ block: 'center' }))
  await shot(p, 'client-evidence')
  await p.setViewportSize({ width: 375, height: 800 })
  await fit(p, 'delivery')
  await p.locator('.compare-clients').evaluate((e) => e.scrollIntoView({ block: 'center' }))
  await shot(p, 'mobile-client-evidence')
  await p.context().close()
  stage('web, API and MCP records through HTTPS, missing readbacks, duplicate charge and full agreement')
}

async function checkSearch({ second }) {
  const project = second.id
  const p = await newPage('owner')
  const headers = { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' }
  for (const [title, body] of pairs.slice(0, 10)) {
    const res = await p.request.post(origin + '/api/v1/command', {
      headers,
      data: { op: 'note.save', key: crypto.randomUUID(), input: { project, expected: 0, title, body } },
    })
    assert.equal(res.status(), 200, await res.text())
  }
  await go(p, 'notes?project=' + project)
  await click(p, 'Project search')
  await show(p, 'Project search')
  const search = async (page, text) => {
    await page.getByPlaceholder('Search this project').fill(text)
    await page.locator('.search-filters button[type="submit"]').click()
    await expect(page.locator('.discovery-result').first()).toBeVisible()
  }
  await search(p, 'incident')
  await expect(p.locator('.discovery-result').first()).toContainText('Weekend coverage')
  await click(p, 'Project context')
  await show(p, 'Session history')
  await click(p, 'Search settings')
  await field(dialog(p), 'Enable meaning search').check()
  await field(dialog(p), 'Daily input limit').fill('35')
  await dialog(p).getByLabel('I authorize this processing', { exact: false }).check()
  await shot(p, 'search-consent')
  await formSubmit(p, 'Save settings')
  await expect(p.getByText('10 of 10', { exact: true })).toBeVisible({ timeout: 12000 })
  await shot(p, 'context-settings')
  await click(p, 'Project search')
  await field(p, 'Match').selectOption('hybrid')
  await search(p, pairs[0][2])
  await expect(p.locator('.discovery-result').first()).toContainText(pairs[0][0])
  await fit(p, 'meaning search')
  await shot(p, 'meaning-search')
  await p.locator('.discovery-result').first().click()
  await show(p, pairs[0][0])
  const phone = await newPage('reviewer', 375, 800)
  await go(phone, 'find?project=' + project)
  await field(phone, 'Match').selectOption('hybrid')
  await search(phone, pairs[4][2])
  await expect(phone.locator('.discovery-result').first()).toContainText(pairs[4][0])
  await fit(phone, 'mobile semantic')
  await shot(phone, 'mobile-meaning')
  await click(phone, 'Project context')
  await show(phone, 'Session history')
  await expect(button(phone, 'Search settings')).toHaveCount(0)
  await fit(phone, 'mobile context')
  await shot(phone, 'mobile-context')
  await go(p, 'settings/context?scope=' + project)
  await click(p, 'Search settings')
  await field(dialog(p), 'Enable meaning search').uncheck()
  await formSubmit(p, 'Save settings')
  await expect(p.getByText('0 of 10', { exact: true })).toBeVisible()
  await p.context().close()
  await phone.context().close()
  stage('scoped project search, offline vector readback, mobile settings and opt-out')
}
async function checkMemory({ tasks, project }) {
  const p = await newPage('owner', 1350, 830),
    phone = await newPage('reviewer', 390, 850)
  const path = 'src/checkout/recovery.ts'
  await go(p, 'task/' + tasks[10].id)
  await click(p, 'Start task')
  await click(p, 'Session history')
  await show(p, 'Session history')
  await waitLive(p)
  await show(p, 'Session history is off')
  await click(p, 'History settings')
  const dlg = dialog(p)
  await field(dlg, 'What workers may share').selectOption('decisions')
  await field(dlg, 'Keep new entries for (days)').fill('7')
  await formSubmit(p, 'Save settings')
  await expect(button(p, 'Add entry')).toBeVisible()
  await go(phone, p.url().split('/app/').at(-1))
  await waitLive(phone)
  await expect(button(phone, 'Add entry')).toHaveCount(0)
  await expect(button(phone, 'History settings')).toHaveCount(0)
  focused = p
  const share = async (kind, text, file) => {
    await click(p, 'Add entry')
    await field(dlg, 'Entry type').selectOption(kind)
    await field(dlg, 'Summary').fill(text)
    if (file) await field(dlg, 'Files or folders').fill(file)
    await dlg.getByRole('checkbox').check()
    await formSubmit(p, 'Share entry')
    await expect(p.getByText(text, { exact: true })).toBeVisible()
  }
  await share('summary', 'Compared recovery behavior in the web and mobile clients.')
  await share('decision', 'Keep the same receipt when checkout resumes.', path)
  await share(
    'question',
    'Does the translated confirmation fit on the smallest supported screen?',
    'src/messages/en.json',
  )
  await share('blocker', 'The retry fixture is waiting for a second review.', 'src/checkout')
  await expect(phone.getByText('The retry fixture is waiting for a second review.')).toBeVisible()
  await fit(p, 'session history')
  await shot(p, 'history')
  await fit(phone, 'mobile history')
  await shot(phone, 'mobile-history')
  focused = phone
  await click(phone, path)
  await expect(dialog(phone).getByText('Keep the same receipt when checkout resumes.')).toBeVisible()
  await expect(dialog(phone).getByText('The retry fixture is waiting for a second review.')).toBeVisible()
  await expect(button(dialog(phone), 'Open entry')).toHaveCount(2)
  await shot(phone, 'mobile-recall')
  await button(dialog(phone), 'Open entry').nth(1).click()
  await expect(phone.locator('article[data-focus]')).toContainText('Keep the same receipt')
  await expect(button(phone, 'Erase history')).toHaveCount(0)
  await go(p, 'sessions?project=' + project)
  await click(p, 'Find by file')
  await field(dlg, 'Repository path').fill(path)
  await click(dlg, 'Find entries')
  await expect(button(dlg, 'Open entry')).toHaveCount(2)
  await shot(p, 'file-recall')
  await click(dlg, 'Open entry')
  await click(p, 'Erase history')
  await dlg.getByRole('checkbox').check()
  await formSubmit(p, 'Erase history')
  await show(p, 'History erased')
  await show(phone, 'History erased')
  await expect(phone.getByText('Keep the same receipt when checkout resumes.')).toHaveCount(0)
  await p.context().close()
  await phone.context().close()
  stage('selected history, live file recall, member controls and erasure')
}
async function checkTools({ tasks, project }) {
  const p = await newPage('owner'),
    admin = await newPage('verifier')
  focused = p
  await go(p, 'settings/access')
  await click(p, 'Connect agent')
  await field(dialog(p), 'Agent name').fill('Change runner')
  await field(dialog(p), 'Project').selectOption(project)
  await click(dialog(p), 'Project token')
  await dialog(p).getByLabel('Request and report approved tool calls').check()
  const token = await formSubmitGrant(p)
  const send = async (op, input) => {
    const r = await p.request.post(origin + '/api/v1/command', {
      headers: { authorization: 'Bearer ' + token },
      data: { op, input, key: crypto.randomUUID() },
    })
    const json = await r.json()
    assert.equal(r.status(), 200, JSON.stringify(json.error))
    return json.data
  }
  const task = tasks[9].id
  const { session } = (await send('work.claim', { project, task })).leases[0]
  const guide = async (kind, why) => {
    await click(p, kind)
    await dialog(p).locator('[name="message"]').fill(why)
    if (kind === 'Guide') await dialog(p).getByLabel('Require acknowledgement').check()
    await formSubmit(p, kind === 'Guide' ? 'Send guidance' : kind)
  }
  await go(p, 'task/' + task)
  await waitLive(p)
  await guide('Guide', 'Please compare against the pinned dependency manifest.')
  await expect(p.getByText('1 to acknowledge')).toBeVisible()
  await guide('Pause session', 'Wait for the staging owner.')
  await expect(button(p, 'Resume session')).toBeVisible()
  await fit(p, 'guidance')
  await shot(p, 'guidance')
  await send('work.step', { session, task, action: 'heartbeat', acknowledge: 1 })
  await expect(p.getByText('1 to acknowledge')).toHaveCount(0)
  await guide('Resume session', 'Proceed on the staging target.')
  const req = await send('tool.call', {
    session,
    action: 'request',
    tool: 'operate.record',
    target: 'urn:admetos:operate:task:staging',
    arguments: { message: 'Current dependency versions' },
    reason: 'Save the verified staging versions.',
  })
  await expect(button(p, 'Tool · Pending')).toBeVisible()
  await click(p, 'Tool · Pending')
  await show(p, 'operate.record')
  await expect(button(p, 'Approve once')).toHaveCount(0)
  focused = admin
  await go(admin, 'tools?project=' + project)
  await waitLive(admin)
  await admin.getByText('operate.record').first().click()
  await show(admin, 'operate.record')
  await click(admin, 'Approve once')
  await field(dialog(admin), 'Edit approved arguments').check()
  await dialog(admin).locator('[name=arguments]').fill('{"message":"Checked the pinned versions."}')
  await dialog(admin).locator('[name=reason]').fill('Only the staging record is in scope.')
  await shot(admin, 'tool-approve')
  await formSubmit(admin, 'Approve once')
  await expect(admin.getByText('Approved arguments', { exact: true })).toBeVisible()
  await fit(admin, 'tool approval')
  await shot(admin, 'tool')
  const state = await send('tool', { id: req.id })
  const taken = await send('tool.call', {
    action: 'take',
    id: req.id,
    expected: state.version,
    digest: state.digest,
  })
  assert.equal(taken.authorizedOnce, true)
  assert.equal(taken.arguments.message, 'Checked the pinned versions.')
  await send('tool.call', {
    action: 'report',
    id: req.id,
    expected: taken.version,
    outcome: 'unknown',
    evidence: 'Provider reply interrupted.',
  })
  await expect(button(admin, 'Resolve outcome')).toBeVisible()
  await admin.setViewportSize({ width: 375, height: 842 })
  await fit(admin, 'uncertain call')
  await shot(admin, 'mobile-tool')
  await click(admin, 'Resolve outcome')
  await field(dialog(admin), 'Provider outcome').selectOption('no_effect')
  await dialog(admin).locator('[name=reason]').fill('Checked staging for the original effect key.')
  await formSubmit(admin, 'Resolve outcome')
  await expect(p.getByText('Checked staging for the original effect key.')).toBeVisible()
  await send('work.step', {
    task,
    session,
    action: 'handoff',
    progress: 'Checked outcome.',
    next: 'Verify the pinned versions.',
  })
  await Promise.all([p, admin].map((x) => x.context().close()))
  stage('live session guidance, pause, acknowledgement, edited approval and reconciling an uncertain tool')
}

async function checkLibrary({ second }) {
  const project = second.id,
    root = 'library?project=' + project
  const p = await newPage('owner')
  await go(p, root)
  await click(p, 'New box')
  await field(dialog(p), 'Box name').fill('Product engineering')
  await field(dialog(p), 'Description').fill('Reviewed inputs for purchase recovery')
  await formSubmit(p, 'Create box')
  await show(p, 'Product engineering')
  await click(p, 'New folder')
  await field(dialog(p), 'Folder name').fill('Checkout')
  await formSubmit(p, 'Create folder')
  await show(p, 'Checkout')
  const path = p.url().split('/app/')[1]
  const phone = await newPage('reviewer', 375, 800)
  await go(phone, path)
  await waitLive(phone)
  await expect(button(phone, 'Edit folder')).toHaveCount(0)
  focused = p
  const input = Buffer.from('\uFEFF{\r\n  "currency": "EUR",\r\n  "memo": "Delivery 📦"\r\n}\r\n')
  await click(p, 'Add source')
  const dlg = dialog(p)
  await field(dlg, 'Load text from a file').setInputFiles({
    name: 'checkout.json',
    mimeType: 'application/json',
    buffer: input,
  })
  await expect(field(dlg, 'Format')).toHaveValue('json')
  await field(dlg, 'Display title').fill('Order contract')
  await shot(p, 'library-upload')
  await formSubmit(p, 'Save source')
  await show(p, 'Order contract')
  await expect(p.locator('.source-text')).toContainText('EUR')
  await expect(phone.locator('.shelf-link')).toContainText('Order contract')
  const download = p.waitForEvent('download')
  await click(p, 'Download')
  const file = await download
  assert.equal(file.suggestedFilename(), 'checkout.json')
  assert.deepEqual(readFileSync(await file.path()), input)
  await shot(p, 'library-source')
  await click(p, 'Edit')
  await field(dialog(p), 'Title').fill('Order contract v2')
  await formSubmit(p, 'Save revision')
  await show(p, 'Order contract v2')
  const again = p.waitForEvent('download')
  await click(p, 'Download')
  assert.deepEqual(readFileSync(await (await again).path()), input)
  await expect(phone.locator('.shelf-link')).toContainText('Order contract v2')
  await go(p, path)
  await click(p, 'Add source')
  await field(dlg, 'Source type').selectOption('skill')
  await field(dlg, 'Filename').fill('SKILL.md')
  await field(dlg, 'Display title').fill('Verify a refund')
  await field(dlg, 'Source content').fill(
    '# Compare receipts\n\nConfirm the original amount before submitting the result.',
  )
  await formSubmit(p, 'Save source')
  await show(p, 'Verify a refund')
  await click(p, 'Relate')
  await dialog(p).locator('.shelf-choices label').filter({ hasText: 'Order contract v2' }).click()
  await field(dialog(p), 'Explanation').fill('Check this contract before applying the skill.')
  await formSubmit(p, 'Add relationship')
  await expect(p.locator('.source-relation')).toContainText('Order contract v2')
  await click(p, 'Link')
  await dialog(p).getByText('Product engineering', { exact: true }).click()
  await formSubmit(p, 'Link source')
  await click(p, 'Product engineering')
  await show(p, 'Product engineering')
  await expect(p.locator('.shelf-list')).toHaveCount(2)
  await shot(p, 'library-box')
  await click(p, 'Transfer')
  const saved = p.waitForEvent('download')
  await formSubmit(p, 'Download JSON')
  const json = readFileSync(await (await saved).path())
  const pack = JSON.parse(json)
  assert.equal(pack.header.scope, 'box')
  assert.equal(pack.header.count, 8)
  await click(p, 'Transfer')
  await click(dialog(p), 'Import')
  await field(dialog(p), 'Library file').setInputFiles({
    name: 'restored.json',
    mimeType: 'application/json',
    buffer: json,
  })
  await field(dialog(p), 'New project name').fill('Restored platform sources')
  await field(dialog(p), 'Project goal').fill('Confirm the same contract and links.')
  await dialog(p)
    .getByLabel(/I reviewed the selection/)
    .check()
  await shot(p, 'library-transfer')
  await formSubmit(p, 'Import as new project')
  await show(p, 'Library')
  await expect(p.locator('.heading')).toContainText('Restored platform sources')
  assert.notEqual(new URL(p.url()).searchParams.get('project'), project)
  await p.locator('.shelf-link').filter({ hasText: 'Product engineering' }).click()
  await show(p, 'Product engineering')
  await p.locator('.shelf-link').filter({ hasText: 'Verify a refund' }).click()
  await show(p, 'Verify a refund')
  await expect(p.locator('.source-relation')).toContainText('Order contract v2')
  await go(p, path)
  await p
    .getByRole('navigation', { name: 'Folder path' })
    .getByText('Product engineering', { exact: true })
    .click()
  await show(p, 'Product engineering')
  await fit(p, 'box')
  await p.locator('.shelf-link').filter({ hasText: 'Checkout' }).click()
  await show(p, 'Checkout')
  await fit(p, 'folder')
  await shot(p, 'library-folder')
  focused = phone
  await expect(phone.locator('.shelf-link')).toHaveCount(2)
  await fit(phone, 'phone folder')
  await shot(phone, 'mobile-library')
  await phone.locator('.shelf-link').filter({ hasText: 'Order contract v2' }).click()
  await show(phone, 'Order contract v2')
  await fit(phone, 'phone source')
  await shot(phone, 'mobile-source')
  await go(p, root)
  await field(p, 'Library view').selectOption('skill')
  await p.getByPlaceholder('Filter project sources').pressSequentially('refund', { delay: 40 })
  await expect(p.locator('.shelf-link')).toHaveCount(1)
  await expect(p.getByPlaceholder('Filter project sources')).toHaveValue('refund')
  await go(p, path)
  await click(p, 'Unlink Verify a refund')
  await formSubmit(p, 'Remove link')
  await expect(p.locator('.shelf-link')).toHaveCount(1)
  await p.context().close()
  await phone.context().close()
  stage(
    'source library, exact UTF-8 download, typed edits, multiple folders, scoped export and restore, live permissions and phone layout',
  )
}

async function checkDictation() {
  const p = await newPage('owner'),
    dlg = dialog(p)
  const uploads = []
  p.on('request', (r) => {
    if (r.url().endsWith('/dictate')) uploads.push(r)
  })
  await go(p, 'notes')
  await click(p, 'New note')
  await expect(button(dlg, 'Dictate')).toHaveCount(0)
  await go(p, 'settings/workspace')
  const fieldName = 'Recording minutes per day'
  await field(p, fieldName).fill('3')
  await save(p, 'Save policy')
  await go(p, 'notes')
  await click(p, 'New note')
  await field(dlg, 'Title').fill('Dictation check')
  const area = dlg.locator('[name=body]')
  await area.fill('Original text')
  await click(dlg, 'Dictate')
  await click(dlg, 'Start recording')
  await expect(button(dlg, 'Stop recording')).toBeVisible()
  await expect(button(dlg, 'Create note')).toBeDisabled()
  await click(dlg, 'Discard recording')
  await expect(area).toHaveValue('Original text')
  await expect(button(dlg, 'Create note')).toBeEnabled()
  assert.equal(uploads.length, 0)
  await click(dlg, 'Dictate')
  await click(dlg, 'Start recording')
  await expect(button(dlg, 'Stop recording')).toBeVisible()
  await wait(process.env.POGGLE_VOICE_FIXTURE ? 5400 : 1900)
  await click(dlg, 'Stop recording')
  await expect(button(dlg, 'Send to transcribe')).toBeVisible()
  await shot(p, 'voice-review')
  assert.equal(uploads.length, 0)
  const sound = dlg.locator('audio')
  await sound.evaluate((a) => a.play())
  await expect.poll(() => sound.evaluate((a) => a.currentTime)).toBeGreaterThan(0)
  await sound.evaluate((a) => a.pause())
  await click(dlg, 'Send to transcribe')
  await expect(field(dlg, 'Review transcript')).toHaveValue(
    'Review the checkout change before the next release.',
  )
  assert.equal(uploads.length, 1)
  assert.equal(uploads[0].headers()['content-type'], 'audio/wav')
  const bytes = uploads[0].postDataBuffer()
  assert.equal(bytes.subarray(0, 4).toString(), 'RIFF')
  assert.ok(bytes.length >= 32044 && bytes.length <= 960044)
  assert.equal(bytes.readUInt32LE(40), bytes.length - 44)
  assert.equal(bytes.readUInt32LE(24), 16000)
  if (process.env.POGGLE_VOICE_FIXTURE) {
    const { writeFileSync } = await import('node:fs')
    writeFileSync('generated/localhost/voice-check.wav', bytes)
  }
  await expect(area).toHaveValue('Original text')
  await field(dlg, 'Review transcript').fill('Review the approved change.')
  await shot(p, 'voice-transcript')
  await p.setViewportSize({ width: 390, height: 840 })
  await fit(p, 'dictation')
  await shot(p, 'mobile-dictation')
  await click(dlg, 'Insert text')
  await expect(area).toHaveValue('Original text Review the approved change.')
  await expect(dlg.locator('audio')).toHaveCount(0)
  await formSubmit(p, 'Create note')
  await expect(p.getByText('Original text Review the approved change.')).toBeVisible()
  await go(p, 'settings/workspace')
  await expect(p.getByText(/seconds used today over 1 request/)).toBeVisible()
  await field(p, fieldName).fill('0')
  await save(p, 'Save policy')
  await p.context().close()
  stage(
    'dictation opt-in, cancel, local preview, one reviewed upload, edit before inserting, mobile and daily use',
  )
}
async function checkWorkflow({ third }) {
  const project = third.id
  const p = await newPage('owner'),
    phone = await newPage('reviewer', 375, 820)
  const command = async (page, op, input, key = true) => {
    const res = await page.request.post(origin + '/api/v1/command', {
      headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
      data: { op, input, ...(key ? { key: crypto.randomUUID() } : {}) },
    })
    const body = await res.json()
    assert.equal(res.status(), 200, JSON.stringify(body.error))
    return body.data
  }
  await go(p, 'workflows?project=' + project)
  await click(p, 'New workflow')
  await show(p, 'Setup')
  await field(p, 'Starting point').selectOption('release')
  await field(p, 'Run limit').fill('3')
  await click(p, 'Edit first step')
  await field(p, 'Exclusive resources').fill('staging/scope, qa/inspections')
  await field(p, 'Step identifier').fill('baseline')
  await click(p, 'Next step')
  await expect(p.getByLabel('Confirm the change · baseline')).toBeChecked()
  await click(p, 'Move earlier')
  await expect(p.getByText('Keep prerequisites before the steps that use them.')).toBeVisible()
  await click(p, 'Next step')
  await show(p, 'Step 3')
  await fit(p, 'workflow editor')
  await shot(p, 'workflow-builder')
  await click(p, 'Next step')
  await click(p, 'Review steps')
  await expect(p.locator('.flow-outline li')).toHaveCount(4)
  await shot(p, 'workflow-review')
  await click(p, 'Save draft')
  await show(p, 'Release readiness')
  await click(p, 'Activate')
  await expect(dialog(p)).toContainText('3 · 1 at once')
  await dialog(p).getByRole('checkbox').check()
  await formSubmit(p, 'Activate')
  await expect(button(p, 'Start run')).toBeVisible()
  await p.locator('.flow-outline summary').first().click()
  await fit(p, 'workflow definition')
  await shot(p, 'workflow')
  const start = async (n) => {
    await click(p, 'Start run')
    await field(dialog(p), 'Run input').fill('orders-rc.' + n)
    await formSubmit(p, 'Start run')
    await show(p, 'Release readiness · Run ' + n)
    await expect(p.locator('.timeline li')).toHaveCount(4)
    await waitLive(p)
    return p.url().split('/app/')[1]
  }
  const path = await start(1)
  await go(phone, path)
  await waitLive(phone)
  await expect(button(phone, 'Cancel run')).toHaveCount(0)
  const id = path.split('/')[1].split('?')[0]
  const run = await command(p, 'workflow.run', { id }, false)
  const one = async (i) => {
    const task = run.items[i].id
    const { leases } = await command(p, 'work.claim', { project, task })
    assert.equal(leases.length, 1)
    const r = await command(p, 'work.step', {
      task,
      session: leases[0].session,
      action: 'submit',
      progress: 'Compared the revision to the approved branch.',
      usage: { tokens: 320 + i, cents: 2 },
      artifact: { output: 'Release record ' + (i + 1) },
    })
    assert.equal(r.state, 'review')
    const result = await command(phone, 'work.review', {
      task,
      run: r.run,
      decision: 'accept',
      expected: r.version,
      reason: 'Checked the reference, revision and evidence.',
    })
    assert.equal(result.state, 'accepted')
  }
  await one(0)
  await one(1)
  await expect(phone.locator('.timeline .state-accepted')).toHaveCount(2, { timeout: 10000 })
  await fit(phone, 'mobile workflow')
  await shot(phone, 'mobile-workflow')
  await fit(p, 'workflow instance')
  await shot(p, 'workflow-run')
  await phone.locator('.timeline button').first().click()
  await show(phone, 'Confirm the change')
  await expect(phone.locator('.workflow-origin')).toContainText('Run 1')
  await expect(button(phone, 'Edit task')).toHaveCount(0)
  await phone.locator('.workflow-origin button').click()
  await show(phone, 'Release readiness · Run 1')
  focused = p
  await one(2)
  await one(3)
  await click(p, 'Verify all steps')
  await expect(p.locator('.attestation')).toContainText(
    'Verified 4 signed results and their prerequisites.',
  )
  await expect(p.locator('.attestation')).toContainText('0 passed')
  await expect(p.locator('.attestation')).toContainText('4 independent decisions')
  await shot(p, 'workflow-verified')
  await click(p, 'View workflow')
  await start(2)
  await click(p, 'Cancel run')
  await field(dialog(p), 'Reason').fill('Release is no longer scheduled.')
  await formSubmit(p, 'Cancel run')
  await expect(p.locator('.timeline .state-cancelled')).toHaveCount(4)
  await click(p, 'View workflow')
  await click(p, 'Pause')
  await formSubmit(p, 'Pause')
  await click(p, 'Edit draft')
  await show(p, 'Edit workflow')
  await click(p, 'Edit first step')
  await expect(field(p, 'Exclusive resources')).toHaveValue('staging/scope, qa/inspections')
  await field(p, 'Brief').fill('Check the pinned release on {{date}}.')
  await click(p, 'Setup')
  await field(p, 'Start when').selectOption('interval')
  await field(p, 'Interval in minutes').fill('60')
  await click(p, 'Save draft')
  await show(p, 'Release readiness')
  await expect(p.locator('.flow-facts')).toContainText('Every hour')
  await click(p, 'Earlier')
  await expect(p.locator('.flow-facts')).toContainText('Manual')
  await expect(button(p, 'Activate')).toHaveCount(0)
  await click(p, 'Latest revision')
  await click(p, 'Archive')
  await formSubmit(p, 'Archive')
  await expect(p.locator('.title-row .state-archived')).toBeVisible()
  await Promise.all([p, phone].map((page) => page.context().close()))
  stage(
    'workflow authoring, immutable revisions, mobile live progress, four reviewed results, graph signatures and cancellation',
  )
}

async function checkMonitoring({ project }, settle) {
  const p = await newPage('owner')
  const headers = { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' }
  await go(p, 'monitor')
  await show(p, 'Fleet now')
  await waitLive(p)
  const row = p.locator('.fleet-summary button', { hasText: 'Queued' })
  const count = parseInt((await row.locator('strong').textContent()).replaceAll(',', ''))
  const res = await p.request.post(origin + '/api/v1/command', {
    headers,
    data: {
      op: 'work.plan',
      input: {
        project,
        tasks: [{ title: 'Watch the queue change', acceptance: 'Verify queue pressure updates' }],
      },
      key: crypto.randomUUID(),
    },
  })
  assert.equal(res.status(), 200, await res.text())
  await expect(row.locator('strong')).toHaveText((count + 1).toLocaleString('en-US'), { timeout: 12500 })
  await field(p, 'Outcome group').selectOption('Quality')
  await expect(p.getByRole('table', { name: 'Committed outcomes' })).toContainText('Reviewer accepted')
  await fit(p, 'operator monitor')
  await shot(p, 'metrics')
  const phone = await newPage('verifier', 375, 805)
  await go(phone, 'monitor')
  await show(phone, 'Committed outcomes')
  await field(phone, 'Outcome group').selectOption('Usage')
  await expect(phone.getByText('Missing reports')).toBeVisible()
  await fit(phone, 'phone monitoring')
  await shot(phone, 'mobile-metrics')
  const inspect = async (page, name, match = false) => {
    const view = page.locator('.receipt-comparison')
    await view.locator('summary').click()
    if (match) await expect(view.locator('summary')).toContainText(/minute(s)? matched/)
    await expect(view).toContainText('Unobserved')
    await expect(view).toContainText('p95 delay')
    await view.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await fit(page, 'closed receipt list')
    await shot(page, 'receipt-' + name)
    const file = page.waitForEvent('download')
    await click(page, 'Save signed copy')
    const body = readFileSync(await (await file).path(), 'utf8')
    const archive = JSON.parse(body)
    const evidence = archive.report
    const script = await import('../generated/site/skills/poggle/scripts/poggle.mjs')
    const auth = await page.request.post(origin + '/api/v1/command', {
      headers,
      data: { op: 'proof.key', input: {} },
    })
    const { keys } = (await auth.json()).data
    const verified = await script.runCommand(
      undefined,
      ['verify-collection', String(evidence.end), String(evidence.minutes)],
      [body],
      { pin: keys[0].kid },
    )
    assert.equal(verified.signature, 'verified')
    assert.equal(verified.status, evidence.status)
    await expect(view).toContainText('Signature checked')
    await view.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await fit(page, 'signed copy command')
    await shot(page, 'receipt-saved-' + name)
    assert.equal(evidence.schema, 'poggle.collection/1')
    assert.ok(['matched', 'empty', 'waiting'].includes(evidence.status))
    assert.equal(evidence.end - evidence.since, evidence.minutes * 60000)
    assert.equal(
      Object.values(evidence.counts).reduce((n, v) => n + v, 0),
      evidence.minutes,
    )
    assert.ok(
      !/org_acme|receiptList|lastDigest|task_|user:|agent:|@|cursor|windowId|monitorLive/.test(body),
    )
    await view.locator('summary').click()
  }
  if (!settle) {
    await inspect(p, 'wide')
    await inspect(phone, 'phone')
  }
  if (settle) {
    // Use a real DO clock and receipt. Complete the first two attempts if
    // seeding happened to cross the minute boundary.
    await expect
      .poll(
        async () => {
          const response = await p.request.get(origin + '/api/v1/monitor', { headers })
          const data = (await response.json()).data
          return data.signals?.cents
        },
        { timeout: 85000, intervals: [1000, 4000, 5000] },
      )
      .toBe(108)
    await click(p, 'Refresh')
    await show(p, 'Cost per acceptance')
    await field(p, 'Cost per human review (USD)').fill('1.25')
    await field(p, 'Target per acceptance (USD)').fill('2')
    await expect(p.locator('.cost-forecast')).toContainText('$1.79')
    await expect(p.locator('.cost-forecast')).toContainText('$1.46')
    await field(p, 'Monitoring metric').selectOption('claims')
    await p.locator('.cost-forecast').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await fit(p, 'confirmed cost scenario')
    await shot(p, 'metrics-cost')
    await click(phone, '24 hours')
    await show(phone, 'Cost per acceptance')
    await fit(phone, 'confirmed cost scenario on mobile')
    await phone.locator('.cost-forecast').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot(phone, 'mobile-cost')
    await inspect(p, 'verified', true)
    await inspect(phone, 'phone-verified', true)
  }
  // Exercise late arrivals, offline periods and a concurrent refresh in a
  // separate browser only. Underlying history in both stores stays untouched.
  await field(phone, 'Live updates').uncheck()
  const pane = phone.locator('.receipt-comparison')
  const scenario = async (mode, expected) => {
    await phone.route(
      '**/api/v1/monitor?minutes=*',
      async (route) => {
        const response = await route.fetch(),
          json = await response.json()
        const { end, checked, minutes } = json.data.collection
        const a = 'a'.repeat(43)
        const b = 'b'.repeat(43)
        const start = end - 120000
        const pending = [start - 60000, null, null]
        const copy = [start, a, start + 61000]
        json.data.collection =
          mode === 'unavailable'
            ? compareCollection(checked, minutes)
            : mode === 'waiting'
              ? compareCollection(
                  checked,
                  minutes,
                  { end, rows: [pending] },
                  { end, rows: [], truncated: false },
                  0,
                )
              : compareCollection(
                  checked,
                  minutes,
                  { end, rows: [copy, pending] },
                  { end, rows: [[start, b, start + 62000]], truncated: false },
                  1,
                )
        await route.fulfill({ response, json })
      },
      { times: 1 },
    )
    await click(phone, 'Refresh')
    await expect(pane.locator('summary')).toContainText(expected)
    if (!(await pane.evaluate((el) => el.open))) await pane.locator('summary').click()
    await expect(phone.locator('.cost-forecast')).toHaveCount(0)
    await pane.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await fit(phone, 'receipt ' + mode)
    await shot(phone, 'receipt-' + mode)
  }
  await scenario('review', '1 to review')
  await expect(pane).toContainText('Receipts differ')
  await expect(pane).toContainText('Waiting for delivery')
  // Export reads the original history again. The UI must not save a changed file.
  let changedDownload = false
  phone.on('download', () => {
    changedDownload = true
  })
  await click(phone, 'Save signed copy')
  await expect(pane.getByRole('alert')).toContainText('Refresh the period')
  assert.equal(changedDownload, false)
  await fit(phone, 'receipt changed')
  await scenario('waiting', '1 pending')
  await expect(pane).toContainText('Waiting for delivery')
  await scenario('unavailable', 'Unavailable')
  await expect(pane).toContainText('Could not compare')
  await expect(button(pane, 'Save signed copy')).toHaveCount(0)
  await click(p, 'Export JSON')
  await row.click()
  await expect(p).toHaveURL(/work.*state=queued/)
  await p.context().close()
  await phone.context().close()
  stage(
    'live fleet pressure, committed outcomes, budget controls, export and queue navigation' +
      (settle ? ' with a confirmed minute and priced reviews' : ''),
  )
}

async function checkSubscriptions({ project }) {
  const p = await newPage('owner'),
    phone = await newPage('verifier', 385, 864),
    member = await newPage('reviewer')
  const post = async (path, data, token) => {
    const res = await p.request.post(origin + '/api/v1/' + path, {
      headers: token
        ? { authorization: 'Bearer ' + token, 'x-poggle-workspace': 'org_acme' }
        : { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
      data,
    })
    const r = await res.json()
    assert.equal(res.status(), 200, JSON.stringify(r.error))
    return r.data
  }
  const command = (op, input, token) => post('command', { op, input, key: crypto.randomUUID() }, token)
  const { secret, grant } = await post('grants', {
    action: 'create',
    name: 'Release inbox',
    project,
    permissions: ['read', 'deliver'],
    hours: 24,
    key: crypto.randomUUID(),
  })
  const route = 'settings/connections?scope=' + project
  await go(p, route)
  await waitLive(p)
  await show(p, 'Admetos Events')
  await click(p, 'New subscription')
  await field(p, 'Subscription name').fill('Release changes')
  await field(p, 'Delivery grant').selectOption(grant.actor)
  await field(dialog(p), 'Changes').check()
  await shot(p, 'connection-topics')
  await formSubmit(p, 'Subscribe')
  await p.getByText('Release changes', { exact: true }).first().click()
  const {
    items: [{ id }],
  } = await command('streams', {}, secret)
  await command('note.save', { project, title: 'Release check', body: 'Internal material', expected: 0 })
  const r = await command('stream.dispatch', { id, action: 'take' }, secret)
  await command(
    'stream.dispatch',
    {
      id,
      action: 'confirm',
      ticket: r.ticket,
      digest: r.digest,
      accepted: r.batch.events.map((x) => x.id),
    },
    secret,
  )
  await show(p, 'Receiver reports')
  await fit(p, 'Connections')
  await shot(p, 'connections')
  await go(phone, route)
  await phone.getByText('Release changes', { exact: true }).click()
  await show(phone, 'Receiver reports')
  await phone.getByText('Release changes', { exact: true }).scrollIntoViewIfNeeded()
  await fit(phone, 'Mobile delivery report')
  await shot(phone, 'mobile-connections')
  await click(p, 'Pause')
  await formSubmit(p, 'Pause subscription')
  await expect(button(p, 'Resume')).toBeVisible()
  await click(p, 'Resume')
  await expect(field(p, 'Delivery grant')).toHaveValue(grant.actor)
  await formSubmit(p, 'Resume subscription')
  await click(p, 'Retire')
  await formSubmit(p, 'Retire subscription')
  await field(p, 'Subscription status').selectOption('retired')
  await expect(p.getByText('Release changes', { exact: true })).toBeVisible()
  await field(p, 'Subscription status').selectOption('current')
  await click(p, 'New subscription')
  await field(p, 'Subscription name').fill('Admetos checks')
  await field(p, 'Destination').selectOption('admetos')
  await dialog(p).getByRole('checkbox').check()
  await formSubmit(p, 'Subscribe')
  await expect(p.getByText('Admetos checks', { exact: true })).toBeVisible()
  await go(member, route)
  await show(member, 'Workspace owners and administrators only')
  await expect(button(member, 'New subscription')).toHaveCount(0)
  await Promise.all([p, phone, member].map((x) => x.context().close()))
  stage(
    'delivery settings, two live readers, pause and resume, retirement, Admetos consent and role gating',
  )
}

async function checkEffects({ project }) {
  const p = await newPage('owner')
  await go(p, 'effects?project=' + project)
  await click(p, 'New effect check')
  const d = dialog(p)
  await field(d, 'Condition name').fill('Release workspace is active')
  await field(d, 'Source').selectOption('task')
  await expect(field(d, 'Task')).toBeVisible()
  await field(d, 'Source').selectOption('project')
  await field(d, 'Expected condition').selectOption('field_changed')
  await field(d, 'Card field').selectOption('status')
  await field(d, 'Required value').fill('active')
  await d.getByLabel('Share this expectation', { exact: false }).check()
  await shot(p, 'approve-effect')
  await formSubmit(p, 'Approve condition')
  await show(p, 'Expected effect')
  await click(p, 'Check source')
  await formSubmit(p, 'Run check')
  await show(p, 'Signed observation')
  await expect(p.getByText('1 observation', { exact: true })).toBeVisible()
  await expect(p.getByText('1 of 100', { exact: true })).toBeVisible()
  await expect(button(p, 'Copy result')).toBeVisible()
  await expect(button(p, 'Verify again')).toBeVisible()
  const path = p.url().slice(app.length)
  const save = p.waitForEvent('download')
  await click(p, 'Export evidence')
  const exportFile = await save
  const bundle = JSON.parse(readFileSync(await exportFile.path(), 'utf8'))
  assert.equal(bundle.record.result, 'verified')
  assert.equal(bundle.definition.project, project)
  assert.ok(bundle.proof.receipt)
  await fit(p, 'signed source evidence')
  await shot(p, 'effect-verified')
  const phone = await newPage('reviewer', 376, 840)
  await go(phone, path)
  await show(phone, 'Signed observation')
  await expect(button(phone, 'Verify again')).toBeVisible()
  await expect(button(phone, 'Retire')).toHaveCount(0)
  await phone.locator('.effect-raw summary').click()
  await fit(phone, 'mobile evidence JSON')
  await phone.locator('.effect-raw summary').click()
  await heading(phone, 'Signed observation').scrollIntoViewIfNeeded()
  await shot(phone, 'mobile-effect')
  await click(p, 'Use in standard')
  await field(d, 'Name').fill('Release task evidence')
  await field(d, 'Key').first().fill('release_observed')
  await expect(field(d, 'Approved condition')).toHaveValue(bundle.definition.id)
  await expect(field(d, 'Required')).toBeChecked()
  await shot(p, 'effect-standard')
  await formSubmit(p, 'Publish standard')
  await show(p, 'Release task evidence')
  await click(p, 'Approved effect check')
  await show(p, 'Expected effect')
  const url = p.url().slice(app.length)
  const plan = await p.request.post(origin + '/api/v1/command', {
    headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
    data: {
      op: 'work.plan',
      key: crypto.randomUUID(),
      input: {
        project,
        tasks: [
          {
            title: 'Review receipt',
            suite: 'release_observed',
            acceptance: 'Confirm active project state',
          },
        ],
      },
    },
  })
  const planned = await plan.json()
  assert.equal(plan.status(), 200, JSON.stringify(planned.error))
  await go(p, 'task/' + planned.data.tasks[0].id)
  await click(p, 'Start task')
  await click(p, 'Submit output')
  await d.locator('[name=progress]').fill('Checked workspace readiness.')
  await field(d, 'Output').fill('Ready')
  await click(d, 'Check effect')
  await expect(d.getByText('Verified for this assignment.')).toBeVisible()
  await shot(p, 'task-observation')
  await formSubmit(p, 'Submit output')
  await expect(p.getByText('1 of 1 passed')).toBeVisible()
  await go(p, url)
  await show(p, 'Expected effect')
  await click(p, 'Retire')
  await formSubmit(p, 'Retire condition')
  await expect(p.getByText(/This condition was retired/)).toBeVisible()
  await expect(button(p, 'Copy result')).toHaveCount(0)
  await go(p, 'effects?tab=retired')
  await expect(p.getByText('Release workspace is active', { exact: true }).first()).toBeVisible()
  await phone.context().close()
  await p.context().close()
  stage(
    'effect source approval, signed evidence and export, pinned standard, narrow layout, retirement and member controls',
  )
}

async function checkProcessors({ third }) {
  const project = third.id,
    p = await newPage('owner'),
    peer = await newPage('reviewer', 390, 844)
  const command = async (page, op, input, write = true) => {
    const res = await page.request.post(origin + '/api/v1/command', {
      headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
      data: { op, input, ...(write ? { key: crypto.randomUUID() } : {}) },
    })
    const body = await res.json()
    assert.equal(res.status(), 200, JSON.stringify(body.error))
    return body.data
  }
  await go(p, 'settings/workspace')
  const limit = field(p, 'Built-in steps per day')
  await limit.fill('27')
  await save(p, 'Save policy')
  await go(p, 'settings/workspace')
  await expect(limit).toHaveValue('27')
  const record = await command(p, 'note.save', {
    project,
    title: 'September ledger',
    body: '{"rows":[{"amount":19,"ok":true},{"amount":300,"ok":false},{"amount":23,"ok":true}]}',
    expected: 0,
  })
  assert.ok(record.id)
  await go(p, 'workflows?project=' + project)
  await click(p, 'New workflow')
  await show(p, 'Setup')
  await field(p, 'Workflow name').fill('Confirm receipts')
  await click(p, 'Edit first step')
  await field(p, 'Step title').fill('Reconcile September')
  await field(p, 'Acceptance criteria').fill('Check the approved amounts in whole units.')
  await field(p, 'Executor').selectOption('sum')
  await field(p, 'List path').fill('/rows')
  await field(p, 'Number in each row').fill('/amount')
  await p.getByLabel('Include only rows with a matching value').check()
  await field(p, 'Filter path').fill('/ok')
  await click(p, 'Link notes')
  await p.getByPlaceholder('Find notes').fill('September ledger')
  await p.locator('.picker-row').filter({ hasText: 'September ledger' }).click()
  await click(p, 'Done')
  await click(p, 'Preview output')
  await expect(p.locator('.processor-preview pre')).toHaveText('42')
  await field(p, 'Filter path').fill('/noMatch')
  await expect(p.locator('.processor-preview pre')).toHaveCount(0)
  await click(p, 'Preview output')
  await expect(p.locator('.processor-preview')).toContainText('selected field')
  await field(p, 'Filter path').fill('/ok')
  await click(p, 'Preview output')
  await expect(p.locator('.processor-preview pre')).toHaveText('42')
  await field(p, 'Executor').scrollIntoViewIfNeeded()
  await fit(p, 'built-in workflow editor')
  await shot(p, 'processor-edit')
  await click(p, 'Review steps')
  await click(p, 'Save draft')
  await show(p, 'Confirm receipts')
  await p.locator('.flow-outline summary').first().click()
  await click(p, 'Check pinned sources')
  await expect(p.locator('.processor-preview pre')).toHaveText('42')
  await fit(p, 'preview pinned results')
  await shot(p, 'processor-pinned')
  await click(p, 'Activate')
  await dialog(p).getByRole('checkbox').check()
  await formSubmit(p, 'Activate')
  await click(p, 'Start run')
  await formSubmit(p, 'Start run')
  await show(p, 'Confirm receipts · Run 1')
  await expect(p.locator('.timeline .state-review')).toHaveCount(1, { timeout: 10000 })
  const path = p.url().split('/app/')[1]
  await go(peer, path)
  await peer.locator('.timeline button').first().click()
  await show(peer, 'Reconcile September')
  await expect(peer.locator('.processor-task')).toContainText('3 examined')
  await click(peer, 'Recalculate from inputs')
  await expect(peer.locator('.processor-replay')).toContainText('Exact match from the pinned inputs.')
  await fit(peer, 'built-in task on phone')
  await shot(peer, 'mobile-processor')
  const task = await command(peer, 'task', { id: peer.url().split('/task/')[1].split('?')[0] }, false)
  const r = await command(peer, 'run', { id: task.result }, false)
  assert.equal(r.artifact.output, 42)
  assert.equal(task.canAccept, true)
  await command(peer, 'work.review', {
    task: task.id,
    expected: task.version,
    decision: 'accept',
    run: r.run_id,
    reason: 'Recomputed the two approved rows.',
  })
  await expect(p.locator('.timeline .state-accepted')).toHaveCount(1, { timeout: 10000 })
  await click(p, 'Verify all steps')
  await expect(p.locator('.attestation')).toContainText('Recalculated 1 built-in result.')
  await shot(p, 'processor-verified')
  await go(p, 'settings/workspace')
  await limit.fill('0')
  await save(p, 'Save policy')
  await Promise.all([p, peer].map((t) => t.context().close()))
  stage(
    'workspace opt-in, preview drift, exact filtered rows, offline dispatch, independent phone review and stop',
  )
}

async function checkTrace() {
  const p = await newPage('owner'),
    phone = await newPage('reviewer', 390, 844)
  const command = async (page, op, input) => {
    const res = await page.request.post(origin + '/api/v1/command', {
      headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
      data: { op, input, key: crypto.randomUUID() },
    })
    const body = await res.json()
    assert.equal(res.status(), 200, JSON.stringify(body.error))
    return body.data
  }
  const project = (
    await command(p, 'project.create', {
      name: 'Payment recovery',
      goal: 'Protect each accepted payment through a release.',
    })
  ).id
  await command(p, 'suite.publish', {
    project,
    slug: 'persistence',
    name: 'Persistence after restart',
    expected: 0,
    cases: [{ key: 'replay', expected: 'durable' }],
  })
  const source = {
    title: 'Payment processing requirements',
    body: 'Replay the order after a restart.',
    project,
  }
  const note = await command(p, 'note.save', { ...source, expected: 0 })
  const plan = [
    ['Record a captured payment', []],
    ['Restart the checkout worker', [0]],
    ['Retry the webhook', [0]],
    ['Reconcile pending charges', [1, 2]],
    ['Verify rollback on mobile', [1]],
    ['Check the release candidate', [3, 4]],
    ['Prepare the release report', [5]],
  ]
  const { tasks } = await command(p, 'work.plan', {
    project,
    tasks: plan.map(([title, links], i) => ({
      ref: 'task' + i,
      title,
      acceptance: 'Verify the same charge survived.',
      suite: 'persistence',
      requires: links.map((n) => 'task' + n),
      ...(i === 0 ? { notes: [note.id] } : {}),
    })),
  })
  let run
  for (const { id: task } of tasks) {
    const {
      leases: [l],
    } = await command(p, 'work.claim', { project, task })
    const result = await command(p, 'work.step', {
      task,
      session: l.session,
      action: 'submit',
      progress: 'Checked the restart.',
      artifact: { output: 'durable' },
    })
    run = result.run
    await command(phone, 'work.review', {
      task,
      run,
      expected: result.version,
      decision: 'accept',
      reason: 'Matched the recorded charge.',
    })
  }
  const invalidate = async () =>
    command(p, 'note.save', {
      ...source,
      id: note.id,
      expected: 1,
      body: 'Replay twice, including a restart.',
    })
  const afterEdit = await checkArchive(project, run)
  const key = (await command(p, 'proof.key', {})).keys[0].kid
  const { desktop, small } =
    process.env.POGGLE_FLOW === 'archive'
      ? { desktop: p, small: phone }
      : { desktop: await newPage('owner'), small: await newPage('reviewer', 390, 844) }
  const changed = await checkDeliveries(desktop, small, project, plan, key)
  if (process.env.POGGLE_FLOW === 'archive') {
    await invalidate()
    await changed()
    await afterEdit()
    await p.context().close()
    await phone.context().close()
    return
  }
  await go(p, 'graph?project=' + project)
  await click(p, 'List')
  await p.locator('.graph-list').getByText(plan.at(-1)[0]).click()
  await click(p, 'Trace')
  await show(p, 'Dependency trace')
  await waitLive(p)
  await expect(p.locator('.trace-row')).toHaveCount(7)
  await click(p, 'Verify chain')
  await expect(p.getByText('7 signed results verified')).toBeVisible()
  await p.locator('.trace-row').first().press('End')
  await expect(p.locator('.trace-row').last()).toBeFocused()
  await expect(p.locator('.trace-path li')).toHaveCount(5)
  await fit(p, 'upstream proof')
  await shot(p, 'trace')
  const received = p.waitForEvent('download')
  await click(p, 'Export summary')
  const summary = JSON.parse(readFileSync(await (await received).path(), 'utf8'))
  assert.deepEqual([summary.checked, summary.edges, summary.manual, summary.run], [7, 8, 0, run])
  await go(phone, 'note/' + note.id + '?project=' + project)
  await click(phone, 'Trace impact')
  await show(phone, 'Dependency trace')
  await expect(phone.locator('.trace-row')).toHaveCount(7)
  await phone.getByPlaceholder('Find in trace').fill('release report')
  await expect(phone.locator('.trace-row')).toHaveCount(1)
  await expect(phone.locator('.trace-path li')).toHaveCount(6)
  await fit(phone, 'filtered path')
  await shot(phone, 'mobile-trace')
  await go(phone, 'suite/persistence?project=' + project)
  await click(phone, 'Trace usage')
  await expect(phone.locator('.trace-row')).toHaveCount(7)
  await fit(phone, 'standard trace')
  await click(phone, 'Unaccepted 0')
  await show(phone, 'All shown tasks are accepted')
  await click(phone, 'Clear filters')
  await go(phone, 'task/' + tasks.at(-1).id + '?project=' + project)
  await click(phone, 'Trace dependencies')
  await click(phone, 'Verify chain')
  await expect(phone.getByText('7 signed results verified')).toBeVisible()
  await fit(phone, 'mobile proof')
  await shot(phone, 'mobile-checked')
  await invalidate()
  await changed()
  await desktop.context().close()
  await small.context().close()
  await afterEdit()
  for (const page of [p, phone]) {
    await expect(button(page, 'Unaccepted 7')).toBeVisible({ timeout: 12000 })
    await expect(button(page, 'Export summary')).toHaveCount(0)
    await expect(button(page, 'Verify chain')).toHaveCount(0)
  }
  await expect(p.locator('.trace-inspector h2')).toHaveText(plan[0][0])
  await go(p, 'evals/runs/' + run + '?project=' + project)
  await click(p, 'Trace inputs')
  await expect(p.getByText(/The paths below describe the current task/)).toBeVisible()
  await click(p, 'Dependents')
  await expect(p.locator('.trace-row')).toHaveCount(1)
  await go(p, 'note/' + note.id + '?project=' + project)
  await click(p, 'Trace impact')
  await p.locator('.trace-row').last().click()
  await fit(p, 'reopened trace')
  await shot(p, 'trace-change')
  await command(p, 'work.plan', {
    project,
    tasks: Array(40).fill({ title: 'Additional recovery case', acceptance: 'Check', notes: [note.id] }),
  })
  await click(p, 'Show more')
  await expect(p.locator('.trace-row')).toHaveCount(47)
  await p.context().close()
  await phone.context().close()
  stage(
    'trace work, notes, results and standards, desktop and mobile signatures, filtered paths, keyboard, partial result and live invalidation',
  )
}

async function checkSourcePlans({ project }) {
  const { sourceOptions, sourcePlanDigest } =
    await import('../generated/site/skills/poggle/scripts/poggle.mjs')
  for (const mobile of [false, true]) {
    const p = await newPage('owner', mobile ? 390 : 1366, mobile ? 844 : 900)
    await go(p, 'settings/connections?scope=' + project)
    const prefix = mobile ? 'mobile-' : ''
    await show(p, 'Cross-product checks')
    await fit(p, 'connections')
    await shot(p, prefix + 'product-access')
    await click(p, 'Compare sources')
    const d = dialog(p)
    await expect(field(d, 'Product')).toHaveValue('operate')
    await expect(field(d, 'Record type')).toHaveValue('task')
    await expect(button(d, 'Review plan')).toBeDisabled()
    await field(d, 'Record ID').fill('closing')
    await field(d, 'Graph field').selectOption('state')
    await field(d, 'Graph value').selectOption('done')
    await click(d, 'Paste URN')
    await expect(field(d, 'Admetos record')).toHaveValue('urn:admetos:operate:task:closing')
    await click(d, 'Choose product')
    await field(d, 'Product').selectOption('orbit')
    await field(d, 'Record type').selectOption('task')
    await field(d, 'Record ID').fill('alias')
    await expect(d.getByText(/lowercase UUID/)).toBeVisible()
    await expect(field(d, 'Also check Orbit directly')).toHaveCount(0)
    await field(d, 'Record ID').fill('42f552e0-cc0d-4693-a48f-7ace889042ef')
    await expect(field(d, 'Also check Orbit directly')).toBeVisible()
    await field(d, 'Product').selectOption('symbolic')
    await field(d, 'Record type').selectOption('release_run')
    await expect(field(d, 'Record ID')).toHaveValue('')
    await field(d, 'Record ID').fill('release8')
    await expect(d.getByText('This record supports a graph check only.')).toBeVisible()
    await field(d, 'Product').selectOption('operate')
    await field(d, 'Record type').selectOption('task')
    await field(d, 'Record ID').fill('closing')
    await field(d, 'Graph value').selectOption('done')
    await field(d, 'Maximum age of the graph record').selectOption('300')
    const direct = field(d, 'Also check Operate directly')
    await direct.check()
    await field(d, 'Product field').selectOption('category')
    await field(d, 'Product value').selectOption('complete')
    await field(d, 'Product value').blur()
    await expect(d.getByText('urn:admetos:operate:task:closing', { exact: true })).toBeVisible()
    await fit(p, 'source selector')
    const noOverflow = async (at) =>
      assert.ok(
        await d.locator('.modal-fields:visible').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        at,
      )
    await noOverflow('selector')
    await shot(p, prefix + 'source-plan')
    await click(d, 'Review plan')
    await show(d, 'Review source plan')
    await expect(d.getByRole('region', { name: 'Source plan summary' })).toBeFocused()
    await click(d, 'Edit')
    await expect(button(d, 'Review plan')).toBeFocused()
    await expect(field(d, 'Product value')).toHaveValue('complete')
    await expect(field(d, 'Graph value')).toHaveValue('done')
    await click(d, 'Review plan')
    await noOverflow('review')
    await shot(p, prefix + 'source-review')
    const event = p.waitForEvent('download')
    await click(d, 'Download plan')
    const file = await event
    assert.equal(file.suggestedFilename(), 'poggle-sources.json')
    const json = JSON.parse(readFileSync(await file.path(), 'utf8'))
    const opts = sourceOptions({ team: 'admetos', project, org: 'org_acme', transport: 'admetos' }, json)
    assert.equal(opts.checks.length, 2)
    assert.equal(opts.checks[0].maxAgeSeconds, 300)
    assert.deepEqual(opts.checks[1].expect, { category: 'complete' })
    assert.equal(opts.checks[1].urn, 'urn:admetos:operate:task:closing')
    await expect(d.locator('.source-scope')).toContainText('admetos.si/mcp/admetos')
    const fingerprint = await sourcePlanDigest(json)
    const commands = d.locator('.source-host')
    await commands.locator('summary').click()
    await expect(commands).toContainText(fingerprint)
    await expect(commands).toContainText('inspect-sources --summary')
    await expect(commands).toContainText('compare-sources --checked')
    await click(d, 'Add a record')
    await field(d, 'Record ID').fill('closing')
    await expect(d.getByRole('alert')).toContainText('already in the plan')
    await expect(button(d, 'Review plan')).toBeDisabled()
    await field(d, 'Product').selectOption('scalar')
    await field(d, 'Record type').selectOption('company')
    await field(d, 'Record ID').fill('entity7')
    await field(d, 'Maximum age of the graph record').selectOption('60')
    await field(d, 'Also check Scalar directly').check()
    await expect(d).toContainText('summary option')
    await field(d, 'Product value').selectOption('ENRICHED')
    await click(d, 'Review plan')
    await expect(d.locator('.source-meter')).toContainText('2 records · Up to 4 reads')
    await expect(d.locator('.source-rows')).toContainText('ENRICHED')
    await expect(button(d, 'Set up effect check')).toHaveCount(0)
    await click(d, 'Edit Scalar entity7')
    await expect(field(d, 'Maximum age of the graph record')).toHaveValue('60')
    await expect(field(d, 'Product value')).toHaveValue('ENRICHED')
    await field(d, 'Product value').selectOption('ARCHIVED')
    await click(d, 'Cancel')
    await expect(d.locator('.source-rows')).toContainText('ENRICHED')
    await click(d, 'Edit Scalar entity7')
    await field(d, 'Product value').selectOption('NEW')
    await click(d, 'Review plan')
    await expect(d.locator('.source-rows')).toContainText('NEW')
    await click(d, 'Remove Operate closing')
    await expect(d).toContainText('Record removed')
    await click(d, 'Undo')
    await expect(d.locator('.source-rows li')).toHaveCount(2)
    await fit(p, 'source records')
    await noOverflow('source records')
    await shot(p, prefix + 'sources-many')
    await commands.locator('summary').click()
    const listFile = p.waitForEvent('download')
    await click(d, 'Download plan')
    const many = JSON.parse(readFileSync(await (await listFile).path(), 'utf8'))
    const multi = sourceOptions({ team: 'admetos', project, org: 'org_acme', transport: 'admetos' }, many)
    assert.equal(multi.checks.length, 4)
    assert.equal(multi.checks[3].expect.status, 'NEW')
    assert.deepEqual(multi.checks.slice(0, 2), opts.checks)
    const pin = await sourcePlanDigest(many)
    assert.notEqual(pin, fingerprint)
    await expect(commands).toContainText(pin)
    await commands.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await noOverflow('source commands')
    await shot(p, prefix + 'sources-verify')
    if (mobile) {
      await p.setViewportSize({ width: 320, height: 680 })
      await fit(p, 'minimum width source review')
      await noOverflow('minimum width source review')
      await shot(p, 'small-sources-verify')
      await p.setViewportSize({ width: 390, height: 844 })
    }
    await click(d, 'Remove Scalar entity7')
    await expect(commands).toContainText(fingerprint)
    await click(d, 'Set up effect check')
    await show(d, 'New effect check')
    await expect(field(d, 'Object URN')).toHaveValue(opts.checks[0].urn)
    await expect(field(d, 'Required value')).toHaveValue('done')
    await expect(field(d, 'Card field')).toHaveValue('state')
    await fit(p, 'condition from source')
    if (!mobile) {
      await field(d, 'Object URN').fill('urn:admetos:operate:task:another')
      await expect(field(d, 'Required value')).toHaveValue('')
      await field(d, 'Object URN').fill(opts.checks[0].urn)
      await expect(field(d, 'Required value')).toHaveValue('done')
    }
    await field(d, 'Condition name').fill(prefix + 'Closing task reported done')
    await field(d, 'Occurrence event ID (optional)').fill('event1')
    await d.getByLabel('Share this expectation', { exact: false }).check()
    await formSubmit(p, 'Approve condition')
    await show(p, 'Expected effect')
    await click(p, 'Check source')
    await formSubmit(p, 'Run check')
    await show(p, 'Signed observation')
    const exported = p.waitForEvent('download')
    await click(p, 'Export evidence')
    const bundle = JSON.parse(readFileSync(await (await exported).path(), 'utf8'))
    assert.equal(bundle.record.result, 'verified')
    assert.equal(bundle.definition.project, project)
    assert.equal(bundle.definition.source, 'admetos')
    assert.equal(bundle.definition.condition.urn, opts.checks[0].urn)
    assert.equal(bundle.definition.condition.event_id, 'event1')
    assert.equal(bundle.definition.condition.value, opts.checks[0].expect.state)
    assert.ok(bundle.proof.receipt)
    await fit(p, 'signed graph evidence')
    await shot(p, prefix + 'source-result')
    await p.context().close()
  }
  stage('desktop and mobile source selection, scoped plan export, signed graph check and export')
}

async function checkIncidents({ project }) {
  const p = await newPage('owner'),
    phone = await newPage('verifier', 390, 844),
    peer = await newPage('reviewer')
  const command = async (op, input = {}, write = true) => {
    const response = await p.request.post(origin + '/api/v1/command', {
      headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
      data: { op, input, ...(write ? { key: crypto.randomUUID() } : {}) },
    })
    const body = await response.json()
    assert.equal(response.status(), 200, JSON.stringify(body.error))
    return body.data
  }
  const workspace = () => command('workspace', {}, false)
  const original = await workspace()
  const dailyTokens = original.budget.used.tokens + original.budget.reserved.tokens + 50000
  await command('policy.save', {
    expected: original.policyVersion,
    values: { ...original.policy, dailyTokens },
  })
  for (const page of [p, phone]) {
    await go(page, 'monitor?minutes=360')
    const health = page.getByRole('link', { name: 'Admetos health' })
    await expect(health).toHaveAttribute(
      'href',
      'https://admetos.si/dashboard/products/poggle?org=admetos&view=health&minutes=360',
    )
    await fit(page, 'workspace health')
    await shot(page, page === p ? 'workspace-health' : 'workspace-health-phone')
    await click(page, '24 hours')
    await expect(health).toHaveAttribute('href', /minutes=1440$/)
    await expect(page).toHaveURL(/monitor\?minutes=1440$/)
  }
  await go(p, 'monitor/rules')
  await show(p, 'Workspace rules')
  await fit(p, 'alert presets')
  await shot(p, 'alert-rules')
  // Present a transparent test history for the editor only. Every rule
  // mutation and the live incident below still traverse the actual Worker.
  await p.route(
    '**/api/v1/monitor?minutes=60',
    async (route) => {
      const response = await route.fetch()
      const body = await response.json()
      const since = body.data.since
      body.data.series = Array.from({ length: 60 }, (_, i) => {
        const calls = i % 7 === 5 ? 12 : i === 17 ? 0 : 100
        const over = (i >= 15 && i < 21) || (i >= 36 && i < 39) ? Math.floor(calls / 10) : 0
        return {
          name: String(since + 60000 * i),
          objectives: [
            {
              channel: 'mcp',
              calls,
              errors: 0,
              denied: 0,
              conflicts: 0,
              histogram: [0, 0, 0, 0, calls - over, over, 0, 0, 0, 0],
            },
          ],
        }
      }).filter((_, i) => i !== 8 && i !== 9)
      await route.fulfill({ response, json: body })
    },
    { times: 1 },
  )
  await click(p, 'Slow calls')
  const form = dialog(p)
  await expect(field(form, 'Condition')).toHaveValue('slow')
  await field(form, 'Channel').selectOption('mcp')
  await field(form, 'Maximum rate (%)').fill('1.25')
  await field(form, 'Latency budget').selectOption('500')
  const plot = form.locator('.rule-plot button')
  await expect(plot).toHaveCount(60)
  const coverage = form.locator('.rule-coverage')
  await expect(coverage).toContainText('8 below minimum')
  await expect(coverage).toContainText('1 without calls')
  await expect(coverage).toContainText('2 missing')
  await field(form, 'Minimum calls per minute').fill('101')
  await expect(coverage).toContainText('No span met the sample requirements')
  await field(form, 'Minimum calls per minute').fill('20')
  await expect(coverage).not.toContainText('No span met the sample requirements')
  await plot.last().focus()
  await p.keyboard.press('Home')
  await expect(plot.first()).toBeFocused()
  await p.keyboard.press('ArrowRight')
  await expect(plot.nth(1)).toBeFocused()
  await field(form, 'Minimum calls per minute').focus()
  await fit(p, 'rule preview')
  await shot(p, 'alert-preview')
  await formSubmit(p, 'Enable rule')
  await expect(p.locator('.objective-list')).toContainText('1.25%')
  await go(phone, 'monitor/incidents')
  await waitLive(phone)
  await expect(phone.getByRole('heading', { name: /^Active incidents/ })).toBeVisible()
  await expect(phone.locator('.incident-board')).toContainText('1 rule enabled')
  await click(p, 'New alert rule')
  await field(form, 'Condition').selectOption('tokens')
  await field(form, 'Threshold (%)').fill('100')
  await formSubmit(p, 'Enable rule')
  const rule = p.locator('.objective-row').filter({ hasText: 'Daily token allowance' })
  await expect(rule).toContainText('Within limit')
  const { tasks } = await command('work.plan', {
    project,
    tasks: [
      {
        title: 'Rehearse a large reservation',
        acceptance: 'Record the resulting alert.',
        suite: 'release',
        tokens: 50000,
        cents: 0,
      },
    ],
  })
  const { leases } = await command('work.claim', { project, task: tasks[0].id })
  assert.equal(leases.length, 1)
  await expect(phone.locator('.incident-list')).toContainText('Daily token allowance', { timeout: 12000 })
  await expect(rule).toContainText('Review incident')
  await fit(phone, 'mobile incident queue')
  await shot(phone, 'mobile-incident-list')
  await phone
    .getByRole('button', { name: /^Notifications/ })
    .first()
    .click()
  await click(dialog(phone), 'Recent')
  await dialog(phone)
    .getByText(/Incident opened.*Daily token allowance/)
    .first()
    .click()
  await show(phone, 'Timeline')
  await fit(phone, 'mobile incident')
  await shot(phone, 'mobile-incident-detail')
  await click(phone, 'Acknowledge')
  await formSubmit(phone, 'Acknowledge')
  await expect(phone.locator('.incident-timeline')).toContainText('Acknowledged')
  await click(rule, 'Review incident')
  await expect(p.locator('.incident-timeline')).toContainText('Acknowledged')
  await fit(p, 'incident details')
  await shot(p, 'incident-detail')
  const [file] = await Promise.all([p.waitForEvent('download'), click(p, 'Export incident')])
  const record = JSON.parse(readFileSync(await file.path(), 'utf-8'))
  assert.equal(record.kind, 'tokens')
  assert.ok(record.acknowledged)
  assert.equal(record.ended, null)
  await peer.goto(p.url())
  await expect(peer.getByText('Administrator access required')).toBeVisible()
  await expect(peer.locator('.incident-board')).toHaveCount(0)
  await go(peer, 'settings/notifications')
  await expect(peer.getByText('Monitoring incidents')).toHaveCount(0)
  await click(p, 'View rules')
  await click(rule, 'Turn off')
  await dialog(p).getByRole('checkbox').check()
  await formSubmit(p, 'Turn off rule')
  await expect(phone.locator('.incident-timeline')).toContainText('Rule turned off')
  await expect(phone.locator('.incident-heading')).toContainText('Rule disabled')
  await click(phone, 'All incidents')
  await expect(phone.locator('.incident-list')).toContainText('Rule disabled')
  await click(p, 'Notification settings')
  await expect(p.getByText('Monitoring incidents')).toBeVisible()
  await command('policy.save', { expected: (await workspace()).policyVersion, values: original.policy })
  await Promise.all([p, phone, peer].map((page) => page.context().close()))
  stage(
    'alert replay, admin-only live incidents, notification, acknowledgement, export and deliberate shutdown on two screens',
  )
}

async function checkActivation({ project }) {
  const p = await newPage('owner'),
    phone = await newPage('verifier', 390, 844),
    peer = await newPage('reviewer'),
    solo = await newPage('personal', 375, 812)
  const key = 'settings/activation?scope=' + project
  const list = (q) => q.locator('.service-checks')
  const select = (q, path) => field(q, 'Connection path').selectOption(path)
  const report = async (q, value) => expect(list(q)).toContainText(value)
  await go(p, key)
  await report(p, 'Gateway discovery')
  await expect(field(p, 'Access project')).toHaveValue(project)
  await expect(field(p, 'Connection path')).toHaveValue('agent')
  await fit(p, 'agent service access')
  await shot(p, 'service-access')
  await click(p, 'Check gateway')
  await report(p, 'Unavailable')
  await p.locator('.service-details summary').click()
  await fit(p, 'expected tools')
  await expect(p.locator('.service-data')).toContainText('view, claim, report')
  const manifestPin = (await p.request.get(origin + '/.well-known/admetos-app.json')).headers()[
    'x-poggle-manifest-sha256'
  ]
  assert.match(manifestPin, /^[a-f0-9]{64}$/)
  const review = 'https://admetos.si/operator/apps?product=poggle&pin=' + manifestPin
  await expect(p.locator('.service-data')).toContainText(manifestPin)
  await expect(p.getByRole('link', { name: 'Review in Admetos' })).toHaveAttribute('href', review)
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  await click(p, 'Copy operator link')
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), review)
  await p.locator('.service-handoff').evaluate((n) => n.scrollIntoView({ block: 'center' }))
  await shot(p, 'operator-handoff')
  await p.setViewportSize({ width: 320, height: 740 })
  await fit(p, 'operator details at narrow width')
  await p.locator('.service-handoff').evaluate((n) => n.scrollIntoView({ block: 'center' }))
  await shot(p, 'operator-handoff-narrow')
  await p.setViewportSize({ width: 1440, height: 940 })
  await click(p, 'Open agent setup')
  await click(p, 'Node')
  await expect(p.locator('pre.code-block').first()).toContainText('POGGLE_ORG=org_acme')
  await expect(p.locator('pre.code-block').first()).toContainText('POGGLE_PROJECT=' + project)
  await click(p, 'Check service access')
  await select(p, 'user')
  await report(p, 'Connect your current Admetos user ID')
  const returned = p.waitForURL(
    (url) => url.searchParams.get('tab') === 'user' && url.searchParams.get('root') === project,
  )
  await click(p, 'Review sign-in')
  await returned
  await expect(field(p, 'Connection path')).toHaveValue('user')
  await expect(field(p, 'Access project')).toHaveValue(project)
  await report(p, 'Connect your current Admetos user ID')
  await click(p, 'Connect agent')
  await expect(dialog(p).locator('input[name=subject]')).toHaveValue('user:owner')
  await p.keyboard.press('Escape')
  await expect(dialog(p)).toBeHidden()
  await select(p, 'graph')
  await report(p, 'Not checked')
  await click(p, 'Test read scope')
  await report(p, 'Confirmed')
  const f = p.waitForEvent('download')
  await click(p, 'Export check')
  const file = await f
  const bytes = readFileSync(await file.path(), 'utf8')
  const record = JSON.parse(bytes)
  assert.equal(record.path, 'graph')
  assert.equal(record.passed, 4)
  assert.equal(record.tools.expected.length, 14)
  assert.equal(record.manifestPin, manifestPin)
  assert.doesNotMatch(bytes, /org_acme|user:|__Host-|prj_|pga_|owner|demo\./)
  await file.delete()
  await fit(p, 'service read check')
  await shot(p, 'service-read')
  await click(p, 'Refresh')
  await report(p, 'Not checked')
  await select(p, 'publish')
  await click(p, 'Test publish scope')
  await report(p, 'Declined')
  await click(p, 'Open connections')
  await expect(field(p, 'Subscription project')).toHaveValue(project)
  await click(p.locator('.settings-panel'), 'Service access')
  await expect(field(p, 'Connection path')).toHaveValue('graph')
  const created = await p.request.post(origin + '/api/v1/command', {
    headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
    data: {
      op: 'project.create',
      input: { name: 'Service test', goal: 'Confirm runner readiness' },
      key: crypto.randomUUID(),
    },
  })
  assert.equal(created.status(), 200)
  const id = (await created.json()).data.id
  await go(p, 'settings/activation?path=direct&scope=' + id)
  await report(p, 'Issue a short-lived token')
  await click(p, 'Connect agent')
  await field(dialog(p), 'Agent name').fill('Managed agent')
  await expect(dialog(p).locator('input[name="subject"]')).toHaveCount(0)
  const secret = await formSubmitGrant(p)
  const actor = (await p.evaluate(() => navigator.clipboard.readText())).split('POGGLE_ACTOR=')[1]
  const { Poggle } = await import('../generated/site/skills/poggle/scripts/poggle.mjs')
  const keyResult = await p.request.post(origin + '/api/v1/command', {
    headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
    data: { op: 'proof.key', input: {} },
  })
  const pin = (await keyResult.json()).data.keys[0].kid
  await report(p, '1 on file')
  await expect(field(p, 'Access project')).toHaveValue(id)
  const host = (transport) =>
    new Poggle({
      org: 'org_acme',
      project: id,
      actor,
      pin,
      transport,
      token: secret,
      fetch: async (url, opts) => {
        const path = new URL(url).pathname
        const response = await p.request.post(origin + (path === '/mcp/apps/poggle' ? '/api/mcp' : path), {
          headers: opts.headers,
          data: opts.body,
        })
        return new Response(await response.body(), {
          status: response.status(),
          headers: response.headers(),
        })
      },
    })
  const testRunner = async (page, wire, name) => {
    if (page !== p) await go(page, 'settings/activation?path=direct&scope=' + id)
    await click(page, 'Verify a runner')
    const d = dialog(page)
    await expect(field(d, 'Project grant').locator('option')).toHaveCount(2)
    await field(d, 'Project grant').selectOption({ index: 1 })
    await field(d, 'Runner interface').selectOption(wire)
    await fit(page, 'pick ' + name)
    await shot(page, 'connection-' + name + '-select')
    await click(d, 'Create request')
    await expect(button(d, 'Save request.json')).toBeVisible()
    const downloading = page.waitForEvent('download')
    await click(d, 'Save request.json')
    const file = await downloading
    const bytes = readFileSync(await file.path(), 'utf8')
    await file.delete()
    assert.doesNotMatch(bytes, /org_acme|pga_|prj_|demo\.|Managed agent/)
    assert.ok(!bytes.includes(secret))
    const request = JSON.parse(bytes)
    assert.equal(request.wire, wire)
    const reply = await host(wire).checkAccess(request)
    const textbox = field(d, '3. Paste the signed response')
    await fit(page, 'issue ' + name)
    await shot(page, 'connection-' + name + '-request')
    await textbox.fill('{"receipt":"expired"}')
    await click(d, 'Verify receipt')
    await expect(d.getByRole('alert')).toContainText('Could not confirm')
    await expect(textbox).toHaveValue('')
    await textbox.fill(JSON.stringify(reply))
    await click(d, 'Verify receipt')
    await expect(d.getByRole('status')).toContainText('Connection verified')
    await fit(page, 'verified ' + name)
    await shot(page, 'connection-' + name + '-verified')
    await click(d, 'Done')
    await expect(d).toBeHidden()
  }
  await testRunner(p, 'mcp', 'wide')
  await testRunner(phone, 'api', 'phone')
  await phone.setViewportSize({ width: 320, height: 720 })
  await testRunner(phone, 'mcp', 'narrow')
  await phone.setViewportSize({ width: 390, height: 844 })
  stage(
    'grant selection, signed runner check from the published kit, local proof review and active project check on three widths',
  )
  await click(p, 'Open agent setup')
  await expect(p.locator('pre.code-block').first()).toContainText('POGGLE_TOKEN')
  await go(phone, key + '&path=graph')
  await click(phone, 'Test read scope')
  await report(phone, 'Confirmed')
  await fit(phone, 'service status')
  await shot(phone, 'mobile-service')
  await phone.locator('.service-details summary').click()
  await fit(phone, 'service details')
  await shot(phone, 'mobile-service-details')
  await go(solo, 'settings/activation?path=graph')
  await report(solo, 'Blocked')
  await expect(button(solo, 'Test read scope')).toBeDisabled()
  await expect(field(solo, 'Access project')).toBeDisabled()
  await fit(solo, 'service setup')
  await shot(solo, 'mobile-service-new')
  const fresh = await newPage()
  await go(fresh, 'settings/activation?path=publish&scope=' + project + '&checked=1&filter=private')
  await expect(field(fresh, 'Connection path')).toHaveValue('publish')
  await expect(field(fresh, 'Access project')).toHaveValue(project)
  assert.equal(new URL(fresh.url()).search, '?tab=publish&root=' + project)
  await report(fresh, 'Not checked')
  await go(fresh, 'settings/activation?path=direct&scope=prj_' + 'a'.repeat(32))
  await expect(fresh.locator('.service-access [role=alert]')).toContainText('unavailable here')
  await expect(list(fresh)).toHaveCount(0)
  await field(fresh, 'Access project').selectOption(project)
  await report(fresh, 'Project grant')
  await fresh.context().close()
  let sent = 0
  peer.on('request', (r) => {
    if (r.url().endsWith('/api/v1/activation')) sent++
  })
  await go(peer, key)
  await expect(button(peer, 'Service access')).toHaveCount(0)
  await show(peer, 'Workspace owners and administrators only')
  assert.equal(sent, 0)
  for (const q of [p, peer, solo, phone]) await q.context().close()
  stage('five service access paths, grant return, export privacy and workspace roles')
}

async function checkDeliveries(p, phone, project, rows, pin) {
  const { deliveryPlan, verifyDeliveries } =
    await import('../generated/site/skills/poggle/scripts/poggle.mjs')
  const fitDelivery = async (screen, name) => {
    await fit(screen, name)
    const overflows = await dialog(screen).evaluate((el) =>
      [
        el,
        ...el.querySelectorAll(
          '.modal-fields,.dialog-footer,.delivery-pick,.delivery-policies,.code-command',
        ),
      ]
        .filter((d) => d.scrollWidth > d.clientWidth + 2)
        .map((d) => d.className),
    )
    assert.deepEqual(overflows, [])
    await shot(screen, name)
  }
  const download = async (dlg, title) => {
    const pending = p.waitForEvent('download')
    await click(dlg, title)
    const file = await pending
    const content = readFileSync(await file.path(), 'utf8')
    await file.delete()
    return JSON.parse(content)
  }
  const [desktop, mobile] = [dialog(p), dialog(phone)]
  for (const screen of [p, phone]) {
    await go(screen, (screen === p ? 'runs?' : 'work?state=accepted&') + 'project=' + project)
    await waitLive(screen)
    await click(screen, 'Review deliverables')
    const dlg = dialog(screen)
    await expect(field(dlg, 'Delivery project')).toHaveValue(project)
    await expect(dlg.getByRole('checkbox')).toHaveCount(7)
    await expect(button(dlg, 'Review selection')).toBeDisabled()
    if (screen === p) {
      await click(dlg, 'Add page')
      await expect(dlg.getByText('7 selected', { exact: true })).toBeVisible()
      await field(dlg, 'Delivery project').selectOption('')
      await field(dlg, 'Delivery project').selectOption(project)
      await expect(dlg.getByText('0 selected', { exact: true })).toBeVisible()
      await field(dlg, 'Search accepted work').fill('release')
      await expect(dlg.getByRole('checkbox')).toHaveCount(2)
      await click(dlg, 'Add page')
      await field(dlg, 'Search accepted work').fill('')
      await expect(dlg.getByRole('checkbox')).toHaveCount(7)
    } else {
      for (const [title] of rows.slice(-2)) await field(dlg, title).check()
    }
    await expect(dlg.getByText('2 selected', { exact: true })).toBeVisible()
    await fitDelivery(screen, screen === p ? 'delivery-choose' : 'delivery-phone-choose')
    await click(dlg, 'Review selection')
    await field(dlg, 'Read limit').fill('1')
    await expect(button(dlg, 'Verify selection')).toBeDisabled()
    await field(dlg, 'Read limit').fill('32')
    await field(dlg, 'Independent review coverage').selectOption('all')
    if (screen === phone) {
      await field(dlg, 'Reproduction coverage').selectOption('selected')
      await click(dlg, 'Verify selection')
      await expect(dlg.getByText('More evidence needed')).toBeVisible()
      await expect(dlg.getByText(/2 missing reproductions/)).toBeVisible()
      await fitDelivery(screen, 'delivery-phone-hold')
      await field(dlg, 'Reproduction coverage').selectOption('project')
      await expect(dlg.getByText('More evidence needed')).toHaveCount(0)
    }
    await click(dlg, 'Verify selection')
    await expect(dlg.getByText('Selection verified')).toBeVisible()
    await expect(dlg.getByText(/7 results checked · 8 links/)).toBeVisible()
    await fitDelivery(screen, screen === p ? 'delivery-verified' : 'delivery-phone-verified')
  }
  focused = p
  const file = await download(desktop, 'Save historical evidence')
  await desktop.getByText('Hand off to a runner').click()
  const plan = await download(desktop, 'Download selection')
  const { fingerprint } = await deliveryPlan(plan)
  await expect(desktop.getByText(fingerprint, { exact: true })).toBeVisible()
  await expect(desktop.getByText(pin, { exact: true })).toBeVisible()
  const report = await verifyDeliveries(file, plan, { org: 'org_acme', project, pin, planPin: fingerprint })
  assert.equal(report.status, 'historical')
  assert.equal(report.selected, 2)
  assert.equal(report.checked, 7)
  assert.equal(report.independent, 7)
  assert.equal(report.meetsPolicy, true)
  assert.ok(!JSON.stringify(file).includes('durable'))
  await fitDelivery(p, 'delivery-handoff')
  await phone.setViewportSize({ width: 320, height: 690 })
  await mobile.getByText('Hand off to a runner').click()
  await mobile.getByText(pin, { exact: true }).scrollIntoViewIfNeeded()
  await fitDelivery(phone, 'delivery-narrow')
  await click(mobile, 'Close dialog')
  await click(phone, 'Review deliverables')
  await click(mobile, 'Open files')
  const sent = []
  const track = (request) => {
    if (request.postData()) sent.push(request.postData())
  }
  phone.on('request', track)
  const attach = (label, body) =>
    field(mobile, label + ' JSON').setInputFiles({
      name: 'private-selection-with-a-long-name-to-check-file-widths.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(body)),
    })
  const proof = field(mobile, 'Selection fingerprint')
  await proof.fill(fingerprint)
  await attach('Choose selection', { ...plan, review: 'project' })
  await click(mobile, 'Check files')
  await expect(mobile.getByText(/fingerprint and evidence must match/)).toBeVisible()
  await attach('Choose selection', plan)
  await attach('Add evidence', { ...file, closing: 'wrong' })
  await click(mobile, 'Check files')
  await expect(mobile.getByText(/signature could not be verified/)).toBeVisible()
  await attach('Add evidence', file)
  await fitDelivery(phone, 'delivery-files')
  await click(mobile, 'Check files')
  await expect(mobile.getByText(/Signed history verified/)).toBeVisible()
  await expect(field(mobile, 'Read limit')).toHaveCount(0)
  await expect(mobile.locator('.delivery-rules')).toContainText('Every result')
  await expect(field(mobile, 'Reproduction coverage')).toHaveCount(0)
  await expect(mobile.getByText('Selection verified')).toHaveCount(0)
  await fitDelivery(phone, 'delivery-historical')
  assert.ok(sent.every((data) => !data.includes('result.page')))
  await click(mobile, 'Compare live')
  await expect(mobile.getByText('Selection verified')).toBeVisible()
  await expect(mobile.getByText(/Live evidence matches/)).toBeVisible()
  phone.off('request', track)
  assert.equal(sent.filter((data) => data.includes('result.page')).length, report.pages)
  assert.ok(sent.every((data) => !data.includes(file.pages[0]) && !data.includes(fingerprint)))
  await fitDelivery(phone, 'delivery-rechecked')
  return async () => {
    for (const screen of [p, phone]) {
      await expect(dialog(screen).getByText('Check again before use')).toBeVisible({ timeout: 12000 })
      await expect(dialog(screen).getByText('Selection verified')).toHaveCount(0)
      await expect(button(dialog(screen), 'Save historical evidence')).toBeEnabled()
    }
    stage(
      'independent delivery checks, policy hold, kit replay, stale results and workspace selection at three widths',
    )
  }
}

async function checkArchive(project, run) {
  const p = await newPage('owner'),
    phone = await newPage('reviewer', 390, 844)
  for (const q of [p, phone]) {
    await go(q, 'evals/runs/' + run + '?project=' + project)
    await waitLive(q)
    await click(q, 'Result archive')
    await expect(button(dialog(q), 'Download archive')).toBeVisible()
  }
  const dlg = dialog(p)
  focused = p
  const fitDialog = async (q) => {
    await fit(q, 'result archive')
    await expect
      .poll(() =>
        dialog(q).evaluate((el) =>
          [el, ...el.querySelectorAll('.modal-fields,.dialog-footer')].every(
            (d) => d.scrollWidth <= d.clientWidth + 2,
          ),
        ),
      )
      .toBe(true)
  }
  await fitDialog(p)
  await fitDialog(phone)
  await shot(p, 'archive-create')
  await shot(phone, 'mobile-archive-create')
  const save = async (label, source = p) => {
    const pending = source.waitForEvent('download')
    await click(dialog(source), label)
    const file = await pending
    const bytes = readFileSync(await file.path())
    await file.delete()
    return JSON.parse(bytes)
  }
  const signed = await save('Download archive')
  assert.equal(signed.format, 'poggle.results/1')
  assert.equal(Object.hasOwn(signed, 'artifact'), false)
  assert.ok(signed.pages.length > 1)
  await expect(dlg.getByText('Archive created')).toBeVisible()
  await expect(dlg.locator('.file-counts')).toContainText('7Results')
  await expect(dlg.getByText('Live results unconfirmed')).toBeVisible()
  await dlg.getByText('Include the final output').check()
  const withOutput = await save('Download archive')
  assert.deepEqual(withOutput.artifact, { output: 'durable' })
  await click(dlg, 'Compare live')
  await expect(dlg.getByText('Live results match')).toBeVisible()
  await shot(p, 'archive-matched')
  await click(dlg, 'Check a file')
  const file = (q, value) =>
    field(dialog(q), 'Result archive file').setInputFiles({
      name: 'result.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(value)),
    })
  const altered = { ...withOutput, artifact: { output: 'Discard this fixture output' } }
  const requests = []
  const watch = (req) => {
    if (req.method() === 'POST' && req.postData()) requests.push(req.postData())
  }
  p.on('request', watch)
  await file(p, altered)
  await expect(dlg.getByText(/output differs/)).toBeVisible()
  await expect(button(dlg, 'Compare live')).toHaveCount(0)
  await file(p, { ...signed, pages: signed.pages.slice(0, -1) })
  await expect(dlg.getByText(/missing signed prerequisites/)).toBeVisible()
  await file(p, withOutput)
  await expect(dlg.getByText('Archive verified')).toBeVisible()
  await expect(dlg.getByText('Live results unconfirmed')).toBeVisible()
  assert.deepEqual(await save('Save verified output'), withOutput.artifact)
  await dlg.locator('summary').click()
  await fitDialog(p)
  await shot(p, 'archive-file')
  await click(dlg, 'Compare live')
  await expect(dlg.getByText('Live results match')).toBeVisible()
  assert.ok(
    !requests.some(
      (data) =>
        data.includes(signed.pages[0]) ||
        data.includes(withOutput.pages[0]) ||
        data.includes('Discard this fixture'),
    ),
  )
  p.off('request', watch)
  focused = phone
  await click(dialog(phone), 'Check a file')
  await file(phone, signed)
  await expect(dialog(phone).getByText('Archive verified')).toBeVisible()
  await expect(button(dialog(phone), 'Save verified output')).toHaveCount(0)
  await click(dialog(phone), 'Compare live')
  await expect(dialog(phone).getByText('Live results match')).toBeVisible()
  await fitDialog(phone)
  await shot(phone, 'mobile-archive-matched')
  await dialog(phone).locator('summary').click()
  await fitDialog(phone)
  await dialog(phone).getByText('Output digest', { exact: true }).scrollIntoViewIfNeeded()
  await shot(phone, 'mobile-archive-digest')
  return async () => {
    for (const page of [phone, p]) {
      await expect(dialog(page).getByText('No current acceptance')).toBeVisible({ timeout: 12000 })
      await expect(button(dialog(page), 'Compare live')).toHaveCount(0)
      await expect(dialog(page).getByText('Archive verified')).toBeVisible()
      await click(dialog(page), 'Close')
      await click(page, 'Result archive')
      await expect(button(dialog(page), 'Choose JSON file')).toBeVisible()
      await expect(button(dialog(page), 'Download archive')).toHaveCount(0)
      await file(page, signed)
      await expect(dialog(page).getByText('Archive verified')).toBeVisible()
      await expect(dialog(page).getByText('No current acceptance')).toBeVisible()
      if (page === p) await shot(p, 'archive-historical')
      await page.context().close()
    }
    stage(
      'signed historical files, private output, independent live comparison and two-screen invalidation',
    )
  }
}

async function checkRubric() {
  const p = await newPage('owner', 1350, 938)
  const command = async (op, input) => {
    const res = await p.request.post(origin + '/api/v1/command', {
      headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
      data: { op, input, key: crypto.randomUUID() },
    })
    const body = await res.json()
    assert.equal(res.status(), 200, JSON.stringify(body.error))
    return body.data
  }
  const { id: project } = await command('project.create', {
    name: 'Settlement review',
    goal: 'Release one exact reconciliation.',
  })
  await go(p, 'project/' + project)
  await p.locator('.tabs').getByText('Standards').click()
  await click(p, 'New standard')
  const d = dialog(p)
  await d.locator('[name=name]').fill('Approved totals')
  await d.locator('[name=slug]').fill('approved-totals')
  await field(d, 'Check').selectOption('agent_core')
  await expect(field(d, 'Test ID')).toHaveValue('evidence')
  const edit = d.locator('.rb-editor')
  await field(d, 'Input field').fill('/confirmed')
  await field(d, 'Weight').fill('9')
  await field(d, 'Rubric threshold (%)').fill('90')
  await field(d, 'Reviewer instructions').fill('Match the authorized total on the month-end statement.')
  await field(d, 'Weight').scrollIntoViewIfNeeded()
  await shot(p, 'rubric-edit')
  await click(d, 'Add criterion')
  await expect(button(edit, 'Test')).toBeDisabled()
  await expect(button(edit, 'JSON')).toBeDisabled()
  await field(d, 'Criterion name').fill('Final status')
  await field(d, 'Reviewer instructions').fill('Omit the word draft in a final report.')
  await field(d, 'Condition').selectOption('excludes')
  await field(d, 'Literal text').fill('draft')
  await field(d, 'Required to pass').uncheck()
  await click(edit, 'Test')
  await field(d, 'Sample output').fill('{"total":41}')
  await field(d, 'Sample note').fill('{"confirmed":42}')
  await click(d, 'Test sample')
  await expect(edit.locator('[role=status]')).toContainText('10%')
  await field(d, 'Sample output').fill('{"total":42,"note":"draft"}')
  await expect(edit.locator('[role=status]')).toHaveCount(0)
  await click(d, 'Test sample')
  await expect(edit.locator('[role=status]')).toContainText('90%')
  await edit.locator('[role=status]').scrollIntoViewIfNeeded()
  await shot(p, 'rubric-try')
  await click(edit, 'JSON')
  const raw = await field(d, 'Rubric JSON').inputValue()
  await field(d, 'Rubric JSON').fill('{')
  await expect(button(d, 'Publish standard')).toBeDisabled()
  await field(d, 'Rubric JSON').fill(raw)
  await click(edit, 'Rules')
  await formSubmit(p, 'Publish standard')
  await show(p, 'Approved totals')
  await expect(p.locator('.rb-summary')).toContainText('Weight 9')
  await shot(p, 'rubric-summary')
  await click(p, 'Check output')
  await expect(d).toContainText('Run this standard on a task')
  await expect(button(d, 'Run verification')).toBeDisabled()
  await expect(button(d, 'By case')).toHaveCount(0)
  await click(d, 'New task')
  await expect(d.locator('select[name=suite]')).toHaveValue('approved-totals')
  await click(d, 'Cancel')
  const note = await command('note.save', {
    project,
    expected: 0,
    title: 'August settlement',
    body: '{"confirmed":42,"internal":"Private amount"}',
  })
  const {
    tasks: [{ id: task }],
  } = await command('work.plan', {
    project,
    tasks: [
      {
        title: 'Reconcile August',
        acceptance: 'Release the approved total.',
        suite: 'approved-totals',
        notes: [note.id],
      },
    ],
  })
  const {
    leases: [{ session }],
  } = await command('work.claim', { project, task })
  const { run } = await command('work.step', {
    task,
    session,
    action: 'submit',
    progress: 'Compared with the ledger',
    artifact: { output: { total: 42, summary: 'August settlement' } },
    usage: { tokens: 0, cents: 0 },
  })
  const phone = await newPage('reviewer', 375, 832)
  for (const [page, key] of [
    [p, 'rubric-record'],
    [phone, 'mobile-rubric-record'],
  ]) {
    await go(page, 'run/' + run + '?project=' + project)
    await waitLive(page)
    const scope = page.locator('.rb-review')
    await expect(scope).toContainText('10 of 10 points')
    await expect(button(page, 'Export packet')).toHaveCount(0)
    await click(scope, 'Recheck evidence')
    await expect(scope).toContainText('Score matches the signed run')
    await scope.locator('details').first().locator('summary').click()
    await expect(scope).toContainText('Source preview')
    await expect(scope).not.toContainText('Private amount')
    await fit(page, key)
    await scope.getByText('Weighted result').scrollIntoViewIfNeeded()
    await shot(page, key)
    await click(scope, 'Export packet')
    await expect(scope).toContainText('full text')
    await click(scope, 'Cancel')
    await expect(button(scope, 'Recheck and save')).toHaveCount(0)
  }
  await click(p.locator('.rb-review'), 'Export packet')
  const [f] = await Promise.all([p.waitForEvent('download'), click(p, 'Recheck and save')])
  const bytes = readFileSync(await f.path())
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    await p.locator('.rb-review .rb-ref .identifier').getAttribute('title'),
  )
  const file = JSON.parse(bytes)
  assert.equal(file.schema, 'agent-core.grade.v1')
  assert.equal(file.task.id, task)
  assert.equal(file.rubric.criteria[0].check.value, 42)
  assert.equal(JSON.parse(file.evidence[0].text).internal, 'Private amount')
  // Leave the view with a valid closing receipt in flight. It must not
  // download an export the user can no longer see or cancel.
  const closing = Promise.withResolvers()
  const release = Promise.withResolvers()
  const downloads = []
  p.on('download', (f) => downloads.push(f.suggestedFilename()))
  let receipts = 0
  const intercept = async (route) => {
    if (!route.request().postData()?.includes('"attestation"') || ++receipts !== 2) return route.continue()
    const response = await route.fetch()
    closing.resolve()
    await release.promise
    await route.fulfill({ response })
  }
  const pattern = '**/api/v1/{command,batch}'
  await p.route(pattern, intercept)
  await click(p.locator('.rb-review'), 'Export packet')
  await click(p, 'Recheck and save')
  await expect.poll(() => receipts, { timeout: 7500 }).toBe(2)
  await closing.promise
  await click(p, 'Open task')
  await expect(p).toHaveURL(/\/task\//)
  const finished = p.waitForResponse((r) => r.request().postData()?.includes('"attestation"'))
  release.resolve()
  await finished
  await p.unroute(pattern, intercept)
  await waitLive(p)
  await expect(p.locator('#workspace-content h1').first()).toHaveText(/Reconcile August/)
  assert.deepEqual(downloads, [])
  await go(p, 'suite/approved-totals?project=' + project)
  await p.setViewportSize({ width: 375, height: 832 })
  await click(p, 'New revision')
  await expect(field(d, 'Input field')).toHaveValue('/confirmed')
  await field(d, 'Input field').scrollIntoViewIfNeeded()
  await shot(p, 'mobile-rubric-edit')
  assert.ok(
    await d.evaluate(
      (e) =>
        e.scrollWidth <= e.clientWidth + 1 &&
        e.querySelector('.rb-editor').scrollWidth <= e.querySelector('.rb-editor').clientWidth + 1,
    ),
  )
  await click(d, 'Cancel')
  await command('note.save', {
    id: note.id,
    project,
    title: 'August settlement',
    expected: 1,
    body: '{"confirmed":52}',
  })
  await expect(phone.locator('.rb-review')).toContainText('Open the current result')
  await expect(button(phone, 'Export packet')).toHaveCount(0)
  for (const page of [p, phone]) await page.context().close()
  stage(
    'weighted evidence authoring, local trial, signed score replay, explicit file export and phone invalidation',
  )
}

async function checkReader({ third }) {
  const project = third.id,
    p = await newPage('owner'),
    peer = await newPage('reviewer', 390, 844)
  const command = async (page, op, input, write = true) => {
    const res = await page.request.post(origin + '/api/v1/command', {
      headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
      data: { op, input, ...(write ? { key: crypto.randomUUID() } : {}) },
    })
    const body = await res.json()
    assert.equal(res.status(), 200, JSON.stringify(body.error))
    return body.data
  }
  await go(p, 'settings/workspace')

  const limit = field(p, 'Reader calls per day')
  await limit.fill('15')
  await save(p, 'Save policy')
  await go(p, 'settings/workspace')
  await expect(limit).toHaveValue('15')
  await limit.scrollIntoViewIfNeeded()
  await shot(p, 'reader-limits')
  await command(p, 'note.save', { project, title: 'Friday clearance', body: readerBody, expected: 0 })
  await go(p, 'workflows?project=' + project)
  await click(p, 'New workflow')
  await show(p, 'Setup')
  await field(p, 'Workflow name').fill('Release evidence')
  await click(p, 'Edit first step')
  await field(p, 'Step title').fill('Confirm Friday approval')
  await field(p, 'Acceptance criteria').fill('Find the signed decision for this release.')
  await field(p, 'Executor').selectOption('reader')
  await field(p, 'Evidence question').fill(readerQuestion)
  await field(p, 'Maximum passages').selectOption('2')
  await click(p, 'Link notes')
  await p.getByPlaceholder('Find notes').fill('Friday clearance')
  await p.locator('.picker-row').filter({ hasText: 'Friday clearance' }).click()
  await click(p, 'Done')
  await click(p, 'Preview model input')
  await expect(p.locator('.processor-preview pre')).toContainText('Friday release approved by June.')
  await field(p, 'Evidence question').fill(readerQuestion + ' ')
  await expect(p.locator('.processor-preview pre')).toHaveCount(0)
  await field(p, 'Evidence question').fill(readerQuestion)
  await field(p, 'Executor').scrollIntoViewIfNeeded()
  await fit(p, 'reader settings')
  await shot(p, 'reader-editor')
  await click(p, 'Review steps')
  await click(p, 'Save draft')
  await show(p, 'Release evidence')
  await p.locator('.flow-outline summary').first().click()
  await click(p, 'Preview model input')
  await expect(p.locator('.processor-preview pre')).toContainText('Friday release approved by June.')
  await shot(p, 'reader-preview')
  await click(p, 'Activate')
  await expect(dialog(p).getByRole('checkbox')).toHaveCount(2)
  for (const box of await dialog(p).getByRole('checkbox').all()) await box.check()
  await shot(p, 'reader-consent')
  await formSubmit(p, 'Activate')
  await click(p, 'Start run')
  await formSubmit(p, 'Start run')
  await show(p, 'Release evidence · Run 1')
  await expect(p.locator('.timeline .state-review')).toHaveCount(1, { timeout: 10000 })
  await go(peer, p.url().split('/app/')[1])
  await peer.locator('.timeline button').first().click()
  await show(peer, 'Confirm Friday approval')
  await expect(peer.locator('.reader-passages')).toContainText('Line 2')
  await expect(peer.locator('.reader-passages')).toContainText('Friday release approved by June.')
  await click(peer, 'Show context')
  await expect(peer.locator('.reader-lines')).toContainText('A Thursday draft.')
  await expect(peer.locator('.reader-lines [data-selected=true]')).toContainText(
    'Friday release approved by June.',
  )
  await click(peer, 'Verify citations')
  await expect(peer.locator('.processor-replay')).toContainText('All citations match')
  await fit(peer, 'reader task on phone')
  await shot(peer, 'reader-phone')
  await click(peer, 'Accept work')
  await dialog(peer).locator('textarea').fill('Read the decision. June approved the Friday release.')
  await dialog(peer).getByRole('checkbox').check()
  await formSubmit(peer, 'Accept work')
  await expect(p.locator('.timeline .state-accepted')).toHaveCount(1, { timeout: 10000 })
  await click(p, 'Verify all steps')
  await expect(p.locator('.attestation')).toContainText('Verified 1 citation')
  await shot(p, 'reader-confirmed')
  await go(p, 'settings/workspace')
  await limit.fill('0')
  await save(p, 'Save policy')
  await Promise.all([p, peer].map((t) => t.context().close()))
  stage(
    'hosted reading, exact preview, activation consent, phone citation review, live acceptance and revocation',
  )
}

async function checkCapacity() {
  const p = await newPage('owner')
  const issue = async (op, input) => {
    const response = await p.request.post(origin + '/api/v1/command', {
      headers: { origin, 'x-poggle-client': 'workspace', 'x-poggle-workspace': 'org_acme' },
      data: { op, input, key: crypto.randomUUID() },
    })
    const body = await response.json()
    assert.equal(response.status(), 200, JSON.stringify(body.error))
    return body.data
  }
  const project = (
    await issue('project.create', { name: 'Publishing', goal: 'Confirm new reference material.' })
  ).id
  const d = await issue('workflow.save', {
    project,
    expected: 0,
    definition: {
      name: 'Source review',
      limit: 2,
      trigger: { kind: 'manual' },
      steps: ['citations', 'figures'].map((ref, i) => ({
        ref,
        skill: i ? 'data' : 'editorial',
        title: i ? 'Check each figure' : 'Check source citations',
        acceptance: 'Match the signed sources.',
        review: true,
        reproduce: true,
        tokens: 2200,
        cents: 25,
      })),
    },
  })
  await issue('workflow.state', { id: d.id, action: 'activate', expected: d.version, confirm: d.digest })
  await go(p, 'workflow/' + d.id + '?project=' + project)
  await click(p, 'Check capacity')
  await show(p, 'Workflow capacity')
  await expect(p.locator('.cp-verdict')).toContainText('Fits the target')
  await field(p, 'Target (min)').fill('15')
  await field(p, 'Reproducers').fill('2')
  await expect(button(p, 'Start with check')).toBeDisabled()
  await click(p, 'Check again')
  await expect(p.locator('.cp-verdict')).toContainText('Cannot meet the target')
  await expect(p.locator('.cp-verdict')).toContainText('12 minutes')
  await fit(p, 'review conflict')
  await shot(p, 'capacity-miss')
  await click(p, 'Try 2 reviewers · 15 min')
  await expect(p.locator('.cp-verdict')).toContainText('21 min · reviewers 1 → 2')
  await expect(button(p, 'Start with check')).toBeEnabled()
  await p.locator('.cp-line summary').first().click()
  await expect(p.locator('.cp-task').first()).toContainText('9–15 min')
  await fit(p, 'capacity schedule')
  await shot(p, 'capacity-fit')
  const download = p.waitForEvent('download')
  await click(p, 'Export estimate')
  const estimate = JSON.parse(readFileSync(await (await download).path(), 'utf8'))
  assert.equal(estimate.detail.example.timing.finish, 15)
  await p.locator('summary').filter({ hasText: 'Specialists' }).click()
  await click(p, 'Add group')
  await p.locator('summary').filter({ hasText: 'Availability changes' }).click()
  await click(p, 'Add period')
  await field(p, 'From minute').fill('9')
  await field(p, 'Until minute').fill('15')
  await click(p, 'Check again')
  await expect(p.locator('.cp-verdict')).toContainText('Cannot meet the target')
  await click(p, 'Remove period 1')
  await click(p, 'Check again')
  await expect(button(p, 'Start with check')).toBeEnabled()
  await click(p, 'Start with check')
  await expect(dialog(p)).toContainText('15 minutes')
  await dialog(p).getByRole('checkbox').check()
  await formSubmit(p, 'Start with check')
  await show(p, 'Source review · Run 1')
  await click(p, 'Launch check')
  await show(p, 'Launch check')
  await expect(p.locator('.cp-signed')).toContainText('Verified')
  await fit(p, 'capacity receipt')
  await shot(p, 'capacity-history')
  const phone = await newPage('reviewer', 375, 812)
  await go(phone, p.url().split('/app/')[1])
  await show(phone, 'Launch check')
  await click(phone, 'Expand all')
  await expect(phone.locator('.cp-task').first()).toBeVisible()
  await fit(phone, 'mobile launch check')
  await shot(phone, 'capacity-history-phone')
  await go(phone, 'capacity/' + d.id + '?project=' + project)
  await show(phone, 'Workflow capacity')
  await expect(phone.locator('.cp-verdict')).toContainText('Fits the target')
  await fit(phone, 'mobile capacity')
  await shot(phone, 'capacity-phone')
  await phone.setViewportSize({ width: 320, height: 700 })
  await click(phone, 'Expand all')
  await fit(phone, 'narrow capacity')
  await phone.locator('.cp-table-heading').scrollIntoViewIfNeeded()
  await shot(phone, 'capacity-320')
  await go(p, 'settings/appearance')
  if ((await p.locator('html').getAttribute('data-theme')) !== 'light') {
    await click(p, 'Light')
    await save(p)
  }
  await go(p, 'capacity/' + d.id + '?project=' + project)
  await expect(p.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(p.locator('.cp-line')).toHaveCount(2)
  await fit(p, 'light capacity')
  await shot(p, 'capacity-light')
  await p.close()
  await phone.close()
  stage('capacity, shared review, shifts, checked launch, signed history and mobile')
}
