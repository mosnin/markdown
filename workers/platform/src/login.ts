export function authPage(reason: string | null) {
  const messages: Record<string, string> = {
    workspace: 'Admetos confirmed a different workspace. Choose the intended workspace when signing in.',
    retry: 'Your sign-in expired or could not be verified. Please try again.',
    cancelled: 'Sign-in was interrupted. You can start again below.',
    expired: 'Your session ended. Sign in again to continue.',
  }
  const error = reason && Object.hasOwn(messages, reason) ? messages[reason] : ''
  return `<!doctype html><html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="dark light"><meta name="robots" content="noindex,nofollow">
  <title>Sign in · Poggle</title><link rel="icon" href="/icon.png"><link rel="stylesheet" href="/login.css">
 </head><body>
 <main><div class="brand"><img src="/icon.png" alt="" width="36" height="29">Poggle</div>
 <h1>Sign in to Poggle</h1>
 <p>Use your Admetos account to open your workspace.</p>
 ${error ? '<p role="alert">' + error + '</p>' : ''}
 <a class="primary" href="/auth/start"><img src="/admetos.png" width="20" height="20" alt="">Continue with Admetos</a>
 <div class="links"><a href="https://www.poggle.xyz/app/spaces">Personal Spaces</a><a href="https://docs.admetos.si/#product/poggle">Documentation</a></div>
 </main></body></html>`
}
