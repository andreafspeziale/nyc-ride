<div align="center">
  <p>
    <a href="https://bikenyc.netlify.app/">
      <img src="./assets/nyc-ride-header.webp" width="960" alt="Aerial view of Manhattan in Bike Around NYC, with neighborhoods and landmarks labeled" />
    </a>
  </p>
  <h1>NYC Ride</h1>
  <p>
    A Chrome extension for <a href="https://bikenyc.netlify.app/">Bike Around NYC</a>.<br>
    Track your rides, discover new streets, and follow directions on the game’s minimap.<br>
    How I built it: <a href="https://spznrf.dev/blog/the-one-where-deepseek-rides-a-bike"><i>The One Where DeepSeek Rides a Bike</i></a>.
  </p>
  <p>
    <a href="https://github.com/andreafspeziale/nyc-ride/releases/latest"><img src="https://img.shields.io/github/v/release/andreafspeziale/nyc-ride?label=stable" alt="Latest stable release" /></a>
    <a href="https://github.com/andreafspeziale/nyc-ride/actions/workflows/test.yml?query=branch%3Adevelop"><img src="https://img.shields.io/github/actions/workflow/status/andreafspeziale/nyc-ride/test.yml?branch=develop&amp;label=CI" alt="CI on develop" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/github/license/andreafspeziale/nyc-ride" alt="License" /></a>
  </p>
</div>

## Installation

