---
title: HTTPS & TLS
slug: https-tls
category: auth-security
order: 8
must: true
xp: 20
summary: How TLS gives HTTP confidentiality, integrity and server authentication, and how to configure and operate it correctly.
readingMinutes: 22
exercises: []
---

## TL;DR

- **HTTPS = HTTP over TLS.** TLS provides three guarantees: **confidentiality** (nobody on the path can read the traffic), **integrity** (nobody can alter it undetected), and **authentication** (you are talking to the real server, proven by a certificate).
- TLS uses both kinds of cryptography: **asymmetric** crypto (certificates, key exchange) to authenticate and agree on a secret, then fast **symmetric** crypto (AES-GCM, ChaCha20-Poly1305) to encrypt the actual data.
- **TLS 1.3** is the version to use: one round trip handshake (1-RTT), forward secrecy mandatory, old broken algorithms removed. TLS 1.2 is acceptable; SSL and TLS 1.0/1.1 are obsolete.
- A **certificate** binds a domain name to a public key and is signed by a **Certificate Authority (CA)**. The client verifies the chain up to a root CA it already trusts, checks the hostname and the validity dates.
- **Forward secrecy** (ephemeral Diffie-Hellman keys) means that stealing the server's private key later does not decrypt recorded past traffic.
- In real systems TLS is usually **terminated** at a load balancer or reverse proxy; decide deliberately whether the hop behind it is plaintext, re-encrypted, or mutual TLS (mTLS).
- Operational failures (expired certificates, missing intermediate, disabled verification) cause far more outages and breaches than cryptographic weaknesses.

## What problem TLS solves

HTTP on its own is plaintext. Anyone on the path (a Wi-Fi hotspot, an ISP, a compromised router, a corporate proxy) can **read** passwords and cookies, **modify** responses (inject ads or malware), or **impersonate** the server. TLS (Transport Layer Security, the successor of SSL) wraps the TCP connection in a protected channel before any HTTP bytes flow.

| Property | Attack it stops | Mechanism |
|----------|-----------------|-----------|
| Confidentiality | Eavesdropping (sniffing) | Symmetric encryption with a per-session key |
| Integrity | Tampering, injection | Authenticated encryption (AEAD) tags on every record |
| Authentication | Impersonation, man-in-the-middle | Server certificate chain, signature during handshake |

TLS does **not** hide the fact that you connected to an IP address, usually not the hostname (the SNI field is visible unless Encrypted Client Hello is used), traffic sizes and timing, and it does not protect data once it is decrypted at the endpoint. It also does not make your application logic safe: an HTTPS site can still be vulnerable to [SQL injection](/chapters/sql-injection) or [XSS and CSRF](/chapters/xss-csrf).

## Cryptography building blocks

You need these five ideas for the interview.

1. **Symmetric encryption** (AES-256-GCM, ChaCha20-Poly1305): one shared key, fast, used for bulk data. Problem: how do two strangers agree on the key?
2. **Asymmetric crypto**: a key pair. Used for signatures (prove identity: RSA, ECDSA, Ed25519) and for key agreement (Diffie-Hellman). Slow, so used only during the handshake.
3. **Key exchange (ECDHE)**: both sides generate a fresh (**ephemeral**) key pair, exchange public halves, and each computes the same shared secret. An eavesdropper who sees both public values cannot compute it. Because the keys are thrown away after the session, you get **forward secrecy**.
4. **Digital signatures**: the server signs the handshake transcript with the private key matching its certificate. This proves it holds the key, so a man-in-the-middle cannot just replay a copied certificate.
5. **Hashes / MACs / AEAD**: detect any modification. In modern TLS, AEAD ciphers combine encryption and integrity in one operation.

A **cipher suite** names the algorithms. TLS 1.3 suites are short, for example `TLS_AES_256_GCM_SHA384`, `TLS_AES_128_GCM_SHA256`, `TLS_CHACHA20_POLY1305_SHA256`; key exchange and signature algorithms are negotiated separately. TLS 1.2 suites bundle everything, like `TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256`.

