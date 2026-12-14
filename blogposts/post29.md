# A Week of Wrong Diagnoses: Debugging Remote Desktop Access from a Black Screen to a 6% Radio Failure Rate

Setting up remote access to a Linux workstation sounds like an afternoon's work. Install the VPN, enable the desktop sharing service, connect, done. It took me a week, and almost none of that time went on configuration. It went on diagnosis, and most of my diagnoses were wrong.

The setup is a home Mac reaching an office Linux desktop over a WireGuard-based mesh VPN, using GNOME's Remote Login (the variant that hands you a fresh GDM login screen rather than mirroring an existing desktop) over RDP. By the end it worked well. In between, I confidently identified the cause of the problem at least five times and was wrong every time, and the final answer turned out to be a network cable.

This post is a record of the whole arc, because the wrong turns were more instructive than the fix. Several of them were wrong in ways that generalize: inspecting the wrong process, trusting an initialization log, drawing a valid inference from an irrelevant measurement, and writing a premature conclusion into a document where it then shaped everything afterwards.

Specifics below are tied to GNOME's remote desktop stack, FreeRDP, and Linux Wi-Fi drivers. The diagnostic failure modes are not.

## Part 1: The black screen

The first connection attempt got further than a clean failure would have. The TLS certificate was accepted, the password was accepted, and then the client showed a black screen and the session dropped.

Two plausible explanations presented themselves, and I could not distinguish them from the client side: either a known incompatibility between the Mac RDP client I was using and GNOME's server, or a session starting under Wayland and failing to render. Guessing between them was pointless, so the first real step was getting SSH access to read the server's journal.

The journal settled it in one pass. The sequence over two seconds was:

1. The system daemon accepted the Remote Login credentials.
2. GDM started a fresh headless login screen, logging that it had no seat assigned.
3. That session's own handover daemon started and reported its RDP server up.
4. The system daemon sent the client an **RDP server redirection** pointing at the new session.
5. The client reconnected.
6. The handover daemon **rejected the second authentication**: NTLM Message Integrity Check verification failed, `SEC_E_MESSAGE_ALTERED`.

So nothing on the server was broken. The Mac client could not re-authenticate across a GNOME Remote Login redirect — it mangled the NTLM MIC on the second connection.

The fix followed directly from asking what the server itself uses. GNOME's remote desktop stack does not implement RDP; it links **FreeRDP**. A FreeRDP client therefore handles the server's own redirect by construction. Installing it and connecting reached the Ubuntu login screen on the first attempt, and I uninstalled the other client.

**The lesson I would keep:** when a server redirects you somewhere and the client fails after the hop, suspect the client's handling of the hop rather than the destination. And when a server is built on a client library you can also run, running it removes a whole class of compatibility question for free.

## The redirect carries no address, which cost me a wrong edit

Something about step 4 bothered me: the office machine's hostname does not resolve from my Mac, so what was the client reconnecting *to*? I assumed the redirect carried a hostname and that resolution was silently working, and I added a mapping to the Mac's `/etc/hosts` to be safe.

A TRACE-level client run showed that was wrong. The redirection PDU's flags were:

```
LB_LOAD_BALANCE_INFO | LB_USERNAME | LB_PASSWORD |
LB_PASSWORD_IS_PK_ENCRYPTED | LB_REDIRECTION_GUID |
LB_TARGET_CERTIFICATE          (0x0001C016)
```

None of `LB_TARGET_NET_ADDRESS`, `LB_TARGET_FQDN` or `LB_TARGET_NETBIOS_NAME` is set. **No address is sent at all.** The client reconnects to the same host and port it was already talking to, carrying a load-balance cookie that routes it to the new session server-side. The hostname never needs to resolve.

The `/etc/hosts` line was harmless, but it was a change made to support an assumption I had not tested, on a machine where I would later forget it existed. Reading the protocol trace took five minutes and would have prevented it.

## "Session Already Running", and two sessions that look identical

