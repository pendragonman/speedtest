# Speed Test

A lightweight internet speed test that runs entirely in the browser. It has no build step and no backend.

It measures:
- **Ping**: median round-trip time over 20 tiny requests
- **Jitter**: average variation between consecutive pings
- **Download**: 4 parallel streams for 10 seconds
- **Upload**: 4 parallel streams for 10 seconds

The first second of each phase is a warm-up and doesn't count toward the average. Results are saved to a local history in your browser.

Measurements go against Cloudflare's public speed test endpoints (`speed.cloudflare.com/__down` and `/__up`). These support CORS, so the app works as a static site.

## Install on your phone

It's a Progressive Web App, so it installs from the browser without an app store:
- **Android (Chrome):** open the site and tap **Install** in the app, or ⋮ menu → **Install app**.
- **iPhone (Safari):** open the site, tap **Share** → **Add to Home Screen**.

It opens full-screen with its own icon. The interface works offline, but a speed test needs a connection.

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## Deploy

It is static, so it can go on GitHub Pages: Settings → Pages → deploy from the `main` branch, root folder.

## Tuning

Constants at the top of `app.js` control test duration, number of parallel streams, request sizes and the gauge scale.