## The TLS 1.3 handshake

Before TLS there is a TCP handshake (1 RTT). TLS 1.3 then adds one more round trip.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (browser)
    participant S as Server
    C->>S: ClientHello: versions, cipher suites, SNI hostname, ECDHE public key share
    S->>C: ServerHello: chosen suite, server ECDHE public key share
    Note over C,S: Both derive handshake keys. Everything below is already encrypted.
    S->>C: EncryptedExtensions, Certificate chain
    S->>C: CertificateVerify (signature over transcript), Finished
    Note over C: Validate chain, hostname, dates, signature
    C->>S: Finished
    Note over C,S: Application traffic keys derived
    C->>S: GET / HTTP/1.1 (encrypted)
    S-->>C: 200 OK (encrypted)
```
*Figure: TLS 1.3 full handshake. The client can send application data after one round trip.*

What happens, in words:

1. **ClientHello**: the client lists the TLS versions and cipher suites it supports, the hostname it wants (SNI, so one IP can serve many sites), and **guesses** a key-exchange group (usually X25519), sending its ephemeral public key immediately. Guessing up front is what saves a round trip versus TLS 1.2.
2. **ServerHello**: picks parameters and sends its own ephemeral public key. Both sides can now compute the shared secret and derive keys; the rest of the handshake is encrypted.
3. The server sends its **certificate chain** and a **CertificateVerify** signature, proving it owns the private key. **Finished** messages are MACs over the whole transcript, so any tampering with the negotiation (a downgrade attack) is detected.
4. The client **validates** the certificate (see below) and both sides switch to application keys.

Improvements over TLS 1.2: 1-RTT instead of 2-RTT; RSA key exchange removed (forward secrecy is always on); weak features such as static DH, CBC-mode ciphers, RC4, SHA-1 signatures, compression and renegotiation dropped; certificates are encrypted. **Session resumption** with pre-shared keys lets a returning client skip the certificate step, and **0-RTT** early data lets it send a request in the first flight, but 0-RTT data is **replayable**, so only allow it for idempotent requests (see [Idempotency](/chapters/idempotency)).

### Cost

Handshakes cost CPU (a signature and a key agreement) and latency (1 to 2 RTT, on top of TCP). The steady state costs very little: modern CPUs have AES instructions, and TLS adds a few percent of overhead. Mitigations: keep connections open (HTTP keep-alive, HTTP/2 multiplexing), session resumption, OCSP stapling, a nearby edge or [CDN](/chapters/cdn-object-storage) that terminates TLS close to the user. HTTP/3 runs over QUIC, which builds TLS 1.3 into its handshake and combines transport and crypto setup into one round trip.

## Certificates and the chain of trust

An X.509 certificate contains: the subject's **public key**, the **names** it is valid for (Subject Alternative Names, SANs, for example `api.example.com` or `*.example.com`), validity dates, the **issuer**, and the issuer's **signature**.

Trust is hierarchical:

```mermaid
flowchart TD
    R["Root CA certificate (in the OS or browser trust store, self-signed)"]
    I["Intermediate CA certificate (signed by root)"]
    L["Leaf certificate for api.example.com (signed by intermediate)"]
    R -->|signs| I
    I -->|signs| L
    B["Browser checks: signature chain to a trusted root, hostname matches SAN, within dates, not revoked, Certificate Transparency proof"]
    L -.-> B