1. Download and extract `nyc-ride-v*.zip` from **Assets** on the [latest release](https://github.com/andreafspeziale/nyc-ride/releases/latest). The **Source code** archives are not installable.
2. Open `chrome://extensions`, turn on **Developer mode**, and click **Load unpacked**.
3. Select the extracted folder containing `manifest.json`. Pin NYC Ride from Chrome’s **Extensions** menu to keep the wheel icon visible.

> [!TIP]
> To update, replace the files in the **same folder**, click **Reload** on the extension card, then reload your game tabs. A different folder can give the extension a new ID, so your saved progress may not appear.

<details>
<summary>Build the ZIP from source</summary>

Use the [Bun](https://bun.com/) version in [package.json](package.json). From the project root, run:

```sh
bun install --frozen-lockfile
bun run build
```

Extract the ZIP from `dist/` and follow the installation steps above. You don’t need Bun to install a built ZIP.

</details>

## How to use?

https://github.com/user-attachments/assets/c3163a39-c82b-419f-9b92-20e3d730e56a

1. Open [Bike Around NYC](https://bikenyc.netlify.app/), get on the bike, and click the wheel icon. The **ON** badge appears when NYC Ride connects to the minimap. Click again to pause tracking and hide the overlay. Reloading the game turns NYC Ride off.
2. Ride a block, then ride it again. **Ridden** counts the distance both times and resets when you reload the game. **Explored** counts each stretch of street once, even across rides.
3. Choose **Go to address** and type a Manhattan address or a fragment like `90 Bed`. Click a suggestion or use the arrow keys and `Enter`. You can also enter a full address with a ZIP code, such as `90 Bedford Street, New York, NY 10014`.
4. Follow the amber line and turn instructions on the game’s minimap. **Clear route** removes the directions.

Routes follow the game’s traffic directions, including marked bike lanes that allow riding against traffic. Streets with no known direction are treated as two-way. This is not real-world navigation. Search covers Manhattan only. It doesn’t support apartment numbers or every street alias.

## Agent riding (experimental)

A coding agent can use WebMCP to read directions and control the bike. **The agent decides how far to ride and when to turn.** Setting a destination alone won’t move the bike. You don’t need WebMCP or Browse to ride manually.

DeepSeek V4.1 Flash in Pi + Browse sets off from Perry Street (3:00).

https://github.com/user-attachments/assets/3d6b8384-62c1-40fb-b7c0-23a893a2c983

<details>
<summary>More from the ride: Sixth Avenue and the arrival</summary>

**“Tenet” on 6th Avenue (0:11)**

https://github.com/user-attachments/assets/10343db3-3c8f-4276-a91a-929fcbf43d70

**Arriving at 302 5th Avenue (1:21)**

https://github.com/user-attachments/assets/134f5a15-5188-4e75-91f9-2af8a6b21e10

</details>

1. Enable `chrome://flags/#enable-webmcp-testing` and relaunch Chrome. We recommend a separate profile. Load NYC Ride and connect [Browse](https://github.com/anomalyco/browse) in the same profile.
2. Get on the bike, turn on NYC Ride, and click the robot next to **Go to address** yourself. It lights up when enabled. If Chrome doesn’t expose WebMCP, the robot won’t appear.
3. Share the game tab with your agent, keep it visible, and ask the agent to ride to a Manhattan address using Browse’s WebMCP tools.

> [!IMPORTANT]
> To take over, press `Esc` or click the robot again. This disables the tools and releases held keys. **It does not brake the bike.** You must opt in again after a reload.

Outside the navigation controls, `W`/`A`/`S`/`D`, arrow keys, `Space`, and `X` also take over. Typing in the address field or using a gamepad does not. Hiding the tab interrupts the current movement without revoking access.

<details>
<summary>WebMCP controls and Pi + Browse prompt</summary>

- `set_destination` plans a route. `ride_status` reports the bike’s state and current guidance.
- `ride_move` takes a distance in whole meters (0–80). It doesn’t steer and may stop early. Check the distance traveled and the stop reason. It brakes by default. Use `meters: 0` to brake now, `finish: "roll"` to approach a turn, or `finish: "cruise"` only if you’ll continue immediately on a clear straight.
- `ride_turn` steers relative to the bike. Positive angles turn right, negative angles left. In the guidance, `degrees` is the angle between roads; `exitHeadingErrorDegrees` measures how far the bike still needs to rotate to face the outgoing road.
- `ride_step` holds raw game keys (`W`, `A`, `S`, `D`) for up to 3 seconds. Releasing `W` is not braking. To brake to a stop, use `ride_move` with `meters: 0` instead of holding `S`.

While navigation reports arrival, movement commands brake instead of moving the bike past the destination.

Example prompt for Pi + Browse. Replace `302 5th Avenue` in both places before sending.

```text
Task: Ride the NYC bike game in the lent browse tab to 302 5th Avenue, Manhattan.

Rules:
- Don't reload, teleport or change the game state. Keep the tab visible.
- In ONE codemode script: read the skill with
  tools.read_mcp_resource({server:'browse', uri:'skill://browse/SKILL.md'})
  and get the tab from tools.mcp__browse__tabs({action:'list'}). Don't use the read tool for skill:// URIs.
- All game calls: browse.webmcp({action:'call',name,input,timeout:25000}) inside
  tools.mcp__browse__execute({tab, code}). Never pass undefined values.

Setup: set_destination once, then ride_status.

Driving loop (one codemode script, re-calling execute for ~25 s per batch, carrying state;
never hand back to the model mid-ride):
- Stop if: arrived, !canRide, guidance.kind !== 'route', movementInProgress.
- d = maneuver.meters. Prefer few, long moves; keep speed up.
  - Straight / no turn ahead (incl. the final leg to the destination):
    ride_move {meters: min(80, round(d)), finish: d > 80 ? 'cruise' : 'roll'}. Arrival is detected by the game.
  - Left/right turn, d > 25: ride_move {meters: min(80, round(d-12)), finish:'cruise'}
    (merge leftovers: if d-12 < 15 skip straight to the roll step).
  - Left/right turn, 4 < d ≤ 25: ride_move {meters: round(d-3), finish:'roll'} (one move, no extra hops).
  - Turn imminent (d ≤ 4) and turnReadiness==='ready' and |exitHeadingErrorDegrees| > 8:
    ride_turn {degrees: round(exitHeadingErrorDegrees)}, then immediately ride_move cruise on the new street.
  - Turn imminent but too-slow: ride_move {meters:3, finish:'roll'}; too-fast: ride_move {meters:2, finish:'roll'}.
  - On straights, if |headingErrorDegrees| > 12 and ready: ride_turn to correct.
  - Turn-around: reassess from ride_status. Ignore maneuver.degrees.
- Never brake between batches or before turns; brake (ride_move {meters:0}) only at the end:
  arrival, unrecoverable error, or handback.
- After a failed action: ride_status once, change approach, never repeat the same request in
  the same state. If unrecoverable, brake and ask me to take over.

Arrival: brake to a full stop, confirm speedMps === 0 with ride_status.

Reply: only "Arrived at 302 5th Avenue." (or, on failure, one line saying where it stopped and why).
No log, no explanation.
```

</details>

## Privacy and data

- **Addresses.** NYC Ride searches a bundled [NYC Open Data AddressPoint](https://data.cityofnewyork.us/City-Government/AddressPoint/uf93-f8nk) snapshot offline. The dataset is provided by the NYC Office of Technology and Innovation. The extension doesn’t save searches or use an external geocoder. With agent riding enabled, your agent can read the destination and bike position. The game, Browse, and your agent handle their own network traffic.
- **Progress.** The `storage` permission lets NYC Ride save exploration progress and the debug preference in your Chrome profile. Progress merges across tabs on the same game domain and map version. Older saves are imported without changing the originals.
- **Debug logging** is off by default. Enable it in `chrome://extensions` → NYC Ride → **Details** → **Extension options**, then return to the game tab. In DevTools → **Console**, enable **Verbose** and filter for `NYC Ride trace`. These local traces include tool timings, in-game coordinates, and street names, not your prompt or typed address. The extension doesn’t save or upload them.

<details>
<summary>Refresh the address index</summary>

Suggestions use a street directory. House numbers are grouped by the first character of the normalized street name. Both come from the same [snapshot](extension/data/provenance.json), subject to the [NYC Open Data terms of use](https://data.cityofnewyork.us/stories/s/Terms-of-Use/k9k7-3cje/).

With Bun and network access, build into a new directory:

```sh
bun run build:addresses --output "/tmp/nyc-ride-addresses-$(date +%Y%m%d-%H%M%S)"
```

Review the new provenance and counts before replacing [extension/data/](extension/data/) as a unit. Rebuild the extension to use the new index.

</details>

## Stay in touch

- Author - [Andrea Francesco Speziale](https://x.com/andreafspeziale)

## License

NYC Ride's code is [MIT licensed](LICENSE). This license does not cover the [bundled address data](extension/data/provenance.json) or the [Bike Around NYC game](https://bikenyc.netlify.app/).
