# سوق المستعمل — mobile app (Expo + React Native + TypeScript)

The native client for the used-market platform. This is the **shell plus one real screen**:
the tab bar, the brand theme, Arabic RTL, and a Home screen wired to the live API. The other
tabs exist but are empty placeholders, on purpose.

## Requirements

- Node 20 or newer
- The API running locally (the `server/` folder of the platform repo) or a reachable deployment
- Expo Go on a phone, or a browser for the web build

## Run it locally

```bash
npm install

# web (fastest way to see the screen)
npm run web

# phone: Expo Go, same Wi-Fi as your machine
npm start          # then scan the QR code
```

The app talks to `EXPO_PUBLIC_API_BASE`. On the web it defaults to the same origin, so serve it
behind the API (or use a dev proxy). On a device it must be set:

```bash
EXPO_PUBLIC_API_BASE=http://192.168.1.20:3700 npm start
```

`http://localhost` inside a phone does not reach your machine; use the LAN IP.

## What is built

| area | state |
| --- | --- |
| Tab shell (الرئيسية، تصفح، بيع، الرسايل، حسابي) | done |
| Brand theme (navy `#132740`, gold `#E6B048`, cream `#FCF9F2`), Noto Kufi Arabic | done |
| Arabic RTL | done |
| Home: featured carousel (one card per snap stop, 14 px peek of the next), latest listings grid, debounced search, pull to refresh, loading / error / empty states | done, wired to `GET /api/listings` |
| Listing details: photo gallery with paging + counter, price in the site's wording (السعر عند الاتفاق / بسعر رمزي / إيجار بالشهر), seller card with the verified and trusted badges, rating, deals, activity, description, category specs with the server's Arabic labels, location, and the sold/unavailable state | done, wired to `GET /api/listings/:id` |
| Sign-in: phone + 4-digit code (`POST /api/auth/otp/start`, `/confirm`), name on first sign-in, session kept in the keychain (localStorage on web) with a silent refresh; a stored session the server cannot confirm (offline, 503) shows a retry card instead of signing the person out, and keeps the credentials so no new code is needed | done |
| Sell: publish a listing with up to four photos, category/governorate/condition from `/api/meta` | done, wired to `POST /api/listings` + `/api/uploads` |
| Chat: the thread list and one conversation, send and mark read | done, wired to `/api/conversations` |
| Offers («عروضي», opened from حسابي): every offer the account made or received, with the actions the server allows on each row (accept / counter / decline / withdraw / confirm receipt), an older deal shown read-only, and loading, empty, retryable-error and action-in-progress states | done, wired to `GET /api/my/offers`, `POST /api/offers/:id/respond`, `/confirm` |
| Making an offer from a listing, and offers inside the chat | not started (separate slice) |
| Notifications | not started |

Every screen reads real API data. There is no mock data in the app and no dead button.

## Fonts

Noto Kufi Arabic (Regular, Medium, Bold) ships in `assets/fonts/` and is loaded through
`expo-font`. Nothing is fetched from the network at runtime. The licence is in
`assets/fonts/OFL.txt` (SIL Open Font License 1.1).

## RTL

- Web: `dir="rtl"` and `lang="ar"` are set on `<html>` as the bundle loads (`app/_layout.tsx`).
- Native: `I18nManager.forceRTL(true)` on start. React Native caches layout direction, so the very
  first launch on a device may need one reload before everything flips.

## Project layout

```
app/
  _layout.tsx          fonts, RTL, the root stack
  (tabs)/_layout.tsx   the five tabs
  (tabs)/index.tsx     Home — the only real screen
  (tabs)/*.tsx         placeholders
  listing/[id].tsx     listing details
components/            ListingCard, FeaturedCard, Placeholder
src/api.ts             the only place that calls the backend
src/theme.ts           colours, spacing, fonts
assets/fonts/          Noto Kufi Arabic + OFL licence
```

## Checks

- `npm run typecheck` (tsc, strict) passes.
- `npm run export:web` produces the static web build.
- Screenshots of Home at 360 and 390 px width are in the delivery, taken from that web build
  against a seeded local API, with the page laid out at exactly those viewport widths.

## Not included

No deploy, no store accounts, no push notifications, no analytics. App icons are still the Expo
template placeholders.

There is no call button on a listing: the API never exposes a seller's phone number (contact goes
through the in-app chat), so a call action would need a product decision and a server change first.
