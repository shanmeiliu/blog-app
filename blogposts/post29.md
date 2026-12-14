# A Week of Wrong Diagnoses: Debugging Remote Desktop Access from a Locked Screen to a 6% Radio Failure Rate

Setting up remote access to a Linux workstation sounds like an afternoon's work. Install the VPN, enable desktop sharing, connect, done. It took a week, and almost none of that went on configuration. It went on diagnosis, and most of my diagnoses were wrong.

The setup is a home Mac reaching an office Linux desktop over a WireGuard-based mesh VPN, using GNOME's remote desktop stack over RDP. By the end it worked well. In between I confidently identified the cause of the problem at least six times and was wrong every time, and the final answer turned out to be a network cable.

This is a record of the whole arc, because the wrong turns were more instructive than the fix. Several were wrong in ways that generalize: inspecting the wrong process, trusting an initialization log, confirming a hypothesis with a tool that cannot report on it, drawing a valid inference from an irrelevant measurement, and writing a premature conclusion into a document where it then shaped everything that followed.

Specifics are tied to GNOME's remote desktop stack, FreeRDP, and Linux Wi-Fi drivers. The diagnostic failure modes are not.

> **The short version:** a locked desktop and an RDP redirect caused the first connection failures. Once the session worked, a long search for the cause of the lag eventually led to the office workstation’s Wi-Fi transmit counters. The fixes were different because the failures were different.

### A map of the investigation

1. **Get a session:** distinguish Desktop Sharing from Remote Login, then follow the redirect and authentication evidence.
2. **Investigate the lag:** separate the process that serves login from the one that encodes the desktop.
3. **Find the failing link:** look beyond clean ping results to wireless transmit failures and the effect of loss on a continuous stream.
4. **Choose remedies:** use smaller frames and resilient terminal access while addressing the physical link.

The diagrams below summarize the path and the handover; the detailed logs and measurements remain in the sections where they mattered.

## The first failure: what the connection had already proved

The first attempt from home failed with a generic client error at the step labelled "Configuring remote session". That is the least informative possible failure: it could be network, TLS, authentication, or the session itself.

Rather than guess, the useful move was to establish how far the connection actually got. From the Mac, without any access to the machine itself:

- **Port reachable** over the tunnel, and firewalled everywhere else.
- **TLS 1.2 negotiated**, with the server's certificate fingerprint matching what had been recorded by hand at the desk.
- **The server demands CredSSP/NLA**: it refuses plain RDP and refuses TLS-only, answering `HYBRID_REQUIRED_BY_SERVER`.

That last point narrowed the search. A server that actively refuses weaker authentication modes has a reachable listener, a working TLS handshake, and security negotiation responding. It does not by itself prove that credentials were accepted or that session creation succeeded; those required later evidence from the journal.

The journal, read the following day, named it exactly:

```
Failed to start remote desktop session: Session creation inhibited
```

**GNOME's Desktop Sharing refuses to start a session while the screen is locked.** The office machine had been logged in since morning with a five-minute idle lock. The journal pointed to session creation as the immediate failure; the connection and security checks had already narrowed the earlier layers.

Two useful practices came out of that day. First, **pin the certificate** in the client rather than accepting it interactively, so a wrong certificate is refused outright instead of producing a prompt you will click through at 6am. Second, verifying a service's security negotiation from outside is a cheap way to bound a vague failure: it tells you which layers are provably fine.

## Desktop Sharing or Remote Login? A security decision

The locked-screen failure is not a bug to work around. It exposes a real mismatch between what Desktop Sharing does and what I needed.

GNOME offers two distinct modes, and they are not variations on a theme:

| | Desktop Sharing | Remote Login |
| --- | --- | --- |
| What it serves | The existing logged-in desktop | A fresh GDM login screen |
| Requires | Someone already logged in, screen unlocked | Nobody logged in |
| Authenticates with | Its own separate sharing password | The account password, through PAM |
| Runs as | A user service | A system service, alongside GDM |

