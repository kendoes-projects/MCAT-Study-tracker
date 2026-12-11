# MCAT Study Clock — self-hosted on Unraid

A self-hosted MCAT study tracker: a study timer with programmed breaks and warm-ups, a content-review planner and calendar built on the AAMC content outline, daily check-ins, practice-accuracy trends, Anki import, and an installable offline app with sign-in. It's a small Node server with no dependencies, packaged for Docker.

Your data (sessions, check-ins, checklist, Anki summary) is saved in one file, `store.json`, in your appdata folder. Every device that opens the page stays in sync.

## Install (Unraid terminal)

1. Get the code onto the server, for example with `git clone https://github.com/kendoes-projects/MCAT-Study-tracker /mnt/user/appdata/mcat-study-clock-src`. You can also copy the folder in through the `appdata` SMB share. To update later, run `git pull` in that folder, then rebuild.
2. Open the Unraid web terminal (the `>_` icon, top right) and run:

```bash
# data folder, owned by Unraid's nobody:users so the container can write to it
mkdir -p /mnt/user/appdata/mcat-study-clock
chown 99:100 /mnt/user/appdata/mcat-study-clock

# build the image
cd /mnt/user/appdata/mcat-study-clock-src
docker build -t mcat-study-clock:latest .

# run it on port 8790
docker run -d --name mcat-study-clock --restart unless-stopped \
  --user 99:100 -p 8790:3000 \
  -v /mnt/user/appdata/mcat-study-clock:/data \
  -e TZ=America/New_York \
  -e APP_PASSWORD='pick-a-password' \
  mcat-study-clock:latest
```

3. Open `http://<your-server-ip>:8790` and sign in with the password you set. Leave "Keep me signed in" checked to stay signed in for 30 days; using the app renews it.

The container shows up on Unraid's Docker tab, where you can start, stop and see logs.

### Optional: install through Unraid's "Add Container" form instead

If you'd rather edit settings in the Unraid UI, push the image to your private registry and add it from the form:

```bash
docker tag mcat-study-clock:latest localhost:5211/mcat-study-clock:latest
docker push localhost:5211/mcat-study-clock:latest
```

Then go to Docker → Add Container and fill in:

| Field | Value |
|---|---|
| Repository | `localhost:5211/mcat-study-clock:latest` |
| Extra Parameters | `--user 99:100` |
| Port | Container `3000` → Host `8790` |
| Path | Container `/data` → Host `/mnt/user/appdata/mcat-study-clock` |
| Variable `APP_PASSWORD` | your password (leave blank for no password) |
| Variable `ANTHROPIC_API_KEY` | optional, see below |
| Variable `TZ` | `America/New_York` |

## Settings

| Variable | What it does |
|---|---|
| `APP_PASSWORD` | Turns on the sign-in page. Strongly recommended if the page is reachable from outside your network. Changing it signs out every device. |
| `APP_USERNAME` | Optional. When set, the sign-in page also asks for this username. |
| `LOCAL_LLM_URL` | Runs "Get a weekly review" on your own model, such as Ollama at `http://<server-ip>:11434`. When set, it's used instead of the Anthropic API. |
| `LOCAL_LLM_MODEL` | Model name as Ollama lists it. Default `qwen2.5:7b`. |
| `ANTHROPIC_API_KEY` | Fallback for weekly reviews when no local model is set. It uses your Anthropic API account (console.anthropic.com), which is billed separately from a claude.ai subscription. Leave it blank to hide the review. |
| `ANTHROPIC_MODEL` | Model for reviews. Default `claude-sonnet-5-5`. |

## Reaching it away from home

- **Simplest and safest:** use a VPN into your home network, either Unraid's built-in WireGuard (Settings → VPN Manager) or the Tailscale plugin. Then open the same `http://<server-ip>:8790` address (or your Tailscale IP) from your phone. No router changes are needed.
- **Public address:** if you want a real domain, put it behind a reverse proxy with HTTPS, such as Nginx Proxy Manager or SWAG, and keep `APP_PASSWORD` set. Don't forward port 8790 straight to the internet. The password travels in plain text without HTTPS.

## Install as an app (works offline)

The page is an installable web app. It gets a home-screen icon, opens full screen, and keeps working without a connection. Changes you make offline are saved on the device and sync when your server is reachable again. A small pill at the bottom shows when you're offline or syncing.

Phones only allow this over **https://**, so give the app an HTTPS address with Tailscale:

1. Turn on Tailscale on Unraid. Unraid 7 has it under Settings → Tailscale; on Unraid 6, install the Tailscale plugin from Apps.
2. In the Tailscale admin console (login.tailscale.com), go to **DNS** and turn on **MagicDNS** and **HTTPS Certificates**.
3. In the Unraid terminal, run:
   ```bash
   tailscale serve --bg 8790
   ```
   It prints your app's address, like `https://homeserver.your-tailnet.ts.net`.
4. Install Tailscale on your phone and laptop and sign in, then open that address once while connected.
5. Install the app:
   - **iPhone (Safari):** Share → Add to Home Screen.
   - **Android (Chrome):** ⋮ menu → Install app.
   - **Desktop (Chrome or Edge):** the install icon at the right end of the address bar.

Open the app once online after installing. From then on it opens offline too.

## Updating

1. Replace `src/page.html` with the new page.
2. Run `python3 build.py`.
3. Rebuild the image (`docker build ...`), then remove and re-run the container.

Your data in appdata is kept.

## Backup

`http://<server-ip>:8790/api/export` downloads everything as one JSON file. You can also back up `/mnt/user/appdata/mcat-study-clock/store.json` with the rest of appdata.
