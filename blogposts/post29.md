# Finding the Signal: A Remote Desktop Debugging Story

The setup is a home Mac reaching an office Linux desktop over a WireGuard-based mesh VPN, using GNOME's remote desktop stack over RDP. By the end it worked well. In between I confidently identified the cause of the problem at least six times and was wrong every time, and the final answer turned out to be a network cable.

Getting the session working at all was its own story, told in [**Before the Signal: Getting a Remote Desktop Session Working**](posts/post31.html) — a locked desktop, an RDP redirect, and duplicate sessions. This part begins once the session worked and was merely slow. It took a week, and almost none of that went on configuration. It went on diagnosis, and most of my diagnoses were wrong.

This is a record of that search, because the wrong turns were more instructive than the fix. Several were wrong in ways that generalize: inspecting the wrong process, trusting an initialization log, confirming a hypothesis with a tool that cannot report on it, drawing a valid inference from an irrelevant measurement, and writing a premature conclusion into a document where it then shaped everything that followed.

Specifics are tied to GNOME's remote desktop stack, FreeRDP, and Linux Wi-Fi drivers. The diagnostic failure modes are not.

> **The short version:** a long search for the cause of the lag eventually led to the office workstation’s Wi-Fi transmit counters.

**Updated 24 December 2026:** the Ethernet cable was installed, and the prediction at the end of this post was tested against measurements. It held. The verification, including what the cable did *not* change, is in [The cable went in](#the-cable-went-in) at the end.

### A map of the investigation

1. **Get a session:** distinguish Desktop Sharing from Remote Login, then follow the redirect and authentication evidence.
2. **Investigate the lag:** separate the process that serves login from the one that encodes the desktop.
3. **Find the failing link:** look beyond clean ping results to wireless transmit failures and the effect of loss on a continuous stream.
4. **Choose remedies:** use smaller frames and resilient terminal access while addressing the physical link.


The diagrams below summarize the path and the handover; the detailed logs and measurements remain in the sections where they mattered.

## Chasing the encoder: four wrong answers and how each was tested

With the session usable, the remaining complaint was responsiveness: lagging input, smeared scrolling, and broken-pipe disconnects at intervals from 3.6 to 76 minutes, one of which the server never logged at all.

I went looking in the encoder and found four answers. All four were wrong, and the way each was tested is the interesting part.

### Wrong answer 1: the codec is NSCodec, not H.264

The client log was full of warnings from the NSCodec NEON path, which looked like proof the session had negotiated a soft, CPU-bound codec.

**Why it was wrong:** FreeRDP initializes every codec at connect, whichever is subsequently negotiated. These messages appear regardless. **An initialization message is not evidence about the active code path** — a mistake I would not have made about my own code and made immediately about someone else's.

### Wrong answer 2: openh264 is missing

H.264 appeared not to engage, and the library GNOME's stack supposedly needs was absent.

**How it was tested, and why the test was better than the hypothesis.** A FreeRDP build stores its entire configuration in the shared library as one long string, so you can read what is actually running rather than what the packaging claims:

```bash
strings /usr/lib/x86_64-linux-gnu/libfreerdp3.so.3 | grep -oE 'WITH_[A-Z0-9_]+=[A-Z]+'
```

| Flag | Value | What it means here |
| --- | --- | --- |
| `WITH_OPENH264` | OFF | **openh264 was never the answer** — not compiled in at all |
| `WITH_VAAPI_H264_ENCODING` | ON | The path actually carrying H.264 |
| `WITH_GFX_H264` | OFF | FreeRDP's own H.264, unused here |
| `WITH_RDPEUDP` | OFF | The UDP transport, relevant much later |
| `WITH_SERVER` | ON | Server support is built |

The desktop server encodes through **VA-API**, not FreeRDP's codec. The genuinely necessary piece was the Intel VA-API driver for the machine's integrated graphics, which was indeed missing and did need installing — necessary, but as it turned out not sufficient, and openh264 was never part of the story.

### How the GPU driver was actually verified

This is the part worth spelling out, because the obvious check and the correct check are different tools, and one of them lies to you over SSH.

**After installing the driver, at the desk**, `vainfo` reports the available entrypoints. The line that matters is the encode entrypoint for H.264:

```
VAProfileH264Main      : VAEntrypointEncSliceLP
VAProfileH264High      : VAEntrypointEncSliceLP
VAProfileH264ConstrainedBaseline : VAEntrypointEncSliceLP
```

`VAEntrypointEncSliceLP` is hardware encode. Before the driver install there was no H.264 entrypoint of any kind, so the server could not have used it. (If the open driver shows no encode entrypoint, the non-free variant is the next thing to try.)

**But `vainfo` cannot be used to check this over SSH.** Access to the render node is granted by a *seat-based ACL*, so an SSH session — which has no seat — gets a device-open failure whether or not the driver works:

```
Failed to open the given device!
```

I briefly took that failure as confirmation of wrong answer 3 below. It confirms nothing; it is what a seatless session always sees.

**And the journal check that gets recommended does not work either.** Documentation and my own earlier notes said to connect with H.264 requested and look for a hardware-acceleration line in the server journal. That line **never appears** at the default log level, across three days of sessions including ones where hardware encode was demonstrably active. Absence of the line means nothing at all.

So three plausible verification methods — `vainfo` over SSH, the journal line, and the codec warnings from wrong answer 1 — are each either silent or actively misleading. That is how a working subsystem stayed "broken" for three days.

### Wrong answer 3: the service account cannot open the GPU

This one was carefully reasoned and still wrong. The remote desktop system service runs as a dedicated account whose only group is its own, while the render node is owned `root:render` with an ACL granting the human user and the greeter — but not the service account. A clean permissions gap:

```bash
getfacl /dev/dri/renderD128     # ACL: human user and greeter, not the service account
id gnome-remote-desktop         # only its own group
sudo usermod -aG render gnome-remote-desktop
sudo systemctl restart gnome-remote-desktop
```

The change landed and the daemon carried the new group id. It was almost certainly irrelevant, for the reason in the next section.

### Wrong answer 4: VA-API needs multiples of 16

The daemon binary carries assertions that encode surface width and height are each divisible by 16. The window sizes I had been using fail that test; 1920x992 passes. A tidy explanation for why hardware encode had been unavailable, and I wrote that it predicted the evidence.

### The root error: there are two daemons, and only one encodes

All four answers shared one cause, and it is the most useful thing I learned all week.

| Process | Runs as | What it does |
| --- | --- | --- |
| `--system` | dedicated service account | Serves the GDM login screen, sends the redirect. **This is what `systemctl` and `journalctl -u` act on** |
| `--handover` | the logged-in human user | Serves the desktop after the redirect. **This is the one that encodes frames** |

Every check behind all four wrong answers was aimed at the system daemon, which never encodes a frame of a user's desktop. Its journal and its file descriptors are silent on the question I was asking.

The reliable check targets the handover daemon, and needs no privilege, because that process runs as you:

```bash
ls -l /proc/$(pgrep -u "$USER" -f 'gnome-remote-desktop-daemon --handover')/fd | grep dri
```

Ten open handles on the render node showed that the handover process had GPU-device access. Together with the earlier H.264 capability and session evidence, this supported the hardware-encoding diagnosis for the observed session. Open handles alone do not identify which codec is actively encoding, and the evidence does not establish that hardware H.264 was active in every earlier session.

That reframes everything above. The `render` group change was harmless but beside the point: the process touching the GPU runs as the human user, who already had access through the ACL. The multiples-of-16 claim remains **unproven** — encode was confirmed only after switching to a conforming size, and I never took a reading at a non-conforming one. I recorded it as a sensible precaution rather than banking the win, which is the honest way to leave a hypothesis that merely survived rather than passed.

**The transferable rule:** before concluding anything about a subsystem, confirm the process you are inspecting is the one performing the operation. A service name that `systemctl` recognizes is not proof that the unit does the work.

## The network, measured properly and still misread

With the encoder exonerated, attention moved to the link. Early jitter over a direct path was poor but not catastrophic: 24 ms baseline, 76.7 ms average, 350 ms peak, a quarter of samples over 100 ms.

I then broke the path into segments, and made the most consequential mistake of the week.

| Segment | Loss | Avg | Max | Jitter |
| --- | --- | --- | --- | --- |
| Office desktop to internet | 0% | 5.4 ms | 6.6 ms | 0.5 ms |
| Mac to internet | 0% | 31.1 ms | 95.3 ms | 22.8 ms |
| Mac to its local gateway | 0% | 8.6 ms | 41.5 ms | 12.4 ms |
| Mac to office through the tunnel | 0% | 54.2 ms | 208.5 ms | 51.3 ms |

The first row looks decisive. I concluded the office end was beyond suspicion, wrote *"nothing on that side needs tuning"* into a shared handoff document as settled fact, and spent days investigating the home end.

Two findings there were genuinely useful.

**The Wi-Fi repeater is not the villain.** The obvious home-end suspect was a repeater between the Mac and the building network, so I bypassed it and associated with the building access point directly:

| | Via repeater | Direct to building AP |
| --- | --- | --- |
| Band | 5 GHz, 80 MHz | 2.4 GHz, 20 MHz |
| Signal | −39 dBm | −70 dBm |
| Transmit rate | 866 Mbit/s | 51 Mbit/s |
| Average RTT | 54–72 ms | 740 ms |
| Worst RTT | 250 ms | 2601 ms |

A repeater does halve available airtime, a real cost — overwhelmingly outweighed here by 30 dB of signal and a seventeenfold transmit rate. The intuition that a repeater must be the weak link is often right and was wrong here, and testing it took a minute.

**UDP was not being throttled.** A building network quietly deprioritising UDP would have explained much. Twenty DNS queries over UDP against twenty over TCP: zero failures each, 28 ms versus 26 ms.

**BBR did not help.** The server's TCP used CUBIC, which collapses its send window on every loss; BBR copes better with random loss and was already in the kernel. Switching it raised the send window from 3 packets to 18 and the session was measurably different — but felt no better, with roughly 7% of data still being retransmitted. Reverted.

> **Investigation checkpoint:** the session was now usable and the encoder investigation had shifted attention to the network. The next mistake was not collecting a bad number; it was asking that number to answer a different question.

## The bandwidth fallacy

The most instructive error was not a misread log. It was a correct measurement supporting an invalid inference.

The stream measured **0.51 Mbit/s on an 866 Mbit/s link** — 0.06% of capacity. I concluded bandwidth was not the constraint, and therefore that reducing quality could not help. The arithmetic is right; the conclusion does not follow.

Utilization is the wrong model when the failure mode is loss rather than saturation. A frame is split across packets and reassembled; over TCP, one lost segment blocks every byte behind it until retransmitted. **Halving the frame size halves the number of packets each frame must survive.** Headroom is irrelevant.

From the degraded link, same radio, same moment:

| Ping payload | Loss | Avg RTT | Max RTT |
| --- | --- | --- | --- |
| 64 bytes | 20% | 223 ms | 1172 ms |
| 1200 bytes | 50% | 221 ms | 1285 ms |
| 1272 bytes | 30% | 50 ms | 112 ms |

I argued against reducing resolution. It was reduced anyway, and the session went from unusable to workable immediately:

| Resolution | Pixels | Outcome |
| --- | --- | --- |
| 1920 x 992 | 1.91 M | Full quality, healthy link |
| 1280 x 720 | 0.92 M | Workable during degradation |
| 1024 x 576 | 0.59 M | Settled on; text still comfortably readable |
| 800 x 448 | 0.36 M | No faster, noticeably softer. Not worth it |

The floor is itself evidence: once frames are small enough to fit the loss-free gaps, shrinking further buys nothing.

## Where the evidence actually was

Late on, reading kernel log output for an unrelated reason, I noticed the interface name on a firewall line. **The office desktop was on Wi-Fi.** I had been treating that end as wired and proven-good on the strength of one ten-packet ping.

```bash
iw dev <iface> station dump
```

| Counter | Value |
| --- | --- |
| TX packets | 6,406,670 |
| TX retries | 8,353,917 |
| TX failed | 352,057 |
| Signal | −67 dBm |
| TX bitrate | 68.8 Mbit/s, **1 spatial stream** |
| RX bitrate | 288.2 Mbit/s, **2 spatial streams** |

More retries than packets sent, and **5.5% of transmitted frames abandoned outright** after retries were exhausted. An independent measurement as a 60-second delta rather than a lifetime total put it at **6.3%** — more trustworthy, and worse.

The asymmetry in the last two rows is the mechanism. The machine *receives* on two spatial streams at 288 Mbit/s and *transmits* on one at 68.8. Rate control had backed the transmit path down under sustained failure and left receive untouched. Transmit carries the screen. Keystrokes arrived fine; the frames coming back were shredded.

An Ethernet port sat beside it reporting `NO-CARRIER` — present, configured, no cable in it.

```mermaid
flowchart LR
    A[Home Mac] -->|keystrokes: small, survive fine| B[Home repeater]
    B --> C[Internet]
    C --> D[Office AP]
    D --> E[Office desktop Wi-Fi]
    E -->|6.3% of TX frames abandoned| F[Screen frames back to Mac]
    G[Ethernet port: no cable] -.->|unused| E
```

## Why ping never showed it

Four properties of ICMP echo made it the wrong instrument:

1. **Packet size.** A default ping is 64 bytes and fits one frame at any rate. I had separately swept payloads to 1272 bytes with the don't-fragment bit set and found nothing, which looked like clearing the path. Size alone was not the variable; **packets per frame** was.
2. **Direction.** Pinging *from* the office machine exercises its receive path for the replies. Its transmit path — the failing one — carried a trickle.
3. **Duration.** Ten packets over a few seconds samples one moment on a link varying by an order of magnitude within minutes.
4. **Protocol.** ICMP does not suffer head-of-line blocking. TCP does.

Continuous monitoring showed what snapshots missed. Over 45 minutes at one sample per second, average RTT moved between 49 ms and 288 ms, and **every five-minute window contained a spike above one second**, worst case 3.9 seconds. No trend to find: the link was not degrading, it was constantly and randomly awful, and short tests kept landing in the gaps.

One asymmetry I never resolved: pings to the internet lost nothing while pings through the tunnel lost around 10%, over the same radio. Mesh VPNs handle ICMP in userspace and may deprioritise it under load, so that figure probably overstates what the data stream saw. Recorded as unresolved rather than built upon.

The counters changed the direction of the investigation: they pointed to loss on the workstation’s transmit side, where the desktop frames originate. The next question was whether the transport could tolerate that loss more gracefully.

## Why the protocol could not degrade gracefully

If the problem is loss and the payload is video, the instinct is to stop demanding perfect delivery. RDP does define a UDP transport with reliable and lossy variants, so this is not a fantasy. Three independent blockers, all verified in source:

**The server explicitly disables multitransport.** One line in session setup sets the FreeRDP flag false, with no comment giving a reason, in a block where every setting is stated explicitly. It is the only mention of multitransport in the codebase and is never revisited.

I checked whether it might be overridden later, because the H.264 flags in the same block are *also* set false while H.264 demonstrably works — they are reset in the graphics channel's capability-advertise handler, long after connection. That pattern cannot apply here: multitransport is negotiated much earlier, during connection bootstrapping, so it must be decided at the initialization block itself.

**FreeRDP implements only the reliable variant.** Its source states that only the reliable transport is implemented, remarking that "nobody does lossy UDP", and the client logs a refusal when offered the lossy mode. Reliable UDP still retransmits and delivers in order, so a lost packet still holds up everything behind it. It can recover faster than Linux TCP — no 200 ms minimum timeout, no exponential back-off — so it might shorten the one-second stalls, but would not eliminate them.

**The installed library predates server-side UDP entirely.** Here I made, and had to correct, a careless error: I recorded the server's FreeRDP version by reading it from my Mac's build and assuming parity. The office machine was two minor versions behind, and server-side UDP first appears between them. The installed library has none of the relevant source files; its server role sends the request and ignores the answer. **It could not do server-side UDP even rebuilt with the flag on.**

That error matters more than it sounds: the next step on the list was a multi-hour rebuild that could not have worked. **The version check belongs before the feasibility analysis, not after.**

The honest conclusion is that lossy delivery is not a feature waiting to be switched on. Enabling it would mean rebuilding FreeRDP, rebuilding the desktop server against a newer library than the system one, and writing the tunnel lifecycle management the server application does not have — perhaps 100 to 200 lines to do properly with pacing, plus everything around it. A genuine upstream contribution, not a configuration change. And in proportion: it would make abnormal loss tolerable rather than fix it.

## What actually worked

**Lower resolution** made the largest immediate difference, for the packets-per-frame reason above.

**Terminal work moved off the remote desktop onto SSH**, which helped enormously — and the reason matters, because my first explanation was wrong. SSH is *not* taking a different route: same tunnel, and the port is firewalled to the VPN interface by design. The difference is **traffic shape**. A keystroke is roughly 100 bytes then idle, so a lost packet costs one character's hiccup. A desktop stream is continuous, so at 10–50% loss something is always in retransmission and TCP holds every later frame behind the missing one. Same loss, same path, completely different experience.

A caveat on measuring that: a one-shot `ssh host 'true'` took 508 ms, which is handshake, key exchange and authentication — not typing latency. An established session echoes far faster.

**A persistent terminal multiplexer** closed the remaining gap, since a dropped SSH connection kills whatever runs under it. GNU `screen` was already installed, so a detached session cost nothing and made disconnects free.

**Mosh** was the largest single improvement to terminal work, and is designed for exactly this failure mode: UDP transport, synchronizing screen *state* rather than replaying a byte stream, and predicting and echoing keystrokes locally instead of waiting for a round trip. On a link losing 6% of frames, locally echoed typing feels instant where SSH feels broken.

**An Ethernet cable** is the actual repair, and the only one of these that also helps the remote desktop, which mosh cannot touch.

One candidate was rejected on safety rather than performance. A low-latency game-streaming server could capture the headless session, but its input devices are kernel virtual devices that attach to `seat0` — the *physical* login screen. The headless session has no seat and would receive no input, while anything typed, passwords included, could land on the office machine's console in full view of the room.

## A portability bug in my own tooling produced a phantom symptom

Worth recording separately. I wrote a cleanup step that counted running clients with `pgrep -cf`, which is not supported on macOS. It failed silently, the script took the wrong branch, and two clients ended up connected to the same desktop simultaneously — which looks exactly like the lag I was chasing. I spent a while measuring a problem my own diagnostic script had created.

When a helper script is itself the instrument, test it on the platform it will run on.

## What the evidence supports

There were several separate obstacles to getting a usable session, including the sharing mode and client redirect handling. For the remaining responsiveness problem, the strongest evidence pointed to the office wireless transmit path rather than the encoder or available bandwidth. One radio was failing 6.3% of its transmissions, in the direction carrying the image, with an empty Ethernet port beside it.

Four failure modes recurred, and they are the transferable part:

**I inspected the wrong process.** Four consecutive encoder diagnoses were wrong for one reason: the thing I measured was not the thing doing the work.

**I used tools that cannot report on what I was asking.** `vainfo` over SSH fails for everyone, driver or no driver. The journal line I was watching for never appears at default verbosity. Codec warnings fire at initialization regardless of negotiation. Three verification methods, none of them capable of answering the question, all treated as answers.

**I treated a clean measurement as a relevant one.** The ping from the office machine was accurate and nearly irrelevant: wrong packet size, wrong direction, wrong duration, wrong protocol. A passing test narrows the search only if it covers what it is taken to eliminate.

**I wrote conclusions down too early.** "Nothing on that side needs tuning" went into a shared document as settled fact, in a table, days before it was overturned. Written-down conclusions are load-bearing — read by others, and by yourself later, as no longer worth questioning. Recording the *measurement and its scope* (ten ICMP packets, outbound, one moment) would have invited the re-test that was needed. Recording the *verdict* prevented it.

Interface error counters cost nothing to read and appear in no latency test. On a link that someone says feels slow while every latency test passes, they are now the first thing I look at rather than the last.


## The cable went in

**24 December 2026.** The cable was installed this morning. This post ended by predicting that it was the actual repair. A prediction left unverified is just another conclusion written down early, which is one of the failure modes catalogued above, so this section records what the measurements say.

The workstation now reaches the network through a USB gigabit adapter; the built-in port stayed dead, which is why an adapter was needed. The link is up at 1000 Mb/s and the default route goes over it. The radio is still associated but carries almost nothing.

### What changed

| Measurement | Wi-Fi | Ethernet |
| --- | --- | --- |
| TX frames abandoned, 60-second delta | 6.3% | 0 |
| Interface TX errors / dropped / carrier | 352,057 failed | 0 across 94,246 packets |
| Loss through the tunnel, 64-byte payload | 20% | 0% |
| Loss through the tunnel, 1200-byte payload | 50% | 0% |
| Average RTT through the tunnel | 54.2 ms | 38.3 ms |
| Median RTT | not recorded | 22.4 ms |
| Worst spike | 3900 ms | 674 ms |
| Five-minute windows containing a spike over 1 s | every one | none |
| Samples over 100 ms | about 25% | 4.1% |

Measured over 739 samples at one per second, with no other traffic generated on the path.

### Under real load

Interface counters across 55 seconds of a live remote desktop session, with windows being dragged to force frame generation:

| Counter | Value |
| --- | --- |
| Transmit volume | 1.31 Mbit/s |
| TX errors | 0 |
| TX dropped | 0 |
| TX carrier errors | 0 |

This is the measurement the wireless link failed. Zero, under the same kind of sustained load that had driven rate control into collapse.

**The radio recovered on its own.** With the traffic moved off it, the wireless interface climbed back to two spatial streams at 137.6 Mbit/s with no transmit failures, from one stream at 68.8 Mbit/s. That supports the mechanism proposed earlier: rate control had backed the transmit path down under sustained failure, and it came back up once the failure stopped. The asymmetry was a symptom, not a configuration.

### What the cable did not change

**Baseline latency.** Average RTT moved only modestly, and could not have moved much: it is dominated by the path between the two sites, not by the last few metres at the far end. What the cable removed was loss and the tail.

**Available bandwidth.** Aggregate throughput through the tunnel measures around 11 Mbit/s, set by the upstream link and the tunnel rather than by the local network. That is still several times what the desktop stream actually consumes, which supports rather than undermines the earlier conclusion that bandwidth was never the constraint.

**The spikes are smaller, not gone.** The worst sample in twelve minutes was 674 ms. Six times better than 3.9 seconds, and below the point where a session feels broken, but not a flat line.

One mitigation listed above is now unnecessary. Lower resolution was the largest immediate improvement; the session now runs at full resolution with no perceptible lag.

### A measurement trap, in a new costume

The first long latency run after the change reported an average of 148 ms with a spike over one second in every five-minute window — the exact signature of the unfixed fault. It was wrong. A bulk transfer and four parallel streams were running across the same path at the time, saturating an 11 Mbit/s link and manufacturing the queueing by hand.

That is the same error this post already catalogues, wearing different clothes: a measurement that is accurate and irrelevant. Previously the ping was too small, too short and pointed the wrong way. This time the instrument was competing with the thing it measured. Re-run with the path quiet, the result inverted.

The rule worth keeping: when the link under test is also the link carrying your test, the load you generate is part of the experiment.