```
*Figure: the server sends leaf plus intermediates; the client already has the roots.*

The client checks:

- Each certificate's signature verifies with the next one up, ending in a root it trusts.
- The requested hostname matches a SAN (the legacy Common Name is ignored by browsers).
- The current time is within the validity period (public certificates are now limited to 398 days, and the industry is moving to shorter lifetimes).
- The certificate is not revoked (OCSP, CRLs; browsers increasingly rely on short lifetimes and pushed revocation lists).
- Usage constraints and, in browsers, **Certificate Transparency** logs: public append-only logs of every issued certificate, so mis-issuance is detectable.

Your server must send the **intermediate** certificates along with the leaf. A missing intermediate is a classic bug that works in some browsers (which cache intermediates) and fails in `curl`, mobile apps and Node.js clients.

**Domain Validation (DV)** certificates prove control of a domain (via an HTTP file, DNS record or email) and are what Let's Encrypt issues for free through the automated ACME protocol. OV and EV certificates add organization checks but browsers no longer show a distinct UI for EV; DV is sufficient for encryption.

## HTTPS in practice

### Where TLS terminates

```mermaid
flowchart LR
    U[Browser] -->|"HTTPS (TLS 1.3)"| LB["Load balancer / reverse proxy (TLS termination)"]
    LB -->|"HTTP in private network, or re-encrypted TLS, or mTLS"| A1[App server 1]
    LB --> A2[App server 2]
    A1 -->|mTLS| DB[(Database / internal service)]
```
*Figure: common deployment. Decide explicitly what protects the hop after the proxy.*

Terminating at the edge centralizes certificates and offloads crypto, and lets the proxy inspect traffic for routing and WAF rules (see [Load Balancing](/chapters/load-balancing) and [API Gateway](/chapters/api-gateway)). But plaintext inside the network means anyone with network access in your VPC or cluster can read it. Zero-trust setups encrypt the internal hop as well, often via a service mesh that automates mTLS between services.

When the app sits behind a proxy, it must know the original scheme: trust `X-Forwarded-Proto` only from your own proxy, otherwise "secure" cookies and redirects break or can be spoofed. In Express, set `app.set('trust proxy', ...)` to the exact hops you trust.

### Mutual TLS (mTLS)

In normal TLS only the server is authenticated. In **mTLS** the server also demands a client certificate, so both sides prove identity. Common for service-to-service traffic, device fleets, and high-security partner APIs. The cost is operating a private CA and rotating many short-lived certificates (this is what SPIFFE/SPIRE and service meshes automate).

### HSTS and redirects

Users type `example.com`, which a browser tries over HTTP first. An attacker on the path can intercept that first plaintext request (**SSL stripping**). Defenses:

- Redirect HTTP to HTTPS with a 301 (still needs the first request).
- Send `Strict-Transport-Security: max-age=31536000; includeSubDomains` on HTTPS responses: the browser then refuses to use HTTP for that host for that period, and upgrades automatically.
- **HSTS preload**: submit the domain to the browser-shipped preload list so even the very first visit is protected. Hard to undo; only do this when all subdomains support HTTPS.
- Mark cookies `Secure` so they never travel over HTTP, and avoid mixed content (an HTTPS page loading HTTP scripts).

### Node.js

Usually you let the proxy terminate TLS, but Node can do it directly:

```js
const https = require('node:https');
const fs = require('node:fs');