With the client fixed, remote login still refused: GNOME reported **Session Already Running**. Remote Login hands out a fresh GDM session, and it will not do that while a local session for the same user is still logged in. The workaround is unglamorous and complete: log out before leaving the machine. Locking the screen is not enough.

Clearing up afterwards exposed a trap worth flagging, because getting it wrong would have been disruptive. Listing sessions showed two `gdm-greeter` entries that look interchangeable and are not:

| Session | Seat | Remote | What it is |
| --- | --- | --- | --- |
| `c6` | `seat0`, `tty1` | no | **The physical login screen.** Leave it alone |
| `c2` | none | yes | Orphan from a failed remote login. Safe to clear |

Terminating the wrong one logs out the physical console of a machine in another building. The distinguishing field is the seat: the headless remote login screen has none, which is exactly what the journal said when it started.

Two smaller findings from the same cleanup:

- **Logging out the desktop session properly** dropped memory in use from 8.4 GiB to 3.2 GiB. A locked session is a fully resident one.
- **Reconnecting does not start a fresh desktop.** I had assumed a dropped RDP connection would cost me my open windows. It does not; GNOME keeps the session alive across disconnects, and one survived fourteen hours of repeated drops with its windows intact. Worth knowing before you start avoiding reconnects.

## Part 2: Making it readable

The first working sessions were sharp but unreadable, with text far too small. The cause was a resolution request of 2560x1440 being downscaled by `/smart-sizing` onto a 1920x1080 monitor. Matching the requested size to the actual panel fixed it.

Then the opposite problem: the window's bottom edge was cut off and could not be dragged back. The mistake there was requesting the *panel* size rather than the *usable* size.

| Display | Panel | Usable after menu bar and Dock |
| --- | --- | --- |
| Built-in Retina | 1512 x 982 | 1512 x 949 |
| External monitor | 1920 x 1080 | 1920 x 1005 |

A 1920x1080 request is clipped at the bottom on both. Worse, without `/smart-sizing` the window cannot be resized to recover the lost strip, so the controls at the bottom of the remote screen are simply unreachable.

One option looked like the answer and was not. `/dynamic-resolution` asks the server to resize to match the window, which is exactly right — but **GDM's greeter ignores it**, so the login screen still appears at a fixed size. It only takes effect once logged in.

I also lost time on two client options that do not do what their names suggest. `+glyph-cache` is **not a valid FreeRDP 3 option** and makes the client refuse to start outright. `+async-update` is accepted and then overridden, with the client logging that it was requested but forced off — a known upstream issue. Neither is worth pursuing.

## Part 3: Chasing the encoder, and four wrong answers

With the session usable, the remaining complaint was responsiveness: input lagged, scrolling smeared, and the connection dropped with a broken pipe at intervals from 3.6 minutes to 76 minutes apart, one of which the server never logged at all.

I went looking in the encoder. I found four answers, and all four were wrong.

**Wrong answer 1: the codec is NSCodec, not H.264.** The client log was full of warnings from the NSCodec NEON path, which looked like proof the session had negotiated a soft, CPU-bound codec. It is not proof of anything. FreeRDP initializes every codec at connect, whichever one is subsequently negotiated. **An initialization message says nothing about the active code path.**

**Wrong answer 2: openh264 is missing.** H.264 appeared not to engage, and the library GNOME's stack supposedly needs was absent. Two things were wrong with this. The installed FreeRDP is built with `WITH_OPENH264=OFF`, so that library is irrelevant on this machine; and the stack encodes through **VA-API**, not FreeRDP's own codec. The genuinely necessary piece was the Intel VA-API driver, which was indeed missing and did need installing — but it was necessary, not sufficient, and openh264 was never part of the story.

**Wrong answer 3: the service account cannot open the GPU.** This one was carefully reasoned and still wrong. The remote desktop service runs as a dedicated system user whose only group is its own, while the render node is owned `root:render` with an ACL granting the human user and the greeter but not the service account. A clean, satisfying permissions gap — so I had the service account added to the `render` group.

