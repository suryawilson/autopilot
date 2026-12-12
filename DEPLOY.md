# Deploy Autopilot for free (Oracle Cloud Always Free)

One small server runs everything: Autopilot, its Postgres database and HTTPS.
Cost: nothing. Oracle's Always Free tier gives you an ARM server (up to 4 CPU cores, 24 GB memory, 200 GB disk) that stays free.
HTTPS comes free from Let's Encrypt through Caddy. Claude usage comes from your existing Claude plan.

```
browser ── https ──> Caddy (ports 80/443) ──> Autopilot app ──> Postgres
                     all on one Oracle VM, in Docker; only 80/443 are open
```

## 1. Create the Oracle account (10 minutes)

1. Go to https://signup.cloud.oracle.com and sign up for **Cloud Free Tier**.
2. Pick your **home region** carefully, because it can't be changed later. Choose one near you that has Ampere (ARM) capacity, for example *UAE East (Dubai)*, *India West (Mumbai)* or *Germany Central (Frankfurt)*.
3. Oracle asks for a card to verify you. Always Free resources are never charged. You only pay if you upgrade and create paid resources yourself.

## 2. Create the server (10 minutes)

In the Oracle console, go to **Compute → Instances → Create instance**:

| Setting | Value |
|---|---|
| Name | `autopilot` |
| Image | **Canonical Ubuntu 24.04** (pick the aarch64 build when it asks) |
| Shape | **Ampere → VM.Standard.A1.Flex**, **2 OCPU, 12 GB** (up to 4 OCPU / 24 GB stays free) |
| Networking | default VCN, **assign a public IPv4 address** |
| SSH keys | upload your Mac's public key (`cat ~/.ssh/id_ed25519.pub`; no key yet? run `ssh-keygen -t ed25519`) |
| Boot volume | 50–100 GB |

If it says **"Out of capacity"**, try another availability domain or try again later. ARM capacity frees up often.

Then open the web ports: go to **Instance → Subnet → Security list → Add ingress rules**, with source `0.0.0.0/0`, TCP, destination ports **80** and **443**.

> Oracle can reclaim *idle* Always Free servers, meaning CPU under about 20% for 7 days. Regular use avoids that. Upgrading the account to Pay-As-You-Go also stops it, and Always Free resources stay free after the upgrade.

## 3. Set up the server (5 minutes)

From your Mac:

```bash
ssh ubuntu@<server-public-ip>
git clone https://github.com/suryawilson/autopilot.git && cd autopilot
bash deploy/setup-server.sh
```

The script:
- installs Docker;
- opens ports 80 and 443 in Ubuntu's firewall;
- creates `.env` with a random database password, a one-time admin setup code, and `SITE_ADDRESS=<your-ip>.sslip.io`. That gives you a free hostname with HTTPS and needs no domain.

Next, add the Claude sign-in. On your **Mac**, run `claude setup-token`. Then on the **server**, run `nano .env` and paste the token as `CLAUDE_CODE_OAUTH_TOKEN=...`. Paste it only into that file, never into a chat.

Log out and back in once, so Docker works without sudo. Then start everything:

```bash
cd autopilot
docker compose up -d --build      # first build takes ~5 minutes on ARM
docker compose logs -f app        # wait for "db=postgres  sign-in=password"
```

## 4. First sign-in and invites

1. Open `https://<SITE_ADDRESS>`. The certificate can take a minute the first time.
2. Create the first admin with the **setup code**. It's in `.env` as `ADMIN_SETUP_CODE`, and also printed in `docker compose logs app`.
3. Go to **Setup → people → Create invite link** and send the link to each person. A link works once, for 7 days.
4. Go to **Setup → connections** to add your Jira and GitHub tokens and your repos. These are stored on the server in `secrets/connectors.env`, which is private and never sent to the browser or the agent.

Members run their own tasks and chats. Admins also manage connections, repos, secrets and people. Every write to Jira or GitHub still waits for Approve.

## Everyday commands (on the server, in `~/autopilot`)

| What | Command |
|---|---|
| Update to the latest code | `git pull && docker compose up -d --build` |
| See logs | `docker compose logs -f app` |
| Restart | `docker compose restart app` |
| Stop everything | `docker compose down` (data is kept) |
| Database shell | `docker compose exec db psql -U autopilot` |

## Backups

`deploy/backup.sh` saves the database and Autopilot's own files (settings, knowledge base, skills, secrets) into `backups/`, and keeps 14 days. To run it every night, run `crontab -e` and add:

```
15 3 * * * cd /home/ubuntu/autopilot && bash deploy/backup.sh >> backups/backup.log 2>&1
```

Copy the backups off the server now and then: `scp -r ubuntu@<server-ip>:autopilot/backups ~/autopilot-backups`.

To restore the database: `gunzip -c backups/db-YYYY-MM-DD.sql.gz | docker compose exec -T db psql -U autopilot -d autopilot`.

## Your own domain instead of sslip.io (optional)

- **With Caddy (default):** point the domain's A record at the server IP, set `SITE_ADDRESS=autopilot.yourdomain.com` in `.env`, and run `docker compose up -d`.
- **With a Cloudflare Tunnel** (no open ports): create a tunnel in Cloudflare Zero Trust pointing to `http://app:4747`. Put its token in `.env` as `CLOUDFLARE_TUNNEL_TOKEN`, then run `docker compose --profile tunnel up -d cloudflared` and `docker compose stop caddy`.

## Running on your Mac (no database)

`./start.sh` still works as before. Without `DATABASE_URL` there is no sign-in, and tasks and chats are kept only until a restart. To try the database locally, point `DATABASE_URL` in `.env` at any Postgres.
