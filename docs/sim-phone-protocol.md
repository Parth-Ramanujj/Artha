# SIM phone: how the Android app talks to Artha

The app in `sim-phone-android/` keeps one websocket open to the server. The server side is
`src/modules/sim-phone/` (`device-protocol.ts` checks every message). Change both together.

## Pairing

1. The dashboard asks for a code: `POST /api/sim-phone/pair-codes` with `{ "server": "https://…" }`.
   The answer has `code` (10 letters and digits, works once, for 10 minutes) and `qr`, a picture of
   `artha-sim://pair?server=<address>&code=<code>`.
2. The app sends the code without a login: `POST /api/sim-phone/pair` with
   `{ code, name, model?, androidVersion?, appVersion? }`.
3. The answer is `{ phoneId, token, socketPath }`. The token is shown this once; the server keeps
   only its hash. A wrong or old code gives 403, too many tries 429.

## Connection

`wss://<server>/api/sim-phone/device` with the header `Authorization: Bearer <token>`.
Every message is one JSON object with a `type`.

- The server answers `ready` (`v` is the version of this protocol, now 1) or `unpaired`: the phone
  was removed, so the app forgets its token and stops. The message counts, not the close code:
  some hosts lose it.
- A second connection of the same phone replaces the first.
- The server pings every 25 seconds. A phone that does not answer is cut off at the next ping.
- At most 20 messages a second on average, 100 at once. More cuts the connection.

## From the phone

| Type | Fields | When |
|---|---|---|
| `hello` | `appVersion`, `androidVersion`, `model`, `sims` (`slot` 0-3, `label`), `canControlCalls`, `canSendSms`, `canCarrySound?`, `openCalls`, `at` (the phone's clock now, ms; the server corrects call times by it) | After `ready`, and when a permission or the call sound helper changes. The dashboard shows the phone as connected from here on |
| `call` | `eventId`, `deviceCallId`, `commandId?`, `direction` (`in`, `out`), `number` (`""` when hidden), `simSlot?`, `state`, `at` (ms), `muted?`, `route?`, `endReason?` | Each change of any call on the phone, also of calls made by hand |
| `sms` | `eventId`, `commandId`, `state` (`sent`, `delivered`, `failed`), `error?` | The result of a `send-sms` |
| `refused` | `commandId`, `error` | The phone could not do a command |

- `state` of a call: `dialing`, `ringing`, `active`, `holding`, `ended`.
- `endReason`: `local`, `remote`, `missed`, `rejected`, `busy`, `canceled`, `error`, `unknown`.
- `route`: `earpiece`, `speaker`, `bluetooth`, `wired`.
- `openCalls`: ids of calls that go on or have events the server has not confirmed. Any other call the
  server still thinks is open is closed.
- The phone keeps each `call` and `sms` event until the server sends `ack` with its `eventId`, and
  sends it again after a new connection. The server ignores repeats and events that come late.
- `invalid` with an `eventId` means the server cannot read that event: drop it.
- Fields the server does not know are ignored.

## From the server

| Type | Fields | Meaning |
|---|---|---|
| `dial` | `commandId`, `number` (`+91…`), `simSlot?`, `sound?` | Start a call. Its `call` events carry the `commandId`. With `sound`, Artha talks on it: see below |
| `call-action` | `commandId`, `deviceCallId`, `action`, `value?` | `answer`, `reject`, `end`, `hold`, `unhold`, `mute`, `unmute`, `dtmf` (value: keys), `route` (value: output) |
| `send-sms` | `commandId`, `number`, `body`, `simSlot?` | Send one SMS |
| `ack`, `invalid`, `ready`, `unpaired` | see above | |

Commands are never kept for later: a phone that is offline gets an error in the dashboard, not a
call an hour afterwards. The server gives a call 20 seconds and an SMS 60 seconds to start.

## Artha talks on a call

`sound` is a path on this server with a token for one call: `/api/ai-calling/stream/sim?token=…`. When
the call is answered the app opens a second websocket there. It carries the messages of the dashboard's
test call, sound as base64 of 8 kHz mu-law:

- App to server: `{type:'start'}` once it can carry sound, `{type:'audio', audio}` what the other side
  says, `{type:'mark', name}` when everything sent before that mark was said, `{type:'hangup'}`.
- Server to app: `audio`, `mark`, `clear` (drop what is not said yet), `hangup`. Others are ignored.

When either side stops, the app ends the call. A phone that cannot carry sound refuses the `dial`.

On the phone the sound goes through the call sound helper (`CallSound.java`), started over USB debugging
with `sim-phone-android/start-call-sound.cmd`. It listens on `127.0.0.1:47123`, answers only the Artha SIM
app, and takes frames of `[type 1][length 2][data]`: 1 sound, 2 clear, 3 mark. `canCarrySound` in `hello`
says whether it runs; the app looks every 20 seconds.

## Left out on purpose

- **Received SMS.** The app has no permission to read them, so bank codes cannot reach the server.
- **The sound of calls in the browser.** An ordinary app gets no call sound; only the helper above does.
- **Codes such as `*21#`** (call forwarding) and emergency numbers: server and app both refuse them.