**Wrong answer 4: VA-API needs multiples of 16.** The daemon binary carries assertions that encode surface width and height are each divisible by 16. The window sizes I had been using failed that test and 1920x992 passes, which gave me a tidy explanation for why hardware encode had been unavailable. I wrote that it predicted the evidence.

All four shared one root error, and it is the most useful thing I learned all week.

### There are two daemons, and only one of them encodes

GNOME's remote desktop stack runs **two separate processes**:

| Process | Runs as | What it does |
| --- | --- | --- |
| `--system` | dedicated service account | Serves the GDM login screen and sends the redirect. **This is what `systemctl` and `journalctl -u` act on** |
| `--handover` | the logged-in human user | Serves the desktop after the redirect. **This is the one that encodes frames** |

Every check behind the four wrong answers was aimed at the system daemon, which never encodes a single frame of a user's desktop. Its journal and its file descriptors are silent on the question I was asking.

The reliable check targets the handover daemon, and needs no privilege because it runs as you:

```bash
ls -l /proc/$(pgrep -u "$USER" -f 'gnome-remote-desktop-daemon --handover')/fd | grep dri
```

Ten open handles on the render node. **Hardware H.264 had been working the whole time.**

That reframes the four answers. The `render` group change was harmless but almost certainly irrelevant, since the process touching the GPU runs as the human user, who already had access through the render node's ACL. The multiples-of-16 claim remains **unproven**: encode was confirmed only after switching to a conforming size, and I never took a file-descriptor reading at a non-conforming one. It is a reasonable precaution, not an established cause, and I recorded it that way rather than banking the win.

One more trap in the same area: **`vainfo` cannot be used to check this over SSH.** Access to the render node is granted by a seat-based ACL, so an SSH session gets a device-open failure whether or not the driver works. I briefly took that failure as confirmation of wrong answer 3. The file-descriptor check is immune because it only reads `/proc`.

## Part 4: The network, measured properly and still misread

With the encoder exonerated, attention moved to the link. Early jitter measurements over a direct path were poor but not catastrophic: 24 ms baseline, 76.7 ms average, 350 ms peak, with a quarter of samples over 100 ms.

I then broke the path into segments, and this is where I made the most consequential mistake of the week.

| Segment | Loss | Avg | Max | Jitter |
| --- | --- | --- | --- | --- |
| Office desktop to internet | 0% | 5.4 ms | 6.6 ms | 0.5 ms |
| Mac to internet | 0% | 31.1 ms | 95.3 ms | 22.8 ms |
| Mac to its local gateway | 0% | 8.6 ms | 41.5 ms | 12.4 ms |
| Mac to office through the tunnel | 0% | 54.2 ms | 208.5 ms | 51.3 ms |

The first row looks decisive. I concluded the office end was beyond suspicion, wrote *"nothing on that side needs tuning"* into a shared handoff document as settled fact, and spent the following days investigating the home end. Everything after this point was shaped by having eliminated the half of the path where the fault actually lived.

The home end was not idle in the meantime, and two findings there were genuinely useful.

**The Wi-Fi repeater is not the villain.** The obvious suspect at home was a repeater between my Mac and the building network, so I bypassed it and associated with the building access point directly. It was dramatically worse:

| | Via repeater | Direct to building AP |
| --- | --- | --- |
| Band | 5 GHz, 80 MHz | 2.4 GHz, 20 MHz |
| Signal | −39 dBm | −70 dBm |
| Transmit rate | 866 Mbit/s | 51 Mbit/s |
| Average RTT | 54–72 ms | 740 ms |
| Worst RTT | 250 ms | 2601 ms |

A repeater does halve available airtime, which is a real cost. Here it was overwhelmingly outweighed by 30 dB of signal and a seventeenfold transmit rate. The intuition that a repeater must be the weak link is often right and was wrong here, and testing it took one minute.

**UDP was not being throttled.** A building network quietly deprioritising UDP would have explained a lot. Twenty DNS queries over UDP against twenty over TCP gave zero failures each, at 28 ms versus 26 ms. Ruled out.