const server = https.createServer(
  {
    key: fs.readFileSync('privkey.pem'),
    cert: fs.readFileSync('fullchain.pem'), // leaf + intermediates
    minVersion: 'TLSv1.2',                   // TLS 1.3 is used when both sides support it
  },
  (req, res) => {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.end('hello over TLS\n');
  }
);
server.listen(8443);
```

As a **client**, Node verifies certificates by default. The most common security bug is turning that off:

```js
// NEVER do this: disables all certificate validation for every request in the process
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
https.request({ rejectUnauthorized: false }); // same problem for one request
```

This makes TLS decorative, because anyone on the path can present any certificate. Instead, fix the real problem: add the internal CA to trust with `ca: fs.readFileSync('internal-ca.pem')` (or `NODE_EXTRA_CA_CERTS`), or pin the expected certificate or public key for a specific connection. For mTLS, pass `cert` and `key` on the client, and `requestCert: true, rejectUnauthorized: true, ca: [...]` on the server.

## Certificate lifecycle and operations

Most TLS incidents are operational:

- **Expiry.** Outages from forgotten renewals are common, even at large companies. Automate issuance and renewal (ACME with Let's Encrypt or your cloud's managed certificates, cert-manager in Kubernetes) and **monitor expiry** with alerts at 30, 14 and 7 days.
- **Private key protection.** Keep keys out of Git and images; restrict file permissions; prefer keys that never leave a KMS/HSM (see [Secrets Management](/chapters/secrets-management)). Rotate on suspected compromise and revoke the certificate.
- **Renewal reload.** The server process must pick up the new certificate (reload or hot-reload) rather than keep serving the expired one.
- **Wildcard certificates** are convenient but a leaked key affects every subdomain.
- **Certificate pinning** in mobile apps limits trust to specific keys. It protects against rogue CAs but causes outages when the pinned key changes; pin to a backup key, or pin the intermediate, and prefer Certificate Transparency monitoring for web.
- **Testing**: `openssl s_client -connect host:443 -servername host -showcerts` to inspect the chain; `curl -v` to see the negotiated protocol; Qualys SSL Labs for a public grade.

## Attacks and how TLS answers them

| Attack | What it is | Defense |
|--------|------------|---------|
| Man-in-the-middle | Attacker relays and reads traffic | Certificate validation with hostname check |
| SSL stripping | Downgrade the user to HTTP | HSTS, preload, redirects, `Secure` cookies |
| Protocol downgrade (POODLE, FREAK, Logjam) | Force weak versions or export-grade crypto | Disable SSL/old TLS and weak suites; TLS 1.3 transcript binding |
| Padding oracles, BEAST, CRIME/BREACH | Weaknesses of CBC or compression with secrets | AEAD ciphers; disable TLS compression; mitigate BREACH with per-response masking of secrets (like CSRF tokens) |
| Heartbleed (2014) | OpenSSL bug leaked server memory including private keys | Patch quickly, rotate keys and certs after exposure |
| Rogue or compromised CA | Mis-issued certificate for your domain | CT monitoring, CAA DNS records, pinning for high-value apps |
| Harvest now, decrypt later | Record traffic today, break it with future quantum computers | Hybrid post-quantum key exchange (for example X25519 combined with ML-KEM) is being deployed in browsers and CDNs |

A **CAA** DNS record lists which CAs may issue for your domain, a cheap defense against mis-issuance.

## Real-world examples

- **Let's Encrypt** (launched 2015) provides free, automated DV certificates through ACME and issues for hundreds of millions of sites; it made "HTTPS everywhere" the default and normalized 90-day certificates.
- **Chrome and Firefox** mark plain HTTP pages as "Not secure", and Chrome defaults to HTTPS-first navigation; powerful web APIs (service workers, geolocation, camera) require a secure context.
- **Cloudflare / AWS CloudFront / ALB** terminate TLS at the edge, offering managed certificates, TLS policy presets and HTTP/3.
- **Heartbleed (2014)** showed that TLS is only as safe as its implementation: a missing bounds check in OpenSSL's heartbeat extension exposed process memory, forcing mass certificate and key rotation.
- **Service meshes (Istio, Linkerd)** issue short-lived workload certificates and enforce mTLS between pods automatically, so developers get encrypted, authenticated service-to-service calls without touching application code.
- **Expired-certificate outages** have repeatedly hit large organizations, which is why renewal monitoring is part of every operations checklist.

## Trade-offs

| Choice | Pros | Cons | Guidance |
|--------|------|------|----------|
| Terminate at load balancer | Central certs, offloaded CPU, L7 features | Plaintext inside the network | Fine with a trusted network; encrypt internally for compliance or zero-trust |
| End-to-end / re-encrypt | Encrypted all the way | More certs, extra CPU, harder inspection | Regulated data, shared networks |
| mTLS | Strong two-way identity | Needs a private CA and rotation | Service-to-service, partner APIs; use a mesh to automate |
| Short-lived certs | Smaller revocation window | Must have reliable automation | Always, if automation exists |
| Wildcard cert | One cert for many hosts | Larger blast radius if the key leaks | Prefer per-service certs where automation allows |
| TLS 1.2 support kept | Reaches older clients | Larger attack surface | TLS 1.3 preferred; keep 1.2 with AEAD ECDHE suites only if needed |
| 0-RTT resumption | Lowest latency | Replayable early data | Only for idempotent, side-effect-free requests |
| Cert pinning (apps) | Defeats rogue CAs | Rotation outages, brittle | Rarely; only with a rotation plan and backup pins |

## Common pitfalls

1. **Disabling verification** (`rejectUnauthorized: false`, `NODE_TLS_REJECT_UNAUTHORIZED=0`, `curl -k`) "just to get it working" and shipping it.
2. **Expired or unmonitored certificates**, and renewals that never reload into the running process.
3. **Missing intermediate certificate** in the served chain.
4. **No HSTS**, so SSL stripping works; or HSTS with `includeSubDomains` set before every subdomain supports HTTPS.
5. **Mixed content**: HTTP images, scripts or API calls on an HTTPS page, which are blocked or weaken the page.
6. **Cookies without `Secure`** (and without `HttpOnly`, `SameSite`) so session tokens leak over HTTP.
7. **Trusting `X-Forwarded-*` headers from anyone**, which lets clients lie about the scheme or IP.
8. **Leaving legacy protocols and suites enabled** (SSLv3, TLS 1.0/1.1, RC4, 3DES, export suites, CBC) for compatibility with clients that no longer matter.
9. **Private keys committed to Git or baked into container images.**
10. **Assuming HTTPS means safe**: TLS protects the channel, not the application or the data at rest. See [Encryption at Rest](/chapters/encryption-at-rest).
11. **Sensitive data in URLs** (tokens in query strings): the URL is logged by proxies and stored in browser history even though it was encrypted in transit.
12. **Self-signed certificates in production** with clients told to ignore warnings, which trains users and developers to click through real attacks.

## Interview questions

### Q: What happens when you type https://example.com in the browser?

DNS resolves the name, the browser opens a TCP connection to port 443, then performs the TLS handshake: ClientHello with supported versions, suites, SNI and a key share; the server answers with its key share, certificate chain and a signature; the client validates the chain, hostname and dates; both derive session keys and switch to symmetric encryption. Then the browser sends the encrypted HTTP request. HSTS or the preload list may have upgraded the URL from HTTP before any of this.

### Q: Why does TLS use both asymmetric and symmetric cryptography?

Asymmetric crypto solves authentication and key agreement between strangers but is slow and has size limits. Symmetric crypto (AES-GCM, ChaCha20) is fast and suitable for bulk data but needs a shared key. TLS uses asymmetric operations during the handshake to authenticate the server and agree on a secret, then encrypts the data with symmetric keys derived from it.

### Q: What is forward secrecy and how does TLS provide it?

Forward secrecy means that compromising a long-term key (the server's private key) later does not reveal past sessions. TLS gets it from ephemeral Diffie-Hellman (ECDHE): each session uses throwaway key pairs, and the certificate key is only used to sign, not to encrypt the session secret. TLS 1.3 makes it mandatory; TLS 1.2 with static RSA key exchange did not have it.

### Q: How does the client know the certificate is legitimate?

It builds a chain from the server's leaf through intermediates to a root CA in its trust store, verifying each signature. It checks that the hostname matches a SAN, that the certificate is within its validity dates and not revoked, and (in browsers) for Certificate Transparency evidence. The handshake signature also proves the server holds the private key for that certificate.

### Q: What does a man-in-the-middle need to break HTTPS, and what stops common attempts?

They need a certificate the client trusts for that hostname, or a client that skips validation. Public CAs only issue after domain validation, CT logs make mis-issuance visible, and clients check hostnames. Realistic attacks therefore target the edges: SSL stripping on the first HTTP request (stopped by HSTS and preload), users clicking through warnings, apps that disable verification, a trusted corporate or malware-installed root, or a compromised CA.

### Q: Explain TLS termination at a load balancer. What are the risks?

The load balancer holds the certificate and decrypts traffic, then forwards it to backends, either as plain HTTP or re-encrypted. Benefits: central certificate management and offloaded CPU, plus L7 routing. Risk: plaintext on the internal network can be sniffed by anything inside it, and the backend must correctly trust forwarded-scheme headers only from the proxy. For sensitive data use re-encryption or mTLS to backends.

### Q: What is mTLS and when would you use it?

Mutual TLS has the client present a certificate too, so each side authenticates the other cryptographically. It suits service-to-service communication in zero-trust environments, partner integrations and IoT devices. The main cost is certificate issuance and rotation at scale, usually handled by a service mesh or SPIFFE-style identity system.

### Q: What is HSTS and what problem does it solve?

HSTS is a response header that tells browsers to use only HTTPS for a domain for a given time. It prevents SSL-stripping and accidental plaintext requests, since the browser upgrades `http://` automatically and refuses to continue after certificate errors. Preloading covers the very first visit. Enable `includeSubDomains` and preload only when every subdomain supports HTTPS.