Desktop Sharing needs the machine left logged in and unlocked, which for a workstation that may later touch sensitive data is not acceptable. **Remote Login is the only mode that fits leaving the machine locked and logged out**, because it serves the login screen itself and starts a fresh session with nobody signed in.

I considered and rejected one alternative that would have been easier: enable automatic login and rely on the screen lock. It works on every version, requires no service changes, and would have avoided the entire week described below. It also means anyone who power-cycles the machine is dropped straight into the desktop, since automatic login runs before the lock can apply. For a machine intended to handle sensitive data, that trade is not available.

Switching modes carried three consequences worth knowing in advance:

1. **Authentication changes.** Remote Login goes through PAM with the account password; the separate sharing password no longer applies.
2. **The certificate changes.** The system daemon presents its own, so the fingerprint recorded for the old mode becomes wrong and has to be re-captured at the desk. A client with the old one pinned will refuse to connect — correctly.
3. **There is a version floor.** On GNOME 46 a Remote Login session is torn down on disconnect; persistent sessions arrived in 47, and there were reports of GDM failing to start headless sessions at all on some 46-era distributions. Checking `gnome-shell --version` before committing was not optional. This machine runs 50.1, comfortably clear.

**The practice worth keeping:** when a service refuses to do what you want, check whether you are using the wrong mode before you start working around the refusal. And check the version floor for the feature you are relying on *before* the migration, not after it misbehaves.

## The black screen after authentication

Remote Login connected further and failed differently. The certificate was accepted, the password was accepted, and then: black screen, session dropped.

Two plausible causes, indistinguishable from the client: a known incompatibility between the Mac RDP client and GNOME's server, or a session starting under Wayland and failing to render. Guessing between them was pointless, which is what finally motivated getting SSH access (see below).

The journal settled it in one pass. The important distinction is that the first daemon hands the connection over to a second session:

```mermaid
sequenceDiagram
    participant Client as Mac RDP client
    participant System as System daemon
    participant GDM as Headless GDM session
    participant Handover as Handover daemon
    Client->>System: Connect and authenticate
    System->>GDM: Start login session
    GDM->>Handover: Start session RDP server
    System-->>Client: Redirect to session
    Client->>Handover: Reconnect and authenticate
    Handover-->>Client: Second authentication rejected
```

Over two seconds, the journal showed:

1. The system daemon accepted the Remote Login credentials.
2. GDM started a fresh headless login screen, logging that it had **no seat assigned**.
3. That session's own handover daemon started and reported its RDP server up.
4. The system daemon sent the client an **RDP server redirection** to the new session.
5. The client reconnected.
6. The handover daemon **rejected the second authentication**: NTLM Message Integrity Check verification failed, `SEC_E_MESSAGE_ALTERED`.

The server then logged `ERRINFO_LOGOFF_BY_USER` — the handover working as designed, with the client treating the redirect as a disconnect.

So nothing on the server was broken. The Mac client could not re-authenticate across the redirect; it mangled the NTLM MIC on the second connection.

The fix came from asking what the server itself uses. GNOME's stack does not implement RDP — it links **FreeRDP**. Using a FreeRDP client was a useful compatibility test, because the server uses the same library family. In this setup, it handled the redirect and reached the login screen on the first attempt. (On macOS the binary to run is `sdl-freerdp`; the `xfreerdp` variant needs XQuartz.)

**The lesson:** when a server redirects you and the client fails after the hop, suspect the client's handling of the hop, not the destination. And when a server is built on a client library you can also run, running it eliminates a whole class of compatibility question for free.

## The redirect carries no address, which cost me a wrong edit

Something bothered me about step 4: the office machine's hostname does not resolve from my Mac, so what was the client reconnecting *to*? I assumed the redirect carried a hostname and that resolution was quietly working, and added a mapping to the Mac's `/etc/hosts`.

A TRACE-level client run showed that was wrong. The redirection PDU's flags:

