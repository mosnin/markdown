import test from 'node:test'
import assert from 'node:assert/strict'
import spaces from './worker.mjs'

const origin = 'https://www.poggle.xyz'
const base = origin + '/app/spaces'
const render = (suffix = '', init = {}, fetch) =>
  spaces.fetch(new Request(base + suffix, init), { CLIENT_ID: 'test', ACCOUNTS: { fetch } })
const privatePage = response => {
  assert.match(response.headers.get('cache-control'), /private, no-store/)
  assert.equal(response.headers.get('cdn-cache-control'), 'no-store')
}
const firstPair = header => header.split(';')[0]

test('signed out requests show only a sign in page', async () => {
  const response = await render('?page=start')
  privatePage(response)
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /Poggle/)
  assert.match(html, /Continue with Admetos/)
  assert.doesNotMatch(html, /Private snapshot/)
  assert.equal((await render('', {method:'HEAD'})).body, null)
  assert.equal((await render('/unknown')).status, 404)
})

test('bind the login request to its callback and use only the read scope', async () => {
  const response = await render('/login')
  assert.equal(response.status, 303)
  const url = new URL(response.headers.get('location'))
  assert.equal(url.origin, 'https://admetos.si')
  const params = url.searchParams
  assert.equal(params.get('scope'), 'openid poggle:read')
  assert.equal(params.get('redirect_uri'), base + '/callback')
  assert.equal(params.get('code_challenge_method'), 'S256')
  const flow = response.headers.get('set-cookie')
  assert.match(flow, /Secure; HttpOnly; SameSite=Lax/)
  const headers = { cookie: firstPair(flow) }
  assert.equal((await render('/callback?code=x&state=mismatch', {headers})).status, 400)
  const session = await render('/callback?code=x&state=' + params.get('state'), {headers}, async req => {
    assert.equal(req.url, 'https://admetos.si/oauth2/token')
    const body = new URLSearchParams(await req.text())
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.get('code_verifier')))
    assert.equal(Buffer.from(digest).toString('base64url'), params.get('code_challenge'))
    return Response.json({access_token:'fixture', expires_in:120})
  })
  assert.equal(session.status, 303)
  assert.equal(session.headers.get('location'), base)
  const active = session.headers.getSetCookie().find(c => c.includes('=fixture;'))
  assert.match(active, /Max-Age=120; Path=\/app\/spaces; Secure; HttpOnly/)
  const cookie = firstPair(active)
  const calls = []
  const page = await render('?page=sample', {headers:{cookie}}, async req => {
    assert.equal(req.url, 'https://admetos.si/mcp')
    assert.equal(req.headers.get('authorization'), 'Bearer fixture')
    const {params} = await req.json()
    calls.push(params.name)
    const doc = {title:'Test', space:'Pro', version:1, updated:'2026-01-01', body:'# Title\n<example>'}
    const text = JSON.stringify(params.name === 'poggle_read' ? doc : [])
    return Response.json({ result:{content:[{text}]} })
  })
  privatePage(page)
  assert.deepEqual(calls, ['poggle_read','poggle_recent'])
  assert.match(await page.text(), /<h2>Title<\/h2>\n&lt;example&gt;/)
})

test('enforce account denials and clear cookies only on same origin logout', async () => {
  const headers = { cookie:'__Secure-poggle_spaces=fixture' }
  for (const status of [401,403]) {
    const denied = await render('', {headers}, () => new Response(null,{status}))
    assert.equal(denied.status, status)
    privatePage(denied)
    assert.doesNotMatch(await denied.text(), /Private snapshot/)
  }
  assert.equal((await render('/logout', {method:'POST',headers})).status, 403)
  const out = await render('/logout', {method:'POST',headers:{...headers,origin}})
  assert.equal(out.status,303)
  assert.equal(out.headers.getSetCookie().filter(v => v.includes('Max-Age=0')).length, 2)
})