### Q: A Node service calls an internal API that uses a private CA and fails with "unable to verify the first certificate". What is the right fix?

Not `rejectUnauthorized: false`. Either the server forgot to send its intermediate certificates (fix the served chain with the fullchain file) or the client does not trust the private CA (add it via the `ca` option or `NODE_EXTRA_CA_CERTS`). Check with `openssl s_client -showcerts`.

### Q: What is different about 0-RTT in TLS 1.3 and why is it risky?

Resumption can send application data in the first flight, saving a round trip. That data is encrypted with a key from a previous session and is not protected against replay: an attacker can record and resend it. Servers should accept it only for requests that are safe to repeat, or add replay protection, which ties back to idempotency.

## Further reading

- RFC 8446, *The Transport Layer Security (TLS) Protocol Version 1.3*.
- Cloudflare blog, "A detailed look at RFC 8446 (TLS 1.3)" and the "Illustrated TLS 1.3" connection walkthrough (tls13.xargs.org).
- Mozilla, "Server Side TLS" guidelines and SSL Configuration Generator.
- RFC 6797, *HTTP Strict Transport Security*; RFC 8555, *ACME*; RFC 6962 / 9162, *Certificate Transparency*.
- Ivan Ristic, *Bulletproof TLS and PKI*.
- Node.js docs, `https`, `tls`, and "TLS (SSL)" certificate options.

