# Mobile API v1

One HTTP surface for the React Native client. The web client already speaks it; nothing here is a
second backend. Everything is JSON except the two places that carry bytes (image upload, the live
stream).

Base URL: the same origin as the site (`https://<host>/api/...`). No version prefix in the path;
`GET /api/mobile/status` reports `api_version: 1` and what the deployment has wired.

## Auth

`POST /api/auth/register` `{name, phone, pin}` → `201 {token, user, recovery_code}`
`POST /api/auth/login` `{phone, pin}` → `200 {token, user}`
`POST /api/auth/otp/start` `{phone}` → `200 {ok, delivered, channel, expires_in_seconds}`
`POST /api/auth/otp/confirm` `{phone, code}` → `200 {token, user}` (same shape as login)
`POST /api/auth/logout` → `200`

Send the token as `Authorization: Bearer <token>` on every call. Sessions live 30 days and are
revocable server-side; a 401 means "sign in again", not "retry".

`GET /api/me` returns the signed-in user (id, name, phone, verified, governorate, role).

## Errors

Every failure is `{"error": "<short reason>"}` with a real status code:

| code | meaning |
| --- | --- |
| 400 | bad or missing field (`invalid image`, `empty message`, `wrong code`, `phone must be 11 digits`, `platform must be ios, android or web`) |
| 401 | missing/expired token |
| 403 | signed in but not allowed (blocked pair, admin-only) |
| 404 | not found, or not yours (conversations, devices) |
| 409 | already done (`already verified`) |
| 410 | the SMS code expired, ask for a new one |
| 413 | upload too large (`max_bytes` in the body) |
| 415 | `/api/uploads` called without `multipart/form-data` |
| 429 | rate limited; the body carries `retry` as Arabic text for display |

## Sign in with a phone code (the mobile app's main door)

`POST /api/auth/otp/start` `{phone}` → `{ok, delivered, channel: "sms", expires_in_seconds: 600}`
`POST /api/auth/otp/confirm` `{phone, code}` → `{token, user}`

- `phone` is the local Egyptian form: 11 digits, `01` first (`010`, `011`, `012`, `015`).
- The code is 4 digits, stored hashed (same scrypt machinery as PIN and phone verification), lives
  10 minutes, works once. A used code is deleted before the session is issued.
- 3 codes per number per 10 minutes; 5 wrong guesses per minute; 5 wrong guesses kill that code.
- **No account enumeration.** `otp/start` does the same work and returns the same body for a
  registered and an unregistered number: same status, same fields, same values. The pending code is
  stored for every number, registered or not, so even the timing matches.
- **The first confirm for a new number creates the account.** No PIN is required and the name comes
  later: the user object comes back with `name: ""`, and the app asks for the name and saves it with
  `PUT /api/me {name}` (2-60 characters). The new account gets an unguessable random PIN, so PIN
  login stays closed on it until the owner sets one (`/api/auth/recover`), and it is never an admin.
- A correct code marks the phone verified, so the app does not need `/api/me/verify` afterwards.
- Wrong code → `400 {error: "wrong code"}`; expired → `410`; too many → `429`.
- PIN login, the web client and `/api/me/verify` are unchanged and keep working. Both doors end in
  the same session.
- `delivered: false` means no SMS provider is configured; the app must not claim it sent a code.
- `demo_code` comes back only in a local demo build (`SOUQ_DEMO_CODES` unset, `NODE_ENV` not
  `production`). **With it on, anyone can sign in as any number: set `SOUQ_DEMO_CODES=0` on any
  deployment that is not a local demo.**

## Phone verification (SMS is a hook)

`POST /api/me/verify/start` → `{ok, delivered, channel: "sms", expires_in_seconds: 600}`
`POST /api/me/verify/confirm` `{code}` → `{ok, verified: true}`

- The code is 4 digits, stored hashed, lives 10 minutes, works once.
- 3 codes per user per 10 minutes; 5 wrong guesses per minute.
- `delivered: false` means no SMS provider is configured. No route may claim delivery it did not
  get; the app should show "try again later", not "code sent".
- The code is never returned in the response. The one exception is a local demo build
  (`SOUQ_DEMO_CODES` unset, `NODE_ENV` not `production`), where `demo_code` comes back so the flow
  is testable without a phone.

**Provider hook** — `server/sms.js`. Configure with env, no code change:

```
SOUQ_SMS_PROVIDER_URL=https://<provider>/send
SOUQ_SMS_PROVIDER_KEY=<bearer key>
SOUQ_SMS_SENDER=<sender name, where the provider requires one>
SOUQ_SMS_TIMEOUT_MS=5000
```

