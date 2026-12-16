# Testing Undertone

For a two-device demo, [open the live app](https://sparkyniner.github.io/undertone/) and follow the [pairing steps](../README.md#try-it-with-two-devices). The rest of this guide covers local development.

## Run a local copy

Use Node.js and OpenSSL on macOS or Linux. Start the server on a trusted network.

```sh
git clone https://github.com/sparkyniner/undertone.git
cd undertone/app
./make-cert.sh
node server.js 8090 8453
```

- On the computer, open [localhost:8090](http://localhost:8090).
- On the phone, use the HTTPS address printed by the server on port `8453` over the same Wi-Fi.
- The script creates a self-signed certificate. Rerun it if your computer's LAN address changes. For microphone access and offline reloads, use a certificate the phone trusts.
- Local diagnostics are opt-in. If enabled, failed signal samples go to the local server’s `recordings/` folder. The hosted demo disables this feature.
- Localhost and GitHub Pages use separate browser storage. Pair devices again when changing sites.

## Run tests

Run the commands below from `undertone/app`. Older releases kept these files at the project root. When comparing releases, point each test at the folder that contains `app.js`.

```sh
node tests/test-core.js "$PWD"
node tests/test-seal.js "$PWD"
node tests/test-pair-guards.js "$PWD"
node tests/test-progress.js
node tests/test-parcel.js "$PWD"
```

Offline checks (no hardware), from the app directory: `node tests/test-NAME.js "$PWD"` with NAME = `core`, `frag`,
`grid`, `tabs`, `object`, `air-checks`, `mac`, `gear`, `quiet`. Modem comparison in simulated rooms (slow):
`node tests/test-air.js "$PWD" 16` (add mode names to limit it, e.g. `CHIRP SILENT FAST`; `FRAME=150` sets the
frame size; `SCENES=near,desk` limits the rooms). Reach of each speed: `node tests/test-range.js "$PWD"`.
How much audible sound each speed leaks: `node tests/test-quiet.js "$PWD"`.

The four tabs **Feed**, **Messages**, **Nearby** and **You** sit at the bottom on phones and at the top on wide screens.
Use a fresh browser profile for tests. Under **You → Edit name**, check **Cancel** leaves the name alone. Save a
name and check the updated initials in **Feed**. Verify **How trust works** and **Device storage** expand and close.
Old Objects and Codes bookmarks redirect to **You**. Messages stored by versions before v11 are not read by this
version (the message format changed so that texts can be withdrawn and can expire); identities are kept.

## v23.13 · Microphone startup and recovery

Run `node tests/test-mic-start.cjs` from `undertone/app` with Chrome and `playwright-core` available. The test uses synthetic audio in a disposable Chrome profile with a Pixel 5 viewport and user agent. It shortens the startup timeout and checks denied or stalled access, late permission grants, a stalled audio context, retries, decoder and capture fallbacks, a checked beacon and interruption during playback.

Run `node tests/test-gated-input.js` to check that a receiver can reply after a microphone supplies exact zeros between packets at 44.1 and 48 kHz.

For a hardware check, open the HTTPS app directly in Chrome on Android.

1. Tap **Turn on** with microphone permission set to **Ask**. Leave the prompt open for over 20 seconds, then dismiss it. The app should let you try again.
2. Deny access. Check the Android instructions, then allow microphone access in the site and browser settings and retry. The air log should show the input rate, capture path and decoder. A silent room is fine.
3. Pair with a second device, compare all six digits and exchange a private message in each direction. Check that you can still change tabs while receiving.
4. After the app has cached, reload offline. Verify that the identity, contact and messages remain and that **Turn on** works again. Clearing site data would delete the stored identity.

## v23.12 · First text after pairing

Run the same harness from the current app directory on both releases. The example assumes a second trusted checkout in a sibling directory named v23.11.

```sh
node tests/test-motion.js "$PWD"
node tests/test-reach.js "$PWD"
node tests/test-parcel.js "$PWD"
SAMPLES=1 node tests/test-parcel.js "$PWD"
node tests/bench-backlog.js ../v23.11/undertone 30 > before.csv
node tests/bench-backlog.js "$PWD" 30 > after.csv
LATE=1 node tests/bench-backlog.js "$PWD" 12 > during-sync.csv
node tests/test-ultra-range.js "$PWD" 4
```

Phone A holds 13 unrelated encrypted packets. Phone B starts empty. Both devices add the other as a contact, verify their codes and confirm. The timer starts at the send call for a 20-byte text and ends when the recipient authenticates and opens it. Pairing time and final receipt audio are excluded. In the ggwave scenarios all C32 packets are lost. In the loss10 scenarios each other physical copy has a 10% chance of loss. The clear scenario supplies strong measurements. These are simulated links. A missed delivery is counted in the percentile denominator with infinite time. The cutoff after tapping Send is four minutes.

To verify on physical devices, load v23.12 twice on each device, leave Ultrasound range and bursts on automatic, and send one short text in each direction immediately after matching the codes. Try again a minute later when background sync is active. Compare the air logs, send-to-display times and the fraction delivered at the same distance, volume and orientation. Repeat with the devices moving. Manual ×2 and ×4 will take longer by design.

For storage tests, use a disposable browser profile. With Chrome and playwright-core available, run `node tests/test-storage-reset.cjs`. It starts an isolated loopback site and creates 13 synthetic encrypted packets. It checks cancellation, the five reset actions, a simulated active transfer, stale writers and a suspended tab. To test by hand, confirm that **Clear packets** preserves a conversation, **New identity** replaces both keys and clears packets, and **Erase all data** starts with an empty device. Check the count before switching the microphone back on.

## Short-message timing in v23.11

Use the new scripts on both trusted folders. The packet model uses a clear signal with a quality score of 0.99 and measured-error inputs of 0.04 and 0.07. The waveform runs compute the measurements from the actual decoded samples in the simulated environment.

```sh
node tests/test-sprint-wire.js "$PWD"
node tests/test-sprint-air.js "$PWD" 18
node tests/test-sprint-delivery.js "$PWD"
node tests/bench-sprint.js ../v23.10/undertone 50 > before.csv
node tests/bench-sprint.js "$PWD" 50 > after.csv
CASE='20B same' SAMPLES=1 ROOM=near node tests/bench-sprint.js "$PWD" 15 > near.csv
CASE='20B same' SAMPLES=1 ROOM=desk node tests/bench-sprint.js "$PWD" 6 > desk.csv
```

Repeat the last two commands against the v23.10 folder for comparison. The first text is sent two seconds after both screens confirm the pairing code. The next send starts six seconds after the first text opens. The outage scenarios deliberately discard S96 data. The queue starts after a warm-up text and ends once all four incoming messages are verified. Its total divided by four measures average time per message for that batch. Individual latency is different.

Timing runs from the local send call to authenticated plaintext at the receiver. Acknowledgement playback may still be in progress. Percentiles include timeouts as infinite. The benchmark uses virtual time and excludes device I/O buffering, rendering and pairing. For an over-the-air check keep both browser tabs in front and film both screens together. Time the interval from Send to the incoming bubble, and log retries, duplicates and failures. Test a short text, then four queued messages. Repeat in both directions at several distances and with Long and Maximum range. Confirm that S96 appears only on clear Adaptive links. Compare the same positions, levels and orientations with v23.10.

## Earlier benchmarks

### Compact transfers in v23.10

Run these checks from the new version with a trusted copy of v23.9 extracted alongside it. Use the same benchmark script for both versions.

```sh
node tests/test-compact.js "$PWD"
node tests/test-window.js "$PWD"
node tests/bench-stream.js ../v23.9/undertone 30 > stream-before.csv
node tests/bench-stream.js "$PWD" 30 > stream-after.csv
SAMPLES=1 node tests/bench-stream.js ../v23.9/undertone 2 > desk-before.csv
SAMPLES=1 node tests/bench-stream.js "$PWD" 2 > desk-after.csv
```

Each run starts with two simulated devices. The initial case opens an existing contact in a fresh session. Other cases start one second after both sides confirm the same pairing code. The queue contains five 20-byte texts. The long text is 900 bytes. The conversation alternates six 20-byte texts with a 700 ms delay before each reply. Time runs from Send until the recipient opens all expected plaintexts. It excludes pairing and the final receipt. The deadline is 240 seconds. Missed deadlines count as infinite times in percentiles.

The packet model assumes strong surviving signals. A 10% dropout erases a whole send including both bands and all copies, and can affect receipts. The desk model passes encoded waveforms through simulated echoes and noise. Two waveform trials per scenario are a smoke test. Neither model establishes physical range. For a hardware comparison use the same rooms, devices, levels and orientations for each version and record delivery failures as well as time.

### Direct message timing in v23.10

Run the following from v23.10 with a separate copy of the previous release under `../v23.9/undertone`. Only supply trusted source directories. The benchmark runs the app with deterministic test identities in a standalone Node process. It measures time from tapping Send to actual decryption or verification at the other device. Pairing time is excluded. A two-way test ends when both messages have arrived. The 180-second time limit includes any necessary retries.

```sh
node tests/test-direct-offer.js "$PWD"
node tests/test-direct-pair.js "$PWD"
SAMPLES=1 node tests/test-direct-pair.js "$PWD"
node tests/bench-direct.js ../v23.9/undertone 50 > before.csv
node tests/bench-direct.js "$PWD" 50 > after.csv
SAMPLES=1 node tests/bench-direct.js "$PWD" 1 > desk.csv
```

The default trials use modeled packet timing, collisions and loss. The desk test encodes and decodes waveforms through simulated reflections and noise. Neither run uses physical devices.

For a physical check, upgrade both devices and reload each page twice. Confirm v23.12 under **Nearby → Settings and air log**. Keep Ultrasound, range and bursts at their defaults. Add a contact, compare the six digits and confirm on both devices. Send a short private message, reply and try simultaneous sends. Check the received text and the number of copies. On a clear link the air log can show S96 or C64 immediately after pairing, followed by a C32 receipt. Try five quick messages and check that each arrives once. Weaker links can begin at C32. Repeat farther apart and with Long or Maximum range. These settings should keep the chosen copy count. Use the actual receiving screen for timing.

## Archived crowd replay in v23.8

Use the archived v23.8 source folder to reproduce its original comparison. The simulator executes trusted local application source and uses synthetic, deterministic test keys. Run it as a separate process. It needs no real profile, speaker or microphone.

```sh
node tests/test-crowd-channel.js
node tests/test-density.js "$PWD"
node tests/test-crowd-burst.js "$PWD"
node tests/test-crowd.js
node tests/crowd.js "$PWD" gathering 125 180 gathering.json
```

To regenerate all 20 paired comparisons, extract the v23.7 archive separately so its app folder is at `../v23.7/undertone`. Use the same simulator from v23.8 for both versions. Presets and timelines are defined in `tests/crowd.js`. The loss model is in `tests/crowd-channel.js`.

```sh
set -e
mkdir -p results
for seed in 125 126 127 128
do
  for preset in gathering plaza packed noise writers
  do
    node tests/crowd.js ../v23.7/undertone "$preset" "$seed" 180 "results/ref-$preset-$seed.json"
    node tests/crowd.js "$PWD" "$preset" "$seed" 180 "results/final-$preset-$seed.json"
  done
done
node tests/compare-crowd.js results results/crowd.html results/summary.csv 125 126 127 128
```

Each run starts with empty stores. The source publishes a 22-byte signed public post at second 12. Delivery counts verified recipients excluding the author through second 180. The five-author test tracks this post only. Median delay includes successful recipients only. The model uses a fixed 6 dB eligibility threshold, interference accumulated over overlapping frames and simplified carrier sensing. Repeats can help within the nominal links. These results are estimates for the given assumptions. Real phones, movement, longer histories and private messages need separate measurements.

For a hardware check, reload four or more devices twice, confirm v23.12 and use Ultrasound with bursts enabled. Start listening on all devices. After several peers are visible, publish a short public post. Check the air log for a C32 SHARE and compare received text and signatures. Repeat with longer text, a private message and two-copy range. Confirm that these use their existing transport. With a separate receiving phone beyond direct reach, check the intermediate relay’s log and count actual successful deliveries.

## Contact pairing in v23.7

Reload both devices twice and check **Nearby → Settings and air log** for **v23.12**. Keep the same browser and address so the same identity and contacts remain available. The original v23.6 contact format is still readable. Run the latest version on both devices for the faster exchange. Older peers can take longer or fail to complete a retry.

**Messages → Add contact** takes priority over queued posts and discovery beacons. Open it on both devices, allow microphone access and keep both pages visible. Keep the speakers and microphones close and uncovered. Use the same mode on both. For two nearby devices, try Ultrasound with adaptive range and adaptive bursts. If one side is in Ringtone mode, the other side must use Ringtone too. Long or Maximum range repeats the pairing frames and takes longer.

Wait for both devices to show six digits. Only tap **Yes, same code** on both screens if the digits match exactly. A code mismatch ends the attempt without adding a contact when you select **No**. Confirm the contact is still in Messages after reloading. Exchange a short private message each way. Avoid clearing the browser’s site data, which holds the identity, contacts and messages.

### Regression checks

Run these commands inside the project directory.

```sh
node tests/test-pair.js "$PWD" 50
BURSTS=0 node tests/test-pair.js "$PWD" 50
RING=1 node tests/test-pair.js "$PWD" 50
SAMPLES=1 node tests/test-pair.js "$PWD" 3
node tests/test-pair-storage.js "$PWD"
node tests/test-pair-guards.js "$PWD"
```

The pairing test measures virtual time from the second tap to matching codes and simulated confirmations. It also reloads the contact data and, in the simultaneous case, transfers encrypted messages each way. The tests include staggered starts, a queued post, dropped keys, early closing, fallback to ggwave and random frame loss. The sample mode passes the modulated sound through a simulated room with reflections, noise and clock differences. Each test uses isolated profiles. Hardware delivery still needs a laptop and phone check.

## Music messages in v23.4

Check the version at the bottom of Music messages on both devices. Encode the original music again to get the new error correction. You can still read v23.3 files. Use at least 30 seconds of steady music for short messages and aim for twice the displayed minimum for longer messages.

1. Open **Messages → Music messages** or go directly to `/music.html`. This leaves the live exchange. Keep other Undertone tabs off while testing sound.
2. Choose a local recording that your browser can play. Try a 30 second clip with steady vocals or percussion. Files may be mono or stereo and up to 6 minutes or 80 MB, whichever comes first. If memory is limited, use a shorter clip.
3. Select **This device · private test** for a local round trip, or a paired contact or group to reach another device. To pair first, use **Messages → Add contact** on both devices. Keep the same browser and origin after pairing. A different port, browser or LAN address may use different keys.
4. Write a short message and tap **Encode in song**. Check the duration estimate. The app reads the WAV back before offering it. Compare **Original** and **Encoded** at the same position. A verified file means the bytes survived the export. It does not indicate delivery.
5. For a local test, save the encoded WAV and use **Receive → Read an audio file** in the same browser. For a paired message, transfer the unmodified WAV to the recipient and open it there. Neither device needs to upload the song. A local test leaves conversation history untouched.
6. For a speaker test, make a fresh message. On the receiving device open **Music messages → Receive → Listen**. Allow microphone access. On the sender play the **Encoded** version from the beginning. Keep both pages visible and the devices close together. Let two or more copies play if possible. If the receiver hears part of the message, leave Listen active and keep playing or replay the same encoded WAV. Generating a new WAV changes the encrypted bytes, so the receiver cannot combine the two versions. The microphone stops after a successful read, on Stop, when you leave the page or after about six minutes.
7. Confirm the text in Messages. Duplicate imports should leave the thread unchanged. A third, unpaired browser should get no plaintext. A music message stays out of the live relay queue. The encrypted message expires in a week. Expiry does not erase a WAV or a message already read.

Run the following local checks without any microphone or speaker.

```sh
node tests/test-music-seal.js "$PWD"
node tests/test-music-mic.js "$PWD"
node tests/test-music.js "$PWD"
# Optional local fixtures in 48 kHz mono Float32 little-endian PCM
node tests/test-music.js "$PWD" /path/to/track.f32
# Compare the two versions using the same audio, bytes and simulated room
PREVIOUS=/path/to/v23.3/roomnet PROFILES=far,stress SEEDS=54,109,327,443 LEN=76 node tests/compare-music.js /path/to/track.f32
# Check unmarked music for false detections
NEGATIVE=1 node tests/compare-music.js /path/to/track.f32
```

The codec tests cover all seven sizes, resampling, synthetic reflections, clock drift, individual losses and combining two damaged copies. The paired comparison reports header detection and byte-perfect recovery separately. The far and stress simulations use nominal 15 and 10 dB signal-to-noise ratios with different reflections, passbands and background noise. These names do not imply any specific number of metres.
For range measurements, keep the song, room and volume fixed, use a new message per trial, and record attempts, verified receptions and time to first read at each distance. A file import is a control and does not count as a microphone success.

## Sound (Nearby tab)
The receiver listens to all three Undertone bands and ggwave. Speed and band are under **Nearby → Settings and air log**.
Use a comfortable media volume and keep the speaker uncovered. Keep the same levels when comparing versions.
- **Band** ("Sound" in the settings). **Strong** (first choice on Automatic): 17.1–18.6 kHz, where phone speakers and microphones are
  far stronger; young ears may hear a faint whine at full volume. **Quiet**: 18.9–20.4 kHz, inaudible, shorter
  reach. For Undertone speeds in these two bands, a filter limits the sound played.
  Nothing below 15.5 kHz (strong) or 17 kHz (quiet) is left in the signal (`tests/test-quiet.js`).
- **Automatic** (chirps and single tones): the receiving phone tells the sender which speed arrives well. It starts at *room*,
  climbs to *quick* and then *near* after three good transmissions each, and steps back when frames are lost.
- **room / quick** (CHIRP7 / CHIRP6): one sweep at a time across the band, about 4 and 7 B/s. Built for phones
  that move: at these frequencies a hand moving 20 cm/s shifts the sound by 12 Hz, which a sweep receiver sees as
  different data unless it follows the shift (chirp.js explains how). In the simulation a hand-held and a walking
  phone get frames through at both speeds; in the simulated still rooms *room* reaches about 4× as far as *old
  silent* (`tests/test-range.js`).
- **steady / far** (CHIRP8 / CHIRP9): longer sweeps, about 2.5 and 1.5 B/s, about twice the reach of *room*, but
  only between phones that lie still (on tables): a moving phone smears a long sweep. Menu only.
- **near** (FAST): ~12 B/s, about a metre.
- **old silent**: one tone at a time, ~7 B/s, shorter reach than *room* at the same speed. Kept for comparison.
- **turbo**: two tones at once, up to 20.4 kHz, ~24 B/s. May hiss on some speakers.
- **wave 16 / 32 / 64**: 16, 32 or 64 tones at once, each carrying 2 bits per symbol in its phase; about 40, 70
  and 105 B/s; three message pieces per transmission. For close range: in the simulated rooms all three work
  side by side, wave 16 and 32 partly across a desk, none across a room. May be faintly audible as a hiss.
- **Ultrasound** (default on new installs) uses its own 15–19.5 kHz range. It can be faintly audible. Select it once on both devices.
  The Band selector is disabled for ggwave. The receiver asks for shorter symbols when the signal is clear.
  A full checked piece takes 4.14 s at standard speed or 2.41 s in a fast burst, before the pause or any spare pieces.
  Use **Ultrasound range → Adaptive** for normal transfers. **Long** takes about 9.2 seconds per full piece.
  **Maximum** takes about 18 seconds. Keep both devices still while each group plays.

### Ringtone mode in v23.2

1. On both devices reload twice, open **Nearby → Sound** and tap **Preview**. The sample
   uses a test string and no personal information. It does not enable the mode.
2. Check **Ringtone mode** on both devices. Turn on Undertone, then send a short public post
   and a private text. The melody also plays during discovery, acknowledgments and repairs.
   The upper part carries the data and can be audible. There is no ultrasonic fallback.
3. Use **Measure the range** and send ten signals in each direction at your usual distances.
   With the option enabled, the range page stays on the audible band. Compare with the
   original mode under the same conditions. The two modes may have different usable range.
4. Uncheck the option on both devices to restore the previous speed, range and band.

Run these offline checks in the project folder.

```sh
node tests/test-ringtone.js "$PWD" 12
node tests/test-range-ring.js "$PWD"
RING=1 node tests/test-delivery.js "$PWD" 10
RING=1 SAMPLES=1 node tests/test-delivery.js "$PWD" 4
```

The waveform test measures digital energy above 15 kHz, verifies mixed-rate decoding and
compares delivery at fixed external noise levels. The delivery test includes a lost receipt,
pairing and longer messages. Speaker distortion and phone microphone processing need separate
hardware checks.

### Sound and reception in v23.1

The update applies automatically. It keeps the frequency bands, payload format, packet timing
and range settings. Both devices should reload twice. A 15 kHz tone can still be audible.
Keep positions, volume and orientation fixed. Compare ten signals in each direction on the range
page, then repeat at the edge of the previous working distance. Compare single packets and
repeated transmissions separately. Record dropped packets and listen for changes in the initial
buzz, sustained whistle and clicks between bursts.

Offline tests run without microphone or speaker access.

```sh
node tests/test-quiet-band.js "$PWD"
node tests/test-ultrasound.js "$PWD"
node tests/test-longlink.js "$PWD" 8
# Optional paired comparison with the previous source tree
node tests/test-quiet-link.js "$PWD" /path/to/v23/roomnet 32
```

The spectrum test measures the waveform and estimates difference tones with a simple
quadratic speaker model. In that model the opening marker's buzz fell about 20 dB, with
2.2–3.9 dB reductions for the complete ggwave fixtures. These numbers describe one distortion
component. They do not measure perceived loudness, sound pressure or room range.
The paired test fixes noise and path gain for both versions, including intentionally weak links.

### Testing faster transfers on v23.1

1. Reload both pages twice. Check **Nearby → Settings and air log** for v23.12. Use **Ultrasound**,
   **Adaptive** range and **Adaptive** data bursts. Start with the devices still on a desk.
2. Send a short post and then a longer one. Look for C32, C64, C96 or C64 dual in the air log.
   Only very clean links use the last two options. The receipt is for a nearby hop.
   Confirm the message appeared on the other device. Swap directions.
3. Compare with **Off · ggwave only**. For private text, enable compression on the sender only
   if every intended reader has v23. The composer reports the actual sealed size.
4. On **Measure the range**, try Coherent 32, 64 and 96 one by one. Each sends 10 numbered
   146-byte test frames, equivalent to 100 sealed bytes per successful packet. Throughput
   includes pauses between attempts. Allow the full time shown. If no packet arrives, record
   0/10 manually. Test each direction because speakers and microphones differ.
5. Use **C32 only** for extra margin. Use ggwave only if the new modes cause problems.

Reproduce offline tests from the app directory.

```sh
node tests/test-bursts.js "$PWD"
node tests/test-compression.js "$PWD"
node tests/test-coherent.js "$PWD" 32
node tests/test-c96.js "$PWD" 32
node tests/test-range-coherent.js "$PWD"
BURSTS=1 node tests/test-delivery.js "$PWD" 20
BURSTS=1 SAMPLES=1 node tests/test-delivery.js "$PWD" 2
```

### 0b. Range test

1. Reload both devices twice and check that Nearby → Settings and air log shows v23.12.
2. Open **Nearby → Measure the range** on both devices and turn on the microphone there.
3. On the sender, choose **Ultrasound · ggwave** and **Full message piece**, then **Start sending**.
   Set the distance on the device you carry. Keep both pages visible. Wait for at least ten numbered signals per spot.
4. Where standard ggwave starts missing signals, repeat with **Ultrasound · 2 copies** and **Ultrasound · 4 copies**.
   Keep the same volume, positions and orientation. Count each group once. Ten full four-copy signals take about
   3 minutes and 10 seconds. Record 0 of 10 by hand if the receiver hears none at that spot.
5. Swap sender and receiver. Use **Copy results** to keep the table. Compare the last distance at which
   at least nine of ten arrive in both directions. Use **Ultrasound · fast burst** for a close-range speed check.
6. Back in the main app, choose **Ultrasound** and **Adaptive** on both devices. Send a short post in each direction.
   Check the receiving Feed and air log for a verified entry. Frames that leave no detectable marker are
   absent from the unreadable count. Use the numbered range test to measure those misses too.

The optional diagnostic recordings cover the Undertone bands. They do not capture a complete ggwave
signal. Use the numbered test and the air log for ggwave. Keep recordings private.

### 1. Link test
1. Both devices: **Turn on**, allow the microphone, speed **Automatic**, 20–50 cm apart, media volume at maximum.
   Open **Nearby → Settings and air log**: the Air log's first line should end with `capture: audio thread`.
2. Write a few posts on the laptop (make one long, 500+ characters). On the phone, Nearby should say
   "A phone nearby has messages this one lacks", then "Receiving a message … n of m pieces", and the posts
   appear in Feed.
3. Watch the "Speed:" line on the receiving phone and the `TX … (… B, chirp7, …)` lines on the sender. Expected:
   room, then near if the phones are close. Pieces: an entry goes out as its pieces; once the receiver has
   reported losses, spare pieces follow (`TX FRAG:…/5` with 5 ≥ the piece count). Any k pieces rebuild an entry
   of k pieces, so `RX FRAG … spare piece` fills whichever piece was lost. A request now says only how many pieces
   are missing (`RX WANT_FRAG …: needs 2 more pieces`) and is answered with new spares.
4. **What to report:** the highest speed that held, and both Air logs. `RX lost: fast frame of 50 B` followed by
   room speed is the ladder doing its job.
5. Nothing at all after a minute? Set the sender to **ultrasound** and post again; paste both Air logs.
6. Repeat phone → laptop, then at 1 m and 2 m, and with the phones not facing each other.
7. Reading the log: every RX line ends with the mode it came in, e.g. `[fast]`. `RX lost: … too many errors`
   means the signal arrived but too weak or smeared. `RX lost: … header unreadable` means it barely arrived.
   No RX line at all while the other side shows TX means the receiver did not hear the frame start: distance,
   volume, or it was sending at the same time. A request (`TX WANT…`) should be followed by the other side's
   answer with no TX in between on the asking side until about 7 s after the answer ends.

### 1b. Feed and People
1. Reply to a post, press **Dispute** on one, **Withdraw** one of your own: after the next exchange the other
   device shows the reply under its post, "Disputed by …", and the withdrawn text is gone there too.
2. Post with **1 hour**; an hour later both devices show it as expired (in the author's page).
3. Under **You → People** on the receiver, the sender is **unknown** (at most 30 entries kept). Press **Trust**: the limit
   becomes 3000 and "People I know" in Feed shows them. **Mute** hides them and stops carrying them.
4. Write `abcd1234#5` (use **Link** under a post to copy its reference) inside another post: it becomes a link.

### 2. Gossip catch-up
In a disposable laptop profile, select **You → Device storage → Delete posts**, then wait. The phone's next beacon refills the feed.

### 3. Carry test
A = laptop normal window (room 1), B = phone, C = laptop private window (room 2, opened later).
A posts → B receives ✓ → close A → carry B to room 2 → open C → C receives A's post, verified.

## Archived camera experiments

The v23.4.1 app removed the experiment screens. The following camera checks are historical and apply only to an older build.

<details>
<summary>Historical test procedures</summary>

## Objects (Objects tab)
A note is attached to a pair of things (default) or to one thing. Each thing is cut out of the picture. A pair
note is encrypted with a key rebuilt from how both things look; nothing readable is stored. A one-thing note is
open and matched by an 18-byte fingerprint. Either kind travels through the sound layer.

### P. Pair notes
1. Show thing 1 until it says **locked**, then thing 2: both pictures appear with **+** between them.
2. Leave **on the pair (encrypted)** selected, type, **Leave note** (about 1 s on a laptop, a few on a phone).
3. **Release**, then show the two things again, in either order: the note should appear with 🔓.
4. Show one of them with a different thing: nothing should open.
5. On the second device, after the note has arrived (the sound exchange keeps running while the camera is on):
   show the same two things.
   If it does not open, write down which things, the light, and the `fingerprint …` lines of both.

### A. Attach and find again
1. Stand one object in front of a plain wall or on a plain table, free space all around it, phone upright.
2. **Start camera**. Everything except the object should go dark and a blue box should surround it.
   If the wrong region is lit, note the object and the background: that is the result that matters most.
3. When it says **steady**, type a note and press **Attach**.
4. Look away, come back, change distance, turn the object a little: the note should appear with ✓.
5. Point at a different object: it should say no note matches (or "possibly", below 80 %).

### B. Second camera (the measurement that matters)
After the note has reached the other device through the sound page, look at the same object with it.
- ✓ and the note: recognised.
- "possibly", or nothing: find the note under **All object notes**, press **this is it** while the object is
  steady in view. That stores a second view; check that the first device still matches and the second now does.
Write down the two percentages and the two `fingerprint …` lines shown under the picture.

### C. Other room, other light
Carry the object to a different background and repeat step 4.

## Pen codes (Codes tab)

A pen code is a straight line with strokes along it: long through the line, long up, long down, or a short tick.
Four strokes make one group, groups are separated by a clear gap, two long strokes start the line and one ends it.
Short size: 5 characters in 8 groups (35 strokes). Long size: 8 characters in 12 groups (51 strokes).

### K1. Draw and check
1. Phone, Codes tab. Type a word of up to 5 letters (or press Random ID). The guide shows what to draw.
2. Copy it onto paper with a pen. Do not trace it; draw it freehand, the size of your hand or bigger.
3. Press **Check my drawing**, allow the camera, hold the paper so the line fills most of the picture.
4. Expect: groups on the guide turn green; the message says "Your drawing reads correctly ✓".
   Then deliberately change one stroke in one group: that group turns red and the message says it was
   repaired. Change a stroke in a second group: the code must be refused, never read as something else.
5. Note how long the drawing took and whether the guide's proportions were easy to follow.

### K2. Read it like a stranger
1. Press **Stop checking**. Point the camera at the drawing from different distances, turned, upside down, at a
   slant. Expect "Read ✓" and the word in large letters; it is listed under "Read before".
2. Try: ruled paper, a whiteboard marker, chalk on dark ground (light strokes on dark), pencil, a shadow across it.
3. Laptop: the same page has the Codes tab; laptop webcams are usually too blurry at close range, the phone is
   the real test.
4. Without a pen: "No pen at hand?" → "Read a drawing made here" draws the code as a shaky hand would and reads
   it (no camera involved).

What to report: for each surface and pen, whether it read and how quickly; any picture where it read the WRONG
text (that is the serious failure); the status line when it did not read.

## Scene layer (`/scene.html`)
Any plain rectangle is a 4×6 grid; a cell with anything on it is a 1.

### 4. Read and write
1. Put a sheet of white paper on a darker table (or a dark card on a light table). Whole sheet in view.
2. Phone: **Start camera**. A blue grid should lock onto the sheet within a second.
3. **Leave a mark**. Orange `+` cells: put a coin, pebble, key or cap there. Red `×`: clear it.
   Use objects that contrast with the sheet.
4. When every cell is green it says ✓ stored. Press nothing else.
5. Move the phone, tilt it, come back from the other side. It should read the same pointer.
6. Remove one object: it should say "no message here".

### 5. Two-camera agreement (the measurement that matters)
Read the same sheet with the phone and with the laptop webcam. Both must show the same occupied
cells and the same pointer. Note any cell they disagree on and what was in it.

### 6. Scene → sound hand-off
Phone reads a sheet pointing at the laptop's chain while not holding it (use **Forget all chains**
first). Sound page shows "scene pointer … you lack it". Bring the laptop into earshot: the phone logs
"peer holds what the scene pointer promised" and fetches that chain first.

## Camera limitations
- Objects: needs an object that differs from everything at the edge of the picture (a white mug in front of a
  white wall cannot be cut out); one object at a time, standing upright; two objects of the same shape and
  colours are the same object to it; thresholds (80 % match, 68 % possibly) come from synthetic pictures only.
- A rectangle holds a pointer (12-bit author prefix, 5-bit entry number, 5-bit checksum), never a message.
- Needs contrast twice: rectangle vs surface, objects vs rectangle. White objects on white paper are invisible.
- A rectangle rotated close to 45° in the frame may get its corners wrong; hold the phone roughly square to it.
</details>

## Known limits
- Browsers stop the microphone when the tab is hidden.
- The chirp speeds (far, steady, room) are verified in simulated rooms only, never through real speakers. What
  the simulation cannot show: how weak a given phone's speaker is above 19 kHz (some barely play it), the phone's
  own sound processing, and hands moving during a slow frame. The band filter removes audible sound from the
  signal; a speaker can still add a little of its own at full volume (nearly always above hearing for a single
  tone). Dogs and cats can hear 18–20 kHz.
- The air.js modes (silent, fast, turbo, wave 16/32/64), and the automatic speed ladder are
  verified in simulated rooms only. The wave gears are the least certain: they need clean
  phase from speaker to microphone, and hand movement, the phone's own sound processing or a distorting speaker
  can break them. The ladder then stays on fast or turbo.
- Withdrawing a post removes its text only on phones the withdrawal reaches. Changing the ID in beacons every
  15 minutes hides which phone is which, but the list of authors a phone carries can still give it away. The simulated rooms are in `tests/channel.js`; real rooms will differ.


## Private messages
1. Both devices: open **Messages** → **Add contact**. Follow the v23.7 contact pairing steps above. Compare both six-digit codes before confirming.
2. Send a private message from the laptop. The phone shows it in Messages with an unread badge. The Air log shows
   `FRAG` frames with no author name (sealed).
3. A third identity (a private window) should carry the sealed message but never show it.

## Jamming and band switching
1. Nearby shows three bands. Leave Band on **Automatic**.
2. Play loud noise or a tone near 17–18.5 kHz from another speaker for 10 seconds. The Strong band should turn
   **Jammed**, a red warning appears and "sending here" moves to Quiet.
3. Stop the noise: after a few seconds the band shows Clear again.
4. **Find a noise source** shows a number that rises as you walk towards the noise.
