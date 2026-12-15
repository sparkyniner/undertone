![Can you send a text with just sound? Undertone sends “Meet at Gate 4” as encrypted sound. A nearby phone relays it without reading it. Mira’s phone opens the message.](docs/undertone.gif)

# Undertone

**Send a text through the air with a speaker and a microphone.** Open Undertone on two phones or laptops, let the pages load, then switch off Wi-Fi, mobile data and Bluetooth. You can still send a message across the room.

Undertone runs in the browser. It needs no account, app install or extra hardware. A third device running Undertone can carry an encrypted message between people who are too far apart to hear each other.

## Try it with two devices

Start with a laptop and a phone on the same trusted Wi-Fi network. The laptop needs Node.js and OpenSSL. On macOS or Linux, run these commands in a terminal.

```sh
git clone https://github.com/sparkyniner/undertone.git
cd undertone
./make-cert.sh
node server.js 8090 8453
```

1. Open [localhost:8090](http://localhost:8090) on the laptop. On the phone, open the **HTTPS address** printed by the server, on port `8453`.
2. Put the devices close together. Tap **Turn on** and allow microphone access on both. Use the built-in speakers and keep both pages visible.
3. Open **Messages → Add contact** on both devices. Compare all six digits in person. Tap **Yes, same code** on both screens only if the digits match.
4. With both pages still open, switch off networking. Send **Meet at Gate 4** to the new contact. Check the other screen and send a reply.

The server delivers the web app. The messages travel by sound. The setup script creates a self-signed certificate for local testing. Some browsers require a trusted HTTPS certificate for the microphone or offline reloads. If access is blocked, use a certificate your devices trust. Rerun the script if your laptop’s network address changes.

## Try the relay in the animation

Keep the two contacts you just paired. Load Undertone on a third device, tap **Turn on** and allow microphone access. The relay needs no contact, pairing code or copy of the conversation key.

1. Move the recipient out of earshot. Send a new short message with the relay next to the sender.
2. Give the relay time to pick up the encrypted packet. On the relay, look for the sealed message count to increase under **You → Device storage**.
3. Carry the relay to the recipient with Undertone still active. The text should appear in the recipient’s conversation. The relay only holds the encrypted packet.

A nearby device can acknowledge a packet before it reaches the recipient. Check the recipient’s screen to confirm delivery. The animation speeds up the exchange.

## Explore Undertone

| In the app | What it does |
| --- | --- |
| **Feed** | Share signed public posts that nearby devices can read and pass along. |
| **Messages** | Send encrypted messages to a contact or group. |
| **Music messages** | Embed an encrypted message in a song you choose. Share the WAV or play it for a nearby microphone. Music messages don’t relay automatically. |
| **Nearby → Ringtone mode** | Use an audible melody when both devices have trouble with ultrasound. |
| **Nearby → Measure the range** | Count how many test signals arrive at different distances. |

## What to expect

Undertone is experimental. Short messages work best. Speakers, microphone filtering, background noise and distance all affect speed and range. Some people can hear the high-frequency signals. A relay has to come within range before a message expires.

Your browser stores your identity, contacts and message history. Clearing site data can erase them. Public posts are visible to others. Diagnostic uploads are off by default. If you enable them, failed signal samples from the modem’s frequency band go to the computer serving the page.

## Test locally

These checks run in Node.js without a microphone or a second device.

```sh
node tests/test-core.js "$PWD"
node tests/test-seal.js "$PWD"
node tests/test-pair-guards.js "$PWD"
node tests/test-parcel.js "$PWD"
```

See [Testing Undertone](TESTING.md) for device trials, simulated links and benchmarks. [Third-party notices](THIRD_PARTY.md) cover the bundled libraries.