```
LB_LOAD_BALANCE_INFO | LB_USERNAME | LB_PASSWORD |
LB_PASSWORD_IS_PK_ENCRYPTED | LB_REDIRECTION_GUID |
LB_TARGET_CERTIFICATE          (0x0001C016)
```

None of `LB_TARGET_NET_ADDRESS`, `LB_TARGET_FQDN` or `LB_TARGET_NETBIOS_NAME` is set. **No address is sent.** The client reconnects to the same host and port, carrying a load-balance cookie that routes it to the new session server-side. The hostname never needs to resolve.

The edit was harmless, but it was a change made to prop up an assumption I had not tested, on a machine where I would later forget it existed. Reading the trace took five minutes.

## "Session Already Running", and two sessions that look identical

With the client fixed, login still refused — now with **Session Already Running**, which is a *different* refusal from day 1's inhibited session. Remote Login will not hand out a fresh GDM session while a local session for the same user exists. Locking is not enough; the fix is to log out before leaving.

Cleaning up afterwards exposed a trap worth flagging, because getting it wrong is disruptive. Two `gdm-greeter` sessions appear, and they look interchangeable:

| Session | Seat | Remote | What it is |
| --- | --- | --- | --- |
| `c6` | `seat0`, `tty1` | no | **The physical login screen.** Leave alone |
| `c2` | none | yes | Orphan from a failed remote login. Safe to clear |

Terminating the wrong one logs out the physical console of a machine in another building. The distinguishing field is the seat: the headless remote login screen has none — exactly what the journal said when it started. One of these orphans stayed `Active` for fifteen hours and did not release when the client was closed.

Two smaller findings from the same cleanup:

- **Logging out properly** took memory in use from 8.4 GiB to 3.2 GiB. A locked session is a fully resident one.
- **Reconnecting does not start a fresh desktop.** I had assumed a dropped connection would cost my open windows. It does not: with persistent sessions the desktop survives, and one lasted fourteen hours of repeated disconnects with its windows intact. Worth knowing before you start avoiding reconnects.

## The prerequisite: SSH, and a keygen command that can destroy a key

None of the journal reading above was possible on day 1, and that is why the first two days were guesswork. Getting SSH in place was the single highest-leverage step of the week: it turned "the screen is black, here are two theories" into "here is the exact line where it failed."

The server side was scoped tightly: public keys only, no root, a single permitted user, and the firewall opening port 22 **on the VPN interface only**, verified blocked from the office LAN.

The client side contains a trap I nearly walked into:

```bash
ssh-keygen -t ed25519 -C home-mac -f ~/.ssh/id_ed25519_mh_office
```

**A dedicated filename mattered here.** Without `-f`, `ssh-keygen` prompts for a path and offers `~/.ssh/id_ed25519` as its default, which was already in use on this Mac. Accepting the default and confirming an overwrite could destroy a key I still needed. A dedicated filename and a host-specific `~/.ssh/config` entry avoid that collision; check that the chosen filename is unused before generating a key.

## Making it readable

The first working sessions were sharp but unreadable. The cause was requesting 2560x1440 and letting `/smart-sizing` downscale it onto a 1920x1080 monitor. Matching the request to the panel fixed it.

Then the opposite: the window's bottom edge cut off and undraggable. That mistake was requesting the *panel* size rather than the *usable* size.

| Display | Panel | Usable after menu bar and Dock |
| --- | --- | --- |
| Built-in Retina | 1512 x 982 | 1512 x 949 |
| External monitor | 1920 x 1080 | 1920 x 1005 |

A 1920x1080 request is clipped on both. Worse, without `/smart-sizing` the window cannot be resized to recover the lost strip, so controls at the bottom of the remote screen are simply unreachable.

One option looked like the answer and was not: `/dynamic-resolution` asks the server to resize to the window, which is right — but **GDM's greeter ignores it**, so the login screen still appears fixed. It only takes effect after login.

Two client options also do not do what their names suggest. `+glyph-cache` is **not a valid FreeRDP 3 option** and makes the client refuse to start. `+async-update` is accepted and then overridden, the client logging that it was requested but forced off — a known upstream issue.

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
