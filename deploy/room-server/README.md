# Room server on the machine that runs the ordpool explorer

This folder puts the GlobalBoost room server (the signaling half of the wallet's video
rooms, `vendor/mirotalk`) on a server that already runs the ordpool explorer with
Docker Compose, without changing the explorer's repository or its image.

What the wallet's video rooms need from a server, and what they do not, is explained in
[`docs/VIDEO_ROOMS.md`](../../docs/VIDEO_ROOMS.md). In short: the server introduces the
participants to each other and passes on small messages (who is in the room, chat
notices, whiteboard strokes). Camera, microphone and screen go directly between the
participants, encrypted, or through the relay on this server when a direct connection is
not possible. A room opened with Tor on in the wallet always uses the relay, over TCP.

## What ends up on the server

| Part | How it runs | Reachable from outside |
| --- | --- | --- |
| Room server | Docker container `gb-rooms`, built from `vendor/mirotalk` | No port of its own. Only through the web server. |
| Web server | The explorer's own Caddy container, with one more site | 80 and 443, as before |
| Relay (coturn) | Ubuntu package, systemd service `coturn` | 3478 UDP and TCP, 8443 UDP and TCP, 49160 to 49559 UDP |
| Settings and secrets | `/root/globalboost-rooms/` (root only) | No |

The explorer is changed in exactly one place: a file `docker-compose.override.yml` is added
beside its `docker-compose.yml`. Docker Compose reads both. The file makes the explorer's
Caddy start from a two-line configuration that loads the explorer's own configuration as
its image ships it, and then the room server's site. Deleting that file and running
`docker compose up -d --no-deps web` undoes it. `git pull` in the explorer's folder is not
affected: the file is not part of that repository.

## Before you start

1. **A name for the room server**, for example `rooms.example.org`. Add a DNS **A record**
   for it that points at the server's IPv4 address, and wait until it resolves. Caddy gets
   the certificate for the name by itself, and it cannot without the record.
2. **If the droplet has a DigitalOcean Cloud Firewall** (Networking > Firewalls), allow
   these inbound: TCP 3478, TCP 8443, UDP 3478, UDP 8443, UDP 49160-49559. Ports 80 and 443
   are open already, or the explorer would not work. A firewall on the server itself (ufw)
   is handled by the install script when it is switched on.

## Install

On the server, as root:

```sh
cd /root
git clone --depth 1 --branch feature/video-rooms https://github.com/GlobalBoost/globalboost-wallet.git
cd globalboost-wallet/deploy/room-server
./install.sh rooms.example.org
```

Use the branch or the mirror that holds this folder at the time; nothing here depends on
where the copy came from. The script does five things and stops at the first that is not
right, saying what to do:

1. checks the machine: Docker, the explorer's folder (`/root/ordpool-globalboost`), and
   that the name resolves to this server;
2. writes `/root/globalboost-rooms/settings.env` with four new secrets (first run only);
3. installs coturn from Ubuntu's packages, gives it its configuration, starts it;
4. builds the room server's image and starts the container;
5. adds the site to the explorer's Caddy. The new configuration is checked with
   `caddy validate` before the web server is restarted. If the explorer answered before the
   restart and does not answer after it, the change is undone straight away.

The explorer is unreachable for a few seconds in step 5, while its web server container is
replaced. The database, the indexer and a node container are not touched.

Then check:

```sh
./check.sh
```

It tests the relay with real relayed packets, the container, the certificate, signaling
through the web server, and that the explorer still answers. It ends with two commands to
run on your own computer, because only an outside computer can tell whether a firewall in
front of the server lets the relay through.

Last, in the wallet: **Settings > Video rooms > Room server**, enter
`https://rooms.example.org`, and choose **Save and check this server**.

## Later

| To do this | Run this in `deploy/room-server` |
| --- | --- |
| Update the room software | `git pull`, then `./install.sh` |
| Change a setting | edit `/root/globalboost-rooms/settings.env`, then `./install.sh` |
| Check everything | `./check.sh` |
| See the room server's log | `docker logs --tail 100 gb-rooms` |
| See the relay's state | `systemctl status coturn` |
| Take it all off again | `./uninstall.sh` (add `--purge` to delete the settings too) |

Running `install.sh` again is safe: it keeps the secrets, rebuilds the image, and restarts
only what changed. People in a room at that moment are disconnected for a few seconds and
reconnect.

