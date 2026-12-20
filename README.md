<p align="center">💡 <strong><a href="https://github.com/sparkyniner/skiplight">Try Skiplight on GitHub ↗</a></strong> · Send messages by bouncing light off a wall.</p>

Made by **Sairaj Balaji** · [LinkedIn ↗](https://www.linkedin.com/in/sairaj-balaji-7295b2246/)

[![Can you send a text with just sound? Undertone sends “Meet at Gate 4” as encrypted sound. A nearby phone relays it without reading it. Mira’s phone opens the message.](docs/undertone.gif)](https://sparkyniner.github.io/undertone/)

# Undertone

**[Open Undertone ↗](https://sparkyniner.github.io/undertone/)** · [How it works](#try-the-relay-in-the-animation) · [Run locally](docs/TESTING.md#run-a-local-copy)

Send a text through the air using just a speaker and a microphone. Once the page loads, two nearby phones or laptops can exchange messages without Wi-Fi, mobile data or Bluetooth. No account, app install or extra hardware required.

## Try it with two devices

> **Give it a little time.** Pairing and message delivery can each take a minute or more, especially in a noisy room. Keep the devices close and both screens awake. Undertone retries automatically, so there’s no need to keep tapping Send.

<a href="https://sparkyniner.github.io/undertone/"><img align="right" width="128" height="128" src="docs/open-undertone.png" alt="Scan to open Undertone on a second device"></a>

1. [Open Undertone](https://sparkyniner.github.io/undertone/) on both devices, or scan the QR code with your phone. Each device can use its own connection.
2. Put them close together. Tap **Turn on** on each screen and allow microphone access. Use the built-in speakers and keep both pages open.
3. On both screens, choose **Messages → Add contact**. Compare the six digits in person. Tap **Yes, same code** on both only if the digits match.
4. Try switching off networking. Send **Meet at Gate 4** and check the other screen for the message. Send a reply.

The pairing bar shows four steps. The percentage under a message tracks the sound your device is playing. **Sent by sound** means playback finished. **Nearby device confirmed** means one nearby device acknowledged the message. That device may be a relay.

If the microphone prompt doesn’t appear, open the link directly in Safari or Chrome and check the site's microphone permission. On Android, also check that microphone access is on and that your browser has permission to use it. If startup times out after 20 seconds, tap **Turn on** to retry.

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

Your browser stores your identity, contacts and message history. Clearing site data can erase them. Public posts are visible to others. The public demo has no diagnostic upload endpoint.

## For developers

The [app](app/) includes the modem, browser interface and [test suites](app/tests/). The [testing guide](docs/TESTING.md) covers local setup, device trials and simulations.

## License

Undertone’s original code is available under the [MIT License](LICENSE). Bundled libraries retain their own licenses, listed in the [third-party notices](docs/THIRD_PARTY.md).