**BBR did not help.** The server's TCP was using CUBIC, which collapses its send window on every loss; BBR copes far better with random loss and was already in the kernel. Switching it raised the send window from 3 packets to 18, and the session was measurably different — but it felt no better, and roughly 7% of data was still being retransmitted. Reverted. Worth trying, not worth keeping.

## The bandwidth fallacy

The most instructive error of the week was not a misread log. It was a correct measurement supporting an invalid inference.

The remote desktop stream measured **0.51 Mbit/s on an 866 Mbit/s link** — about 0.06% of capacity. I concluded that bandwidth was not the constraint, and therefore that reducing image quality could not possibly help. The arithmetic is right. The conclusion does not follow.

Utilization is the wrong model when the failure mode is loss rather than saturation. A frame is split across packets and reassembled; over TCP, one lost segment blocks every byte queued behind it until it is retransmitted. **Halving the frame size halves the number of packets each frame must survive.** Headroom is irrelevant to that.

Measurements from the degraded link, same radio, same moment:

| Ping payload | Loss | Avg RTT | Max RTT |
| --- | --- | --- | --- |
| 64 bytes | 20% | 223 ms | 1172 ms |
| 1200 bytes | 50% | 221 ms | 1285 ms |
| 1272 bytes | 30% | 50 ms | 112 ms |

At those loss rates a continuous stream is retransmitting almost constantly. Reducing resolution does not relieve congestion; it makes each frame small enough to arrive intact.

I argued against trying it. The resolution was reduced anyway, and the session went from unusable to workable immediately:

| Resolution | Pixels | Outcome |
| --- | --- | --- |
| 1920 x 992 | 1.91 M | Full quality, for a healthy link |
| 1280 x 720 | 0.92 M | Workable during the degradation |
| 1024 x 576 | 0.59 M | Settled on; text still comfortably readable |
| 800 x 448 | 0.36 M | No faster, noticeably softer. Not worth it |

The floor is interesting. Below 1024x576 the improvement stopped, which is itself evidence: once frames are small enough to fit within the loss-free gaps, shrinking them further buys nothing.

## Part 5: Where the evidence actually was

Late in the investigation, reading kernel log output for an unrelated reason, I noticed the interface name on a firewall line. **The office desktop was on Wi-Fi.** I had been treating that end as wired and proven-good on the strength of one ten-packet ping.

The driver's station counters are not subtle:

| Counter | Value |
| --- | --- |
| TX packets | 6,406,670 |
| TX retries | 8,353,917 |
| TX failed | 352,057 |
| Signal | −67 dBm |
| TX bitrate | 68.8 Mbit/s, **1 spatial stream** |
| RX bitrate | 288.2 Mbit/s, **2 spatial streams** |

```bash
iw dev <iface> station dump
```

More retries than packets sent, and **5.5% of transmitted frames abandoned outright** after retries were exhausted. An independent measurement taken as a 60-second delta rather than a lifetime total put it at **6.3%** — the more trustworthy figure, and the worse one.

The asymmetry in the last two rows is the mechanism. The machine *receives* on two spatial streams at 288 Mbit/s and *transmits* on one at 68.8. Rate control had backed the transmit path down under sustained failure and left receive untouched. Transmit is the direction carrying the screen. Keystrokes were arriving fine; the frames coming back were being shredded.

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

Four properties of ICMP echo made it the wrong instrument, and together they explain the misdirection:

1. **Packet size.** A default ping is 64 bytes and fits in one frame at any rate. I had separately swept payloads up to 1272 bytes with the don't-fragment bit set and found nothing, which looked like clearing the path. Size alone was not the variable; **packets per frame** was.
2. **Direction.** Pinging *from* the office machine exercises its receive path for the replies. Its transmit path — the failing one — carried only a trickle.
3. **Duration.** Ten packets over a few seconds samples one moment on a link whose quality varied by an order of magnitude within minutes.
4. **Protocol.** ICMP does not suffer head-of-line blocking. TCP does. A loss rate that barely dents a ping average can devastate a stream.

