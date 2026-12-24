# Poker Night

No-risk paper-money **Texas Hold'em** (no-limit) played at a 3D table in third person (behind your character) or first person (through its eyes): switch with the *1st person / 3rd person* button or **V**.

## Run

```bash
npm install
npm start          # http://localhost:3000
npm test           # evaluator, side pots, 400 simulated hands, peekCards and reveal privacy
```

Others on your network can join at `http://<your-ip>:3000`.

## Play online with friends (free: Render + Upstash)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/911Donie/pojkerforus)

The game keeps a live connection open to every player, so it needs a host that runs a server all the time. Vercel and other serverless hosts can't do that. Render's free plan can.

1. **Database for accounts.** Sign up at [upstash.com](https://upstash.com), create a free **Redis** database, open it, and copy the **REST URL** and **REST token** (under *REST API*). Render's free disk is wiped on every restart, so accounts live here instead.
2. **Deploy.** On [render.com](https://render.com), choose **New → Blueprint**, connect this GitHub repo, and paste the two Upstash values when asked. Render reads `render.yaml`, installs, and starts the game.
3. **Share.** Open your link (like `https://pojkerforus.onrender.com`), sign up, sit at a table, and press **Invite** to copy a link to that table. Friends who open it go straight to that table's buy-in after signing in.

Free plan notes: the service sleeps after 15 minutes with no visitors, and the first visit after that takes about a minute to wake it. Anything happening at a table when it sleeps is lost, but chips on the table go back to each player's reserve.

To bring over the accounts from your own computer, run this once with the two Upstash values set:
```bash
UPSTASH_REDIS_REST_URL=... UPSTASH_REDIS_REST_TOKEN=... npm run import-accounts
```

## How it works

| Feature | Where |
|---|---|
| Accounts (email + password, scrypt-hashed), sessions | `server/store.js`, `/api/*` in `server/index.js` |
| **Reserve** (each player's bank): buy-ins come out of it, chips go back when you leave. **Borrow** tops your stack up from it (mid-hand top-ups land next hand) | `server/index.js` (`join`, `topup`, `cashOut`) |
| **Daily refill**: every day at `RESET_HOUR` (default 06:00 server time) any reserve below 3,000 is set back to 3,000 | `server/store.js` |
| Hold'em engine: button, blinds (heads-up rules too), min-raise, incomplete all-in raises, side pots, all-in run-outs, split pots and odd chips, turn timer, auto check/fold and sit-out | `server/poker/table.js` |
| Hand evaluator (shared by server and client) | `shared/evaluator.js` |
| Deal/animation timing shared by server and client (the server waits for the shuffle and deal before the first turn) | `shared/timing.js` |
| **Puppet dealer**: a rigged GLB (`public/models/dealer.glb`) seated at the head of the table; it shuffles and deals with two-bone arm IK and never holds cards or bets. Falls back to a built-in puppet if the file is missing | `public/js/dealer.js`, `public/js/ik.js` |
| **Characters**: every player and bot is one of 7 rigged characters (`public/models/avatars/*.glb`), picked in the lobby with a live preview. Seated pose from the model's SitDown clip; spine, head and arms are posed procedurally each frame | `shared/avatars.js`, `public/js/avatars.js`, `public/js/preview.js` |
| **Looking at your cards (peekCards)**: tap or hold *Look at cards* (or Space, or click your cards). Your character reaches, lifts the cards toward its face, then puts them back face down. Everyone at the table sees the same motion, timed from the server clock; only you see the faces | `updatePlayers()` in `public/js/scene.js`, `startPeek`/`endPeek` in `server/poker/table.js` |
| **Optional reveal**: after a hand, humans' cards stay private; *Show my cards* turns yours face up for the table. Bots show at a real showdown | `show()` in `server/poker/table.js`, `syncMine()` in `public/js/scene.js` |
| 9 seats, 20-second turn timer (auto check/fold), legal-only action buttons | `server/poker/table.js`, `public/js/app.js` |
| Crash-safe chips: each seated player's table chips are recorded and refunded on the next start | `setSeated` / `refundSeated` in `server/store.js` |
| Bots (Monte Carlo equity + pot odds + personality) | `server/poker/bot.js` |
| 3D table (1.5x the original size; characters, chairs and dealer drawn 1.35x). Third-person camera over your shoulder (your character fades to see-through while you read your cards) or first person; name plates push apart so they never stack. While you look at your cards the community cards are repeated at the top centre. A small spotlight on every occupied seat and a bright one on whoever is acting, cards and chips. Kick a bot with *− Bot* or the KICK tag on its seat | `public/js/scene.js`, `public/js/textures.js` |
| **Private hand hint**: your best hand so far, with its cards glowing (only your client ever sees your cards) | `renderHint()` in `public/js/app.js` |

Data lives in `data/users.json`, or in Upstash Redis when `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set. Settings: `PORT` (default 3000), `RESET_HOUR` (default 6, server time zone, set with `TZ`),
`DATA_FILE` (another user store, e.g. for a test server) and `TURN_MS` (turn timer; testing only, default 20000).

Settings menu (⚙ in game): sound effects, best-hand hint, hand log.

## Socket events added for card peeking

| Direction | Event | Payload |
|---|---|---|
| client → server | `peek` | `{ on: true \| false }` (rate-limited to 6/s; rejected when not in the hand, folded, already holding, or still putting cards down) |
| server → table room | `peekCards` | `{ type: 'PEEK_CARDS_START' \| 'PEEK_CARDS_END', tableId, seat, name, animation: 'peekCards', sequenceId, serverTimestamp }`, never card data |
| client → server | `show` | none; only during the post-hand window |

Late joiners get any running peek in `state.seats[i].peek = { seq, start, end }`. A peek ends automatically on fold, disconnect, leaving, end of hand, or after 15 s.
