---
question: "Marketing wants \"Sign in with Google\" and a reseller wants to call our API on behalf of their users. Which OAuth 2.0 flows do you use for each, and why not the implicit flow? What does our server check on the ID token, and what happens if the provider's signing key changes or the user's email changes?"
---

You will add "sign in with a provider" to the platform with the authorization code flow and PKCE. Read [OAuth 2.0 & OpenID Connect](/chapters/oauth2-openid-connect) first. No internet is needed: the provider is a small fake that runs on your machine, and you write the client side.

### The fake provider (a test fixture, not part of the task)

Save this as `idp.js` and run `node idp.js` in a second terminal. It is for your own machine only: it signs in anyone without a password, so never deploy it. It supports one client, `ticketing`, with the redirect URI `http://localhost:3000/auth/oauth/callback` (setting `IDP_REDIRECT_URI`). `login_hint` picks the user's email (default `carol@idp.example`), and the `sub` of a user is stable. A `login_hint` of `break-nonce@idp.example`, `break-aud@idp.example`, `break-exp@idp.example` or `break-signature@idp.example` makes it break exactly that part of that login's ID token (the signature is made with another key), so you can prove your client checks it. One process and one key serve every check, so your client may cache the keys.

```js
// idp.js: LOCAL TEST FIXTURE ONLY. A fake identity provider for your own machine.
// Never deploy it: it signs in anyone without a password. Node.js 24, no packages.
// Run: node idp.js            Break one claim on purpose with login_hint=break-nonce|aud|exp|signature@idp.example
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = process.env.IDP_PORT || 4010;
const ISS = `http://localhost:${PORT}`;
const REDIRECT = process.env.IDP_REDIRECT_URI || 'http://localhost:3000/auth/oauth/callback';
const key = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const { publicKey, privateKey } = key();
const wrongKey = key().privateKey; // signs the tokens of break-signature@idp.example
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const codes = new Map();

http.createServer(async (req, res) => {
  const u = new URL(req.url, ISS);
  if (u.pathname === '/jwks.json') return json(res, 200, { keys: [jwk] });
  if (u.pathname === '/authorize') {
    const q = u.searchParams;
    if (q.get('client_id') !== 'ticketing' || q.get('redirect_uri') !== REDIRECT || q.get('response_type') !== 'code' ||
        q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) return json(res, 400, { error: 'invalid_request' });
    const code = crypto.randomBytes(16).toString('base64url');
    // signs in a demo user without asking anything; login_hint picks the email
    codes.set(code, { challenge: q.get('code_challenge'), nonce: q.get('nonce'), email: q.get('login_hint') || 'carol@idp.example', exp: Date.now() + 60000 });
    const back = new URL(REDIRECT);
    back.searchParams.set('code', code);
    back.searchParams.set('state', q.get('state'));
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }
  if (u.pathname === '/token' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    const f = new URLSearchParams(body);
    const rec = codes.get(f.get('code'));
    codes.delete(f.get('code')); // a code works once
    const challenge = crypto.createHash('sha256').update(String(f.get('code_verifier'))).digest('base64url');
    if (!rec || rec.exp < Date.now() || f.get('redirect_uri') !== REDIRECT || challenge !== rec.challenge) return json(res, 400, { error: 'invalid_grant' });
    const now = Math.floor(Date.now() / 1000);
    const BREAK = (/^break-(\w+)@/.exec(rec.email) || [])[1];
    const claims = {
      iss: ISS, aud: BREAK === 'aud' ? 'someone-else' : 'ticketing',
      sub: 'idp|' + rec.email.split('@')[0], email: rec.email, // sub is stable for a user
      nonce: BREAK === 'nonce' ? 'wrong-nonce' : rec.nonce,
      iat: now, exp: BREAK === 'exp' ? now - 60 : now + 300,
    };
    const data = b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' }) + '.' + b64(claims);
    const sig = crypto.sign('sha256', Buffer.from(data), BREAK === 'signature' ? wrongKey : privateKey).toString('base64url');
    return json(res, 200, { token_type: 'Bearer', id_token: data + '.' + sig });
  }
  json(res, 404, { error: 'not_found' });
}).listen(PORT, () => console.log('fake identity provider on', ISS));
```

### What to build

Settings: `IDP_URL` (default `http://localhost:4010`) and `OAUTH_REDIRECT_URI` (default `http://localhost:3000/auth/oauth/callback`).

