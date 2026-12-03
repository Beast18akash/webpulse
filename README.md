# PulseCart: a shopping app that senses a bad network before it hits

PulseCart watches connection quality and prepares the store before a drop gets worse.
It can reduce image sizes, pause background work, and save eligible checkout orders offline.

**Problem statement:** SNH-WD-04 WebPulse — Predict short-term connectivity drops before they happen and adapt the application.

**Registration ID:** [YOUR REGISTRATION ID]

## Live links

- **Pro:** [pulsecart-pro.vercel.app](https://pulsecart-pro.vercel.app) (`NEXT_PUBLIC_SMART_MODE=true`)
- **Standard:** [pulsecart-standard.vercel.app](https://pulsecart-standard.vercel.app) (`NEXT_PUBLIC_SMART_MODE=false`)
- **Simulator:** [pulsecart-pro.vercel.app/simulator](https://pulsecart-pro.vercel.app/simulator)
- **Demo video:** TODO

## What it does

- **Network monitor:** probes the connection and displays current risk and a plain-English reason.
- **Predictor:** estimates whether the connection is worsening from recent latency readings.
- **Resource manager:** switches to smaller product photos, prefetches selected product pages, and pauses recommendations polling when risk rises.
- **Service worker:** saves pages and product images for later use in Pro.
- **Offline checkout queue:** stores eligible orders in the browser and tries to send them when connectivity returns.
- **Simulator:** compares Standard and Pro using the same scripted network timeline and separate metrics.

## How it works

```mermaid
flowchart LR
  Sensors --> Predictor --> SmartActions["Smart Actions"] --> Screen
```

### Sensors

[`lib/networkMonitor.ts`](lib/networkMonitor.ts) probes `/api/ping` and records latency, online status, and browser connection hints when available. It normally probes every 2 seconds and can probe every 1 second when readings are slow or risk is elevated.

### Predictor

[`lib/dropPredictor.ts`](lib/dropPredictor.ts) receives recent readings and returns a risk level, an explanation, and an updated predictor state. It is deterministic logic, not a remote AI service.

### Smart Actions

[`lib/resourceManager.ts`](lib/resourceManager.ts) switches image quality, pauses or resumes polling, and records its actions. [`lib/offlineQueue.ts`](lib/offlineQueue.ts) and [`public/sw.js`](public/sw.js) handle queued orders and cached pages/images.

### Screen

[`components/NetworkHudBanner.tsx`](components/NetworkHudBanner.tsx) shows live network health and actions. [`components/OfflineOrders.tsx`](components/OfflineOrders.tsx) displays queued orders, and [`components/SimulatorArena.tsx`](components/SimulatorArena.tsx) presents the isolated comparison.

## The predictor, in plain words

The monitor sends a network probe every 1–2 seconds. The predictor uses up to the latest six readings, smooths them with an exponentially weighted moving average (EWMA), and checks the latency slope. A timeout is treated as 3,000 ms.

The implementation in [`lib/dropPredictor.ts`](lib/dropPredictor.ts) classifies **HIGH** when EWMA is over 400 ms, there are two consecutive timeouts, or the slope is at least 100 ms per sample while the latest reading is over 150 ms. It classifies **MEDIUM** when EWMA is at least 250 ms or the slope is at least 35 ms per sample. Otherwise it classifies **LOW**.

Risk needs two bad readings to rise and three good readings to fall; risk changes also have a 6-second cooldown. The predictor explains its decision in plain English. It uses no AI: it runs in the browser in under a millisecond, works offline, is explainable, and costs nothing to run.

## Offline orders

Each checkout has an order ID used as an **idempotency key**. Retries reuse that ID so a repeated request does not create a second order.

The queue retries retryable server failures after 1, 2, and 4 seconds using the same ID. It queues orders only after a real network failure; slow responses and HTTP 5xx responses are not saved as offline orders. Queued orders are stored in IndexedDB and can survive a page reload.

When a new queue instance flushes, a stored order left in `sending` is returned to `queued` and can be retried. Orders older than 48 hours require user confirmation before sending.

## Results

**Every measurement below is from a single run and is approximate.** The simulator figures are from the scripted 15-second tunnel-drop scenario, with a fixed seed and the real project photo file sizes. It counts response bytes from the bodies; probe requests are reported separately.

| Test | Result |
| --- | --- |
| **A. Simulator — degraded-window median page load** | Standard 2.9 s; Pro 1.6 s. (single run, approximate) |
| **A. Simulator — transferred data** | Standard 595.4 KB; Pro 476.6 KB, about 20% less. (single run, approximate) |
| **A. Simulator — checkout** | Standard order LOST; Pro order saved and synced. (single run, approximate) |
| **A. Simulator — prediction and page views** | Pro raised HIGH 2.8 s before the connection dropped; failed page views were 2 for Standard and 2 for Pro. (single run, approximate) |
| **A. Simulator — probes and photo sizes** | Pro sent 10 probe requests, reported separately with tiny bodies. Total project images: 365.7 KB HD and 32.1 KB lite. (single run, approximate) |
| **B. Chrome DevTools — Slow 4G, returning visitor** | After the same three product pages were browsed, with “Disable cache” ticked: Standard transferred 410 kB; Pro transferred 7.5 kB. (single run, approximate) Pro’s images came from the service worker’s saved copies, not the browser cache, so this is a returning-visitor result. |
| **C. Chrome DevTools — idle on Slow 4G** | Over about 2 minutes: Standard transferred 21.8 kB while polling every 5 seconds; Pro transferred 6.8 kB with polling paused and small probes. (single run, approximate) |
| **D. Chrome DevTools — first visit on Slow 4G** | Standard transferred 759 kB and was ready in 1.7 s; Pro transferred 873 kB (about 15% more) and was ready in 2.9 s. (single run, approximate) Pro uses extra data and time to save pages and lite images for later. |
| **E. Chrome DevTools — Offline** | The Pro banner reached HIGH in under 1 s; recovery to LOW took about 9 s because recovery requires three good readings. (single run, approximate) |
| **F. Automated checks and accessibility** | Pro mobile Lighthouse accessibility score: 100. Automated tests passing: 87. (single run, approximate) |

These are individual measurements, not a guarantee of results on every device or connection.

## Honest limitations

- Checkout confirmations are stored in server memory and are mocked. Serverless instances do not share that memory.
- A first visit costs extra data and takes about 1 second longer in the measured run.
- Offline page use needs at least one earlier online visit so the service worker can save content.
- If the signal collapses very quickly, Pro can still fail some page views.
- The simulator uses a scripted scenario. The Chrome DevTools measurements above are the independent check.
- Standard also receives Next.js link prefetching; Pro adds network-aware prefetching.
- Brave may hide the browser connection type, so that hint can be unavailable.
- Next.js reports an Edge-runtime deprecation warning for `/api/ping`; it does not prevent the app from building or running.
- Predictor thresholds were selected by testing. They were not trained on a dataset.

## Scalability and next steps

- Consider pre-saving pages only while risk is LOW.
- Explore sharing anonymous network-quality information between users.
- Replace in-memory order confirmation storage with a real database.
- Use a hosted queue for reliable order processing across server instances.

## Tech stack and how to run on Windows

The project uses Next.js, React, TypeScript, Tailwind CSS, and Recharts. The queue uses `idb-keyval`. The exact required Node.js version is **TODO**; `package.json` does not pin one.

In PowerShell, from the repository root:

```powershell
npm install
npm run dev
```

Open `http://localhost:3000`. To check a production build, run:

```powershell
npm run build
npm run start
```

Run the automated Node tests with the production server available. In a second PowerShell window, from the repository root:

```powershell
$env:BASE_URL = "http://localhost:3000"
node --test scripts/test-*.mjs
```

The page smoke test (`scripts/test-pages.mjs`) needs the server. `package.json` does not define an `npm test` command. The project’s lint command is:

```powershell
npm run lint
```

Set the environment variables in the local environment or Vercel project settings:

- `NEXT_PUBLIC_SMART_MODE=true` enables Pro; set it to `false` for Standard.
- `NEXT_PUBLIC_OTHER_MODE_URL` points the navbar to the other deployment.

Both Vercel deployments use this same repository. Create two Vercel projects from it, set `NEXT_PUBLIC_SMART_MODE` to `true` in the Pro project and `false` in the Standard project, and set each project’s other-mode URL to the other deployment.

## Credits

Product photos are from Pexels and Wikimedia Commons. See [`CREDITS.md`](CREDITS.md) for source pages, photographers, and licences.

Built with AI coding assistants (GitHub Copilot, Claude, Gemini); I designed, tested and can explain every part.

## README completion report

Sections included: Title and registration, Live links, What it does, How it works, The predictor, Offline orders, Results, Honest limitations, Scalability and next steps, Tech stack and how to run on Windows, Credits.

TODO items left:

- Replace `[YOUR REGISTRATION ID]` with the assigned registration ID.
- Add the demo video link.
- Confirm and document the supported Node.js version; `package.json` currently does not specify it.