Continuous monitoring showed what snapshots missed. Over 45 minutes of once-per-second sampling, average RTT moved between 49 ms and 288 ms, and **every single five-minute window contained a spike above one second**, worst case 3.9 seconds. There was no trend to find: the link was not degrading, it was constantly and randomly awful, and short tests kept landing in the gaps.

There was also an asymmetry I never fully resolved: pings to the internet lost nothing while pings through the tunnel lost around 10%, over the same radio. Mesh VPNs handle ICMP in userspace and may deprioritise it under load, so that figure probably overstates what the data stream saw. I recorded it as unresolved rather than building on it.

## Part 6: Why the protocol could not degrade gracefully

If the problem is loss and the payload is video, the instinct is to stop demanding perfect delivery. Video tolerates a dropped frame far better than it tolerates waiting, and RDP does define a UDP transport with both reliable and lossy variants. This looked like the real fix, and I investigated it properly before concluding it was unavailable.

Three independent blockers, all verified in source:

**The server explicitly disables multitransport.** One line in the session setup sets the FreeRDP flag to false, with no comment giving a reason, in a block where every setting is stated explicitly. It is the only mention of multitransport in the entire codebase and is never revisited.

I checked whether it might be overridden later, because the H.264 flags in the same block are also set false and H.264 demonstrably works — they are reset during the graphics channel's capability-advertise handler, long after connection. That pattern cannot apply here: multitransport is negotiated much earlier, during connection bootstrapping, so it has to be decided at the initialization block itself.

**FreeRDP implements only the reliable variant.** Its source states plainly that only the reliable transport is implemented, remarking that "nobody does lossy UDP", and the client logs a refusal when a server offers the lossy mode. Reliable UDP still retransmits and still delivers in order, so a lost packet still holds up everything behind it. It can recover faster than Linux TCP — no 200 ms minimum timeout, no exponential back-off — so it might shorten the one-second stalls, but it would not eliminate them the way lossy delivery would.

**The installed library predates server-side UDP entirely.** Here I made, and had to correct, a careless error: I recorded the server's FreeRDP version by reading it from my Mac's build and assuming parity. The office machine was two minor versions behind, and server-side UDP first appears in the version between them. The installed library has none of the relevant source files; its server role sends the request and ignores the answer. **It could not do server-side UDP even rebuilt with the flag on.**

That error matters more than it sounds. The version check belongs *before* the feasibility analysis, not after. Had nobody caught it, the next step on the list was a multi-hour rebuild that could not have worked.

A useful trick from that check: a FreeRDP build's entire configuration is stored in the shared library as one long string.

```bash
strings /usr/lib/x86_64-linux-gnu/libfreerdp3.so.3 | grep -oE 'WITH_RDPEUDP=[A-Z]+'
```

| Flag | Value | Why it matters |
| --- | --- | --- |
| `WITH_RDPEUDP` | OFF | The UDP transport |
| `WITH_OPENH264` | OFF | Why openh264 was never the answer |
| `WITH_VAAPI_H264_ENCODING` | ON | The path actually carrying H.264 |
| `WITH_GFX_H264` | OFF | FreeRDP's own H.264, unused here |
| `WITH_SERVER` | ON | Server support is built |

The honest conclusion: lossy frame delivery is not a feature waiting to be switched on. Enabling it would mean rebuilding FreeRDP, rebuilding the desktop server against a newer library than the system one, and writing the tunnel lifecycle management that the server application does not currently have — perhaps 100 to 200 lines to do properly, with pacing, plus everything around it. A genuine upstream contribution, not a configuration change. And worth keeping in proportion: it would make abnormal loss tolerable rather than fix it, and a healthy link needs none of it.

## Part 7: What actually worked

Four changes, in ascending order of how well they address the cause.

**Lower resolution** made the largest immediate difference to the desktop, for the packets-per-frame reason above.