The contract is one `POST {to, text, sender}` with `Authorization: Bearer <key>` and a 2xx for
success. Switching between SMS Misr, Vodafone, Twilio, Vonage or a small relay is this env block.
**TODO (owner's decision, money):** pick the provider and sign the account. Recommendation on file:
SMS Misr, asking for a formal quote at 5,000 messages before committing.

Password recovery uses the same adapter (`POST /api/auth/recover/start`, `/recover/confirm`).

## Image upload (multipart, not base64)

`POST /api/uploads` `multipart/form-data`, field `file` (up to 4 files), optional `?kind=chat`.

→ `201 {kind, files: [{url, width, height, bytes, content_type}]}`

- 2 MB per file, `png`/`jpeg`/`webp`/`gif`, sniffed by magic bytes; the client filename is ignored.
- Non-animated images are re-encoded to webp at max 1600px, which also drops EXIF and GPS.
- `kind=chat` (or `chat`) stores under `/chat-media/`, which is served only to the two people in the
  conversation. Anything else lands in `/uploads/` and is public like a listing photo.
- 40 images per user per 10 minutes, shared with the old base64 path.
- The old `{image: dataUrl}` body on `POST /api/conversations/:id/messages` still works for the web
  client. New clients should upload first and send the returned `url` as the message body.

## Live channel (Server-Sent Events)

`GET /api/events?token=<token>` — EventSource cannot send headers, so the token travels in the query.

```
id: 41
event: message
data: {"conversation_id":7,"message":{...}}
```

- First frame is `event: ready`. A `: ping` comment every 25 s keeps proxies from closing it; the
  stream also sends `retry: 3000`.
- Events: `message` (a new chat message, to both sides), `read` (the other side read up to
  `last_message_id`), `notification` (the same row `GET /api/my/notifications` returns).
- Reconnect: EventSource resends `Last-Event-ID` by itself; the server replays everything after it.
  A client that lost the id can ask for `?since=<id>` instead. Replay is best effort: the last 100
  events per user are kept, so a long disconnect needs a normal REST resync of the conversation.
- SSE rather than WebSocket on purpose: reconnects by itself, survives proxies, and the app only
  receives here (it sends over REST).

## Read pointer ("آخر رسالة مقروءة")

`POST /api/conversations/:id/read` `{last_message_id?}` → `{ok, last_message_id}`

Marks everything up to that message as read for the caller and pushes `read` to the other side.
`GET /api/conversations/:id/messages` returns `my_last_read_id` and `other_last_read_id`; the app
draws the "seen" tick from `other_last_read_id`. Reading the messages endpoint marks rows read for
the legacy unread count but does not move the pointer, so the app should call `POST .../read` after
it renders a conversation.

## Devices and push (push is a hook)

`POST /api/devices` `{platform: "ios"|"android"|"web", token, app_version?, locale?}`
→ `201 {id, platform}` — the same token re-registers as an update, never a duplicate row.
`GET /api/devices` → `{devices: [{id, platform, token: "…abc123", app_version, locale, created_at, last_seen_at}]}`
— the token is masked; the full value never leaves the server.
`DELETE /api/devices/:id` → revokes (404 when it is not yours).

**Provider hook** — `server/push.js`. `SOUQ_PUSH_PROVIDER_URL`, `SOUQ_PUSH_PROVIDER_KEY`,
`SOUQ_PUSH_TIMEOUT_MS`. It posts `{tokens, title, body, data}` to one relay that fans out to FCM and
APNs. `queuePush` is fire-and-forget: a notification is stored first, so a missing provider costs the
push, never the notification. **TODO (owner's decision, accounts + money):** FCM (Android) and APNs
(iOS) need developer accounts; OneSignal is the one-signup alternative. Nothing is wired until that
choice is made, and `GET /api/mobile/status` says `push_configured: false`.

## Everything else the app needs

The listing, search, offer, wanted and admin routes are the same ones the web client uses; see
`server/index.js` for the full list. The ones a first app build touches:

| call | purpose |
| --- | --- |
| `GET /api/meta` | categories, governorates, conditions, app constants |
| `GET /api/listings?…` | browse/search with the same filters as the site |
| `GET /api/listings/:id` | one listing |
| `POST /api/listings` | create (multipart upload first for photos) |
| `POST /api/listings/:id/chat` | open (or reuse) the conversation with the seller |
| `GET /api/conversations` | inbox with unread counts |
| `GET/POST /api/conversations/:id/messages` | thread + send |
| `POST /api/listings/:id/offers` | make an offer |
| `GET /api/my/offers` | my offers, with the handover state |
| `GET /api/my/notifications` | notification rows |
| `PUT /api/me` | set the name after the first code sign-in, and the activity toggle |
| `GET /api/mobile/status` | what this deployment has configured |

## Rate limits

Per user unless stated: sign-up and login per phone+IP, messages per minute, images 40 per 10
minutes, verification 3 codes per 10 minutes, 5 wrong codes per minute, sign-in codes 3 per number
per 10 minutes and 5 wrong guesses per minute, and a global per-IP API ceiling. All answers are 429
with a `retry` string; none of them ban the account.

## Not built yet (deliberately)

- No SMS provider and no push provider: hooks and TODOs above, both are the owner's decisions.
- No per-message delivery receipts beyond the read pointer.
- No push-driven inbox sync: the app refreshes the inbox when it opens, the live channel carries
  what happens while it is open.
- No file uploads other than images.