- `GET /auth/oauth/start` makes a random `state`, `nonce` and PKCE verifier (`S256`), keeps them in an `HttpOnly`, `SameSite=Lax` cookie limited to `/auth/oauth` that lives 5 minutes, and redirects to the provider's `/authorize` (`response_type=code`, `client_id=ticketing`, `scope=openid email`). If the request has `login_hint`, pass it on.
- `GET /auth/oauth/callback` compares `state` with the cookie (timing safe), exchanges the code at `POST /token` (form encoded, with `code_verifier`) and validates the ID token: signature with the key from `/jwks.json` (match `kid`, `alg` must be RS256), `iss`, `aud`, `exp` and `nonce`. Any failure returns `400`.
- Identify the user by the provider's `iss` and `sub`, never by email. Store both on the user. If the pair is unknown and the email already belongs to another local user, refuse with `400`: never link or take over that account. Otherwise create a customer with no password. (If you linked by email, anyone who controls an address at some provider, or who registers someone's email first, would own that person's account.)
- On success clear the cookie and return `{ "token": "<your own JWT>" }`, like the password login.
- A user without a password must not be able to log in at `/auth/login`, not even with an empty password.

### Done when

- [ ] With the provider running, this prints JSON with a `token`. The token works in `curl -H "Authorization: Bearer <token>" localhost:3000/v1/bookings`, and running it a second time gives a token with the same `sub` (no duplicate user):

  ```bash
  rm -f jar
  curl -sL -c jar -b jar localhost:3000/auth/oauth/start
  ```
- [ ] A wrong `state` and a replayed callback are rejected. The three lines print `400`, then `200`, then `400`. Expected: `400`, `200`, `400`:

  ```bash
  curl -s -o /dev/null -c jar localhost:3000/auth/oauth/start
  curl -s -o /dev/null -w '%{http_code}\n' -b jar 'localhost:3000/auth/oauth/callback?code=abc&state=wrong'
  URL=$(curl -s -o /dev/null -w '%{redirect_url}' -c jar localhost:3000/auth/oauth/start)
  CB=$(curl -s -o /dev/null -w '%{redirect_url}' "$URL")
  curl -s -o /dev/null -w '%{http_code}\n' -b jar "$CB"
  curl -s -o /dev/null -w '%{http_code}\n' -b jar "$CB"
  ```
- [ ] The provider can sign in as `alice@example.com`, the email of the password user `alice`. That must not give a token: the last line prints `400`. Expected: `400`:

  ```bash
  rm -f jar
  curl -sL -o /dev/null -w '%{http_code}\n' -c jar -b jar 'localhost:3000/auth/oauth/start?login_hint=alice@example.com'
  ```
- [ ] With the same provider process running, each broken login prints `400` (your client checks the nonce, the audience, the expiry and the signature, also when it caches the provider's keys). Expected: `nonce: 400`, `aud: 400`, `exp: 400`, `signature: 400`:

  ```bash
  for BAD in nonce aud exp signature; do
    rm -f jar
    echo "$BAD: $(curl -sL -o /dev/null -w '%{http_code}' -c jar -b jar "localhost:3000/auth/oauth/start?login_hint=break-$BAD@idp.example")"
  done
  ```
- [ ] `curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/auth/login -H 'content-type: application/json' -d '{"email":"carol@idp.example","password":""}'` returns `401` (run the first check once before, so carol exists).