**Terminal work moved off the remote desktop onto SSH**, which helped enormously — and the reason is worth stating precisely, because my first explanation was wrong. SSH is *not* taking a different route: it runs through the same tunnel, and the port is firewalled to the VPN interface by design. The difference is **traffic shape**. A keystroke is roughly 100 bytes followed by idle, so a lost packet costs one character's hiccup. A desktop stream is continuous, so at 10–50% loss something is always in retransmission and TCP holds every later frame behind the missing one. Same loss, same path, completely different experience.

A caveat on measuring that: a one-shot `ssh host 'true'` took 508 ms, which is a full handshake, key exchange and authentication — not typing latency. An established session echoes far faster.

**A persistent terminal multiplexer** closed the remaining gap. A dropped SSH connection kills whatever is running under it, which makes "use SSH instead" fragile advice on a link that drops. The machine already had GNU `screen` installed, so a detached session cost nothing to set up and made disconnects free.

**Mosh** was the biggest single improvement to terminal work, and it is designed for exactly this failure mode: it runs over UDP, synchronizes screen *state* rather than replaying a byte stream, and predicts and echoes keystrokes locally instead of waiting for a round trip. On a link losing 6% of frames, locally echoed typing feels instant where SSH feels broken. It addresses the symptom rather than the cause, and it addresses it very well.

**An Ethernet cable** is the actual repair, and the only one of these that also helps the remote desktop, which mosh cannot touch.

Two candidates were investigated and rejected on safety rather than performance grounds. A low-latency game-streaming server could capture the headless session, but its input devices are kernel virtual devices that attach to `seat0` — the *physical* login screen. The headless session has no seat and would receive no input, while anything typed, passwords included, could land on the office machine's console in full view of the room. Correctly rejected.

## Small frictions, recorded so they are not rediscovered

Two practical items that cost real time and have nothing to do with networking.

**The clipboard does not work the way your fingers expect.** A Mac's Command key maps to Super inside the session, so Cmd+V pastes nothing at all — not an error, just silence. Inside a Linux terminal the paste is Ctrl+Shift+V, elsewhere Ctrl+V, using the Mac's actual Control key. But the better answer for running commands is to skip the clipboard entirely and drive the remote machine from a local terminal:

```bash
ssh -t user@host '<command>'
```

Local paste works normally, output lands where you can read it, and `sudo` can still prompt thanks to `-t`.

**A portability bug in my own tooling produced a phantom symptom.** I wrote a cleanup step that counted running clients with `pgrep -cf`, which is not supported on macOS. It failed silently, the script took the wrong branch, and two clients ended up connected to the same desktop simultaneously — which looks exactly like the lag I was chasing. I spent a while measuring a problem my own diagnostic script had created. When a helper script on a lossy link is itself the instrument, it is worth testing on the platform it will actually run on.

## What the evidence supports

The remote desktop was never the problem. The codec, the encoder, the surface geometry, the congestion control, the repeater, the client options — all were working as designed, and I can now say so from measurements rather than assumption. One radio was failing 6.3% of its transmissions, in the direction carrying the image, with an empty Ethernet port beside it.

Three failure modes recurred, and I think they are the transferable part:

**I inspected the wrong process.** Four consecutive encoder diagnoses were wrong for one reason: the thing I was measuring was not the thing doing the work. The two-daemon split is specific to this stack, but "confirm the process you are inspecting is the one performing the operation" is not.

**I treated a clean measurement as a relevant one.** The ping from the office machine was accurate. It was also nearly irrelevant to the question I used it to answer: wrong packet size, wrong direction, wrong duration, wrong protocol. A passing test narrows the search only if it actually covers what it is taken to eliminate.

**I wrote conclusions down too early.** "Nothing on that side needs tuning" went into a shared document as settled fact, in a table, days before it was overturned. Written-down conclusions are load-bearing: they are read by other people, and by yourself later, as things no longer worth questioning. Recording the *measurement* and its scope — ten ICMP packets, outbound, one moment — would have invited the re-test that was needed. Recording the *verdict* prevented it.

Interface error counters cost nothing to read and appear in no latency test. On a link that someone says feels slow while every latency test passes, they are now the first thing I look at rather than the last.
