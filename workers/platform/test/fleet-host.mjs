// Isolated process for abrupt host exit tests. The parent routes all fetches
// to its disposable loopback workerd. No live service or global env token.
import { Poggle, runFleet } from '../sdk/poggle.mjs'
const calls = new Map()
let counter = 0
function send(url, options) {
  const id = ++counter
  const p = Promise.withResolvers()
  calls.set(id, p)
  process.send({ id, url, body: options.body, headers: options.headers })
  return p.promise
}
function crash() {
  process.kill(process.pid, 'SIGKILL')
}
process.on('message', async (message) => {
  if (message.id) {
    const p = calls.get(message.id)
    calls.delete(message.id)
    p.resolve(new Response(message.body, { status: message.status }))
    return
  }
  const { options, cred, stage, answer } = message
  const client = new Poggle({ ...cred, fetch: send })
  await runFleet(client, {
    ...options,
    perform: async (_job, ctx) => {
      if (stage === 'started') crash()
      if (stage === 'checkpoint') {
        await ctx.checkpoint('private-intermediate', 'complete-check', { tokens: 4, cents: 1 })
        crash()
      }
      return answer
    },
  })
  process.exit(1)
})