## Hands-on practice

You will create a local certificate authority and a server certificate with `openssl`, serve a Node.js HTTPS server with it, and observe what the client verifies, including what happens when trust or hostname is wrong.

### Setup

Node.js 24 and `openssl` (preinstalled on most Linux and macOS systems).

```bash
node --version
openssl version
mkdir tls-lab && cd tls-lab
```

### Steps

1. Create a CA:

```bash
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 30 -subj "/CN=Lab CA"
```
2. Create a server key and CSR for `localhost`, then sign it with the CA, including a SAN:

```bash
openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=localhost"
printf 'subjectAltName=DNS:localhost' > san.ext
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 30 -extfile san.ext
```
3. Write `server.js` using `node:https` `createServer({ key, cert }, handler)` listening on 8443 that responds with the negotiated protocol from `req.socket.getProtocol()`.
4. Write `client.js` using `https.get` with `ca: fs.readFileSync('ca.crt')` and print the response. It should succeed.
5. Run the client without the `ca` option and note the error code (it should be a self-signed or unable-to-verify error).
6. Request `https://127.0.0.1:8443` with the `ca` set and note the hostname mismatch error.
7. Inspect the handshake: `openssl s_client -connect localhost:8443 -CAfile ca.crt -tls1_3 </dev/null` and find the protocol, cipher and verify result.

### Done when

- [ ] The client with the CA succeeds and reports `TLSv1.3`.
- [ ] Without the CA, the client fails with a certificate verification error.
- [ ] Using the IP address fails with a hostname/altname error, and you can explain why the SAN matters.
- [ ] `openssl s_client` prints `Verify return code: 0 (ok)` when given the CA.

### Stretch

- Force the server to `maxVersion: 'TLSv1.2'` and compare the `s_client` output.
- Add mutual TLS: require a client certificate with `requestCert: true` and `rejectUnauthorized: true`.
