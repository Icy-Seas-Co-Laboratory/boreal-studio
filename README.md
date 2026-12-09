# Boreal Studio

Boreal Studio is Icy Seas Co-Laboratory’s desktop editor for Arctic cartography and geographic motion graphics. Draw a route across a true polar projection, animate it with a camera, and export an overlay for your editing timeline. The starter maps and both editable examples are bundled for offline use.

## Run

Use Node.js 24 and npm. Desktop development also requires Rust and the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run dev
```

Open [the local editor](http://127.0.0.1:1420). For the native window and video exports, run `npm run desktop:dev`. Install FFmpeg and ffprobe with `prores_ks` and `libx264` for the two video formats. PNG stills and sequences work without an encoder.

## Make a 4K Arctic overlay

1. Choose **New project** in the toolbar. The default shot is UHD 4K at 24 fps, 15 seconds long, with Arctic Polar Stereographic and a transparent background. Use the layer eyes to control coastlines, labels, the Arctic Circle, land, and the graticule.
2. Select **Draw route** in the viewport, click at least two waypoints, and choose **Finish route**. Use the inspector to adjust the amber stroke or replace the color. Choose **Edit waypoints** to drag points, insert one after the selected waypoint, or delete it. The route keeps its animation and style.
3. In the route inspector, leave **Duration** at 10 seconds and click **Apply Draw On**. The animation follows distance along WGS 84 geodesics. Select **Camera → Animation → Animate zoom in** for a smooth move. To set a custom move, use the diamonds next to camera properties at different playhead positions.
4. Scrub the ruler or press Space to preview. The flags set the work area and the loop control toggles repetition. Save a `.boreal` file using the toolbar. On desktop, later saves write back to that file, including after opening it by drag-and-drop or restoring autosave. Choose **Save as…** to select a different location.
5. Choose **Export**. Select **PNG sequence** or **ProRes 4444 MOV** in the desktop app. A browser sequence downloads as a ZIP. Choose a render pass to export only a specific layer or group. Use the shot rate from `sequence.json` when importing image sequences into an editor.

The project menu includes **Arctic Expedition** and **Alaska Locator**. Arctic Expedition opens by default, and **Save Arctic Expedition copy…** saves a fresh copy from any project. The [standalone project](assets/examples/Arctic%20Expedition.boreal) also ships in the desktop bundle’s `examples` resources. The Sources tab offers bundled Natural Earth datasets. In Assets, import WGS 84 GeoJSON, a geographic series JSON file, or a comma-delimited route CSV with `longitude` and `latitude` columns in travel order.

## Arctic sea ice showcase

Open **Arctic Sea Ice 2024** from the project menu. The 12-second composition shows one month per second, from January to December. Scrub the **Geographic time** track to compare the monthly extent. Select the ice layer to recolor it or toggle **Label in render**. **Save Arctic Sea Ice copy…** makes an editable copy, and the desktop bundle also includes the [standalone project](assets/examples/Arctic%20Sea%20Ice%202024.boreal) and its offline data.

The data describes monthly sea ice extent. The animation changes between published observations at month boundaries. Read the [geographic series format and source notes](docs/geographic-catalog.md#time-series).

## Build and verify

```sh
npm run check
npm test
npx playwright install chromium
npm run test:e2e
cargo test --manifest-path apps/studio/src-tauri/Cargo.toml
cargo test --manifest-path apps/studio/src-tauri/Cargo.toml -- --include-ignored
npm run build
npm run desktop:build
```

The second Cargo command includes the integration test that encodes ProRes and H.264 with local FFmpeg and decodes the ProRes alpha channel. Static browser output is in `apps/studio/build`. Serve the directory at a site root over HTTPS, or on localhost for development, to enable browser offline caching. Desktop bundles are written under `apps/studio/src-tauri/target/release/bundle`. Use `npm run desktop:build -- --bundles app` for a macOS application bundle.

## Feature status

This release implements the projected 2D editor, offline vector cartography, annotations and routes, versioned projects, shot editing, and deterministic PNG and native video export. See the [architecture and roadmap](docs/architecture.md), [catalog specification and attribution](docs/geographic-catalog.md), and [desktop and encoder packaging notes](docs/desktop.md).