Updating the explorer (`git pull && docker compose up -d --build` in its folder) keeps the
room server's site: Compose reads the override file every time.

## Settings

`settings.env.example` explains each one. The ones you may want to change:

- `TURN_TCP_PORT` (8443): the relay's second port. It exists for the people who cannot
  reach port 3478: behind a firewall that allows few ports, or through a Tor exit that
  accepts only a list of ports (8443 is one of the ports in Tor's reduced exit policy).
  Port 443 would be better still, but the web server has it.
- `TURN_MIN_PORT` and `TURN_MAX_PORT`: one UDP port per relayed connection end. 400 ports
  carry roughly a hundred two-person calls that all need the relay at the same moment.
- `TURN_LOG`: `off` by default. The relay's log names the IP address of everyone who used
  it; `journal` writes it to the system journal when you need to find a problem.

## What is logged

- The room server's site in Caddy has no access log.
- The room server runs with its debug log off, and Docker keeps at most 15 MB of its output.
- The relay keeps no log unless `TURN_LOG=journal`.
- The explorer's own site logs as it did before.

## Secrets

`install.sh` makes them with `openssl rand` and writes them to
`/root/globalboost-rooms/settings.env`, readable by root only. They are never printed.
Do not copy that file into a repository, a chat or a ticket. One of them, `TURN_SECRET`,
is shared between the room server and the relay: the room server uses it to give each
participant a relay login that stops working after a day, so nobody holds a standing
password for the relay.

## If the explorer already has an override file

`install.sh` refuses to replace a `docker-compose.override.yml` it did not write. Add the
three changes from `ordpool/docker-compose.override.yml.template` to the `web` service of
your file by hand (the `command`, the `/etc/caddy/gb` volume, the two `networks` entries
and the `gb-rooms` network at the bottom), put this as its first line:

```
# gb-rooms-managed
```

and run `install.sh` again. From then on the script writes the file: keep your own
additions somewhere else, or do not use the marker and apply the changes by hand each time.

## If something does not work

| What you see | What it means |
| --- | --- |
| `DNS: ... resolves to ...` | The A record is missing or still spreading. Nothing was changed. Run again later. |
| `https://<name>/gb/info does not answer yet` | Almost always the certificate. The log lines printed above the message say why. Run `./check.sh` when fixed. |
| Wallet: "this server is not the GlobalBoost room software" | The name points somewhere else, or an old image is running: `./install.sh`. |
| People with Tor on see each other in the list but no picture | The relay's TCP port is closed from outside. Run the `Test-NetConnection` commands `check.sh` prints. |
| `TCP port 8443 is already in use` | Something else on the server uses it. Choose another `TURN_TCP_PORT` in `settings.env`. |

## Testing this folder

Two tests run without a server:

```sh
deploy/room-server/test/install-flow.sh   # what install.sh does, and what it leaves alone when something is wrong
deploy/room-server/test/local.sh          # the real parts on one machine: room server, Caddy, coturn, browser calls
```

`install-flow.sh` runs the real `install.sh` and `uninstall.sh` with stand-ins for Docker,
systemd and the network, through fifteen situations (wrong DNS, an override file of
somebody else, a broken configuration, an explorer that stops answering, and so on).

`local.sh` renders every file with the code `install.sh` uses, starts the room server with
exactly the environment the compose file gives its container, coturn with the rendered
configuration and Caddy with the wrapper file beside a copy of the explorer's Caddyfile,
then runs `check.sh` and the browser tests of `tools/rooms-e2e` through that web server,
including a call in which both sides may only use the TCP relay.

Not covered by either, because they need the real server: building the Docker image,
`docker compose` starting anything, systemd, a real certificate, and firewalls.

## The room server alone, somewhere else

Nothing here is tied to the explorer except step 5 of `install.sh` and the `ordpool/`
folder. On a machine with its own web server, run steps 3 and 4 by hand (the commands are
at the top of `docker-compose.yml` and in `install.sh`), put the web server on the Docker
network `gb-rooms`, and point it at `gb-rooms:3000` with WebSockets allowed.
`caddy/rooms.caddy.template` is a complete Caddy site for that.

## License

The room software is under the AGPL-3.0. Running a changed copy for other people means
offering them its source: this repository is that source. See
[`docs/VIDEO_ROOMS.md`](../../docs/VIDEO_ROOMS.md#license-of-the-room-software).
