# Desktop builds and FFmpeg

## Build targets

Use a native build host or a supported cross-compilation configuration. See the platform prerequisites and packaging guides for signing and installer dependencies. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) · [Tauri distribution](https://v2.tauri.app/distribute/)

| Target | Bundle | Validation |
| --- | --- | --- |
| macOS Apple Silicon | `.app` and optionally DMG | Local Apple Silicon build, native project round trip and 4K ProRes export |
| macOS Intel | DMG | GitHub build target |
| Windows x86-64 | NSIS setup | GitHub build target |
| Linux x86-64 | AppImage and deb | GitHub build target |

The [Desktop builds workflow](../.github/workflows/desktop.yml) builds all four targets on pull requests and pushes to `main`. Open its **Artifacts** section to download installers. Version tags (`v*`) and manual runs from `main` with **Sign and notarize macOS installers** enabled also produce Developer ID-signed, notarized macOS installers. GitHub verifies the app signature, Gatekeeper assessment, and stapled notarization ticket before uploading the signed DMG.

Mac signing uses the `desktop-release` environment with `APPLE_CERTIFICATE` (base64 PKCS#12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, and `APPLE_API_PRIVATE_KEY` (base64 PKCS#8). The default local build uses an ad hoc signature. Windows installers and Linux packages use the unsigned build jobs.

Rust owns native project file access and encoder processes. The application uses native dialogs. Development needs Node/npm and Rust, and a normal release launch uses the bundled program and WebView. The macOS deployment needs a WebKit version compatible with the frontend’s JavaScript and Canvas APIs.

## Encoders

Boreal looks for `ffmpeg` and `ffprobe` in an `encoders` directory under the application resource directory, then macOS Homebrew locations and the process PATH. Windows binaries end in `.exe`. The browser omits native video encoding. Default desktop bundles rely on a local FFmpeg installation and include no third-party encoder binaries. Test the selected distribution with this repository’s Cargo encoder test.

The ProRes preset uses FFmpeg’s `prores_ks` encoder at profile 4 and requests 16-bit alpha storage. The input PNGs carry 8-bit alpha. H.264 uses `libx264`, an opaque composite, and 4:2:0 chroma. Both outputs are inspected with ffprobe for codec, dimensions, duration, frame rate and frame count. ProRes also requires an alpha pixel format. Video output requires even dimensions.

For a self-contained distribution, build or obtain a matching FFmpeg and ffprobe pair for every OS and architecture. Add an encoder folder to the Tauri build with a resource mapping in a packaging-specific override. For example, a macOS release pipeline can stage executable files in `src-tauri/encoders/` and use a merge config such as:

```json
{
  "bundle": {
    "resources": {
      "encoders/": "encoders/"
    }
  }
}
```

Pass the override with `npm run desktop:build -- --config /absolute/path/to/release-tauri.conf.json`. Check that the installed resource directory includes the files and any required runtime libraries. Sign and notarize the executables with the app as appropriate.

FFmpeg’s license depends on build options and linked components. A build using `libx264` generally enables GPL components. Before redistributing binaries, record configure flags and version, provide the corresponding source and required notices, and check platform, codec and distribution obligations. [FFmpeg license and legal considerations](https://ffmpeg.org/legal.html)

## Export workspace and alpha verification

Native video rendering streams one PNG at a time to FFmpeg over a pipe. It stages only the encoded video and encoder log beside the destination, with 64 MiB free required to start. Enough free space for the finished movie is still required. The encoder reports disk errors and failed jobs are discarded. PNG sequence exports still reserve space for the individual frames. Once validated, the completed output is moved into place without overwriting existing paths or requiring hard links. On volumes without exclusive rename support, such as macOS exFAT, the exporter instead copies the finished video to an exclusively created file and removes an incomplete copy if publication fails. That fallback needs space for a second copy of the encoded video. Cancellation stops FFmpeg and cleans its temporary workspace. After a crash, orphaned `.boreal-render-*` folders can be removed once the corresponding render is inactive.

Use a timeline configured for the shot’s frame rate when importing a PNG sequence. For ProRes, use the editor’s straight-alpha interpretation and check playback over both dark and light plates. The browser and native tests inspect transparent output at the pixel level. The Apple Silicon smoke test exported 240 consecutive UHD frames at 24 fps. ffprobe reported 10.000 seconds and a ProRes 4444 alpha pixel format. A frame from that MOV was composited over light and dark plates for inspection. Rasterization, text metrics and antialiasing can differ between WebView implementations.
