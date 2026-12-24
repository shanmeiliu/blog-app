# Before the Signal: Getting a Remote Desktop Session Working

Setting up remote access to a Linux workstation sounds like an afternoon's work. Install the VPN, enable desktop sharing, connect, done. It took a week, and almost none of that went on configuration. It went on diagnosis, and most of my diagnoses were wrong.

The setup is a home Mac reaching an office Linux desktop over a WireGuard-based mesh VPN, using GNOME's remote desktop stack over RDP. By the end it worked well. In between I confidently identified the cause of the problem at least six times and was wrong every time, and the final answer turned out to be a network cable.

This part covers only the first half of that: reaching the desktop at all. The sharing mode, the black screen, the redirect that carries no address, duplicate sessions, and the prerequisites that turned out to matter. Every failure here had a configuration cause and a configuration fix.

The second part, [**Finding the Signal: A Remote Desktop Debugging Story**](posts/post29.html), covers what happened after the session worked: a long hunt for the cause of the lag, six wrong diagnoses, and a network cable.

> **The short version:** a locked desktop and an RDP redirect caused the first connection failures. The fixes in this part are unrelated to the lag in the next one, because the failures were different.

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

---

The session now worked. It was also slow, and that turned out to be a completely different problem with a completely different cause. That hunt is in [**Finding the Signal: A Remote Desktop Debugging Story**](posts/post29.html).
