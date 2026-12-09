# Architecture and implementation status

## Data flow

```text
.boreal project ──► schema validation ──► shot ──► evaluated state at frame n
                 catalog references ──► verified vector assets ──┘
                                       projected Canvas 2D renderer
                                               │           │
                                         preview canvas    detached export canvas
                                                           │
                                                   PNG / native FFmpeg
```

| Location | Responsibility |
| --- | --- |
| `packages/scene` | Versioned project and scene schema, style defaults, presets, and example factories |
| `packages/animation` | Rational frame timing, deterministic property sampling, easing and keyframe edits |
| `packages/geography` | EPSG transforms, viewport inverses, ellipsoidal geodesics, catalog integrity and source resolution |
| `packages/renderer` | Projected renderer interface, projected path cache, and Canvas 2D composition |
| `packages/project` | Serialization, validation errors and schema migration |
| `apps/studio/src` | SvelteKit editor, local/browser platform adapter, playback, and PNG/render orchestration |
| `apps/studio/src-tauri` | Native file access, atomic saves, render workspace, cancellation, FFmpeg and validation |

## Project schema

A `.boreal` file is UTF-8 JSON. Version 1 contains a project ID, name, active shot ID, shots, embedded assets, and attribution strings. Each shot specifies resolution, rational frame rate, integer frame count, background, projection, camera, layers and keyed properties. Imported vector data lives in the assets map, keyed by JSON-encoded `[sourceId, version]`. Built-in and external datasets reference a pinned catalog ID and version. Layers and tracks use stable IDs and groups can contain one level of layers. Earlier single-shot version 0 documents with a `shot` field migrate to the shots array on open. Other schema versions report a descriptive error.

Save writes the validated project and uses a sibling temporary file on desktop. Recovery is a separate, debounced local snapshot. It never overwrites the explicitly saved project. Projects have a 50 MiB file limit. Browser/WebView storage quotas can prevent recovery for a large embedded dataset, which is surfaced in the status bar.

## Projections and render adapter

The same Canvas adapter draws the preview and detached export. It projects longitude and latitude with proj4js for EPSG:3413, 3031, 3338, 4326, 3857 and 8857. It keeps the WGS 84 geometry separate, caches projected paths, clips wrapped planar polygons at the antimeridian, and splits planar lines at the seam. Routes are densified with GeographicLib WGS 84 geodesics. The tests compare polar and Alaska control points against PROJ results. Alaska Albers uses the default approximate WGS 84 to NAD83 transformation, suitable for the generalized source data. The polar presets can show context outside the official area of use. Opposite poles are bounded to avoid a stereographic singularity. This renderer targets cartography and illustration from regional and global vectors. [EPSG:3413](https://epsg.io/3413) · [EPSG:3338](https://epsg.io/3338) · [Proj4js](https://proj4js.org/)

MapLibre GL JS 6.21.0 was available during implementation. Its custom planar CRS interface can display tiles prepared in that CRS. Boreal uses a dedicated Canvas adapter for the first release so the same code directly projects bundled and edited vectors, places annotations, and emits alpha at full output resolution without tile or GPU readiness dependencies. The adapter exposes its capabilities and can coexist with future tile and globe adapters. [MapLibre custom CRS guide](https://maplibre.org/maplibre-gl-js/docs/guides/custom-crs/)

## Animation and export

Playback selects an integer frame from elapsed clock time and may skip frames under load. Export visits every frame in order. The exact timestamp for frame `n` is `n × denominator / numerator` seconds. The engine clamps the ends of keyed properties, linearly interpolates scalar and RGB values, wraps heading and longitude along the shorter angular arc, and offers hold and three easing choices. Geographic time is a separate UTC timestamp and can be keyed independently. For geographic series sources, the renderer selects the observation whose UTC interval covers that frame’s evaluated geographic time. The selected geometry is cached by snapshot and projection. Preview and export use the same selection, and a layer can render its observation label and source credit.

Export uses a separate canvas at output dimensions. PNG bytes carry straight alpha, while the canvas implementation handles premultiplication internally. Selection state, backdrop, preview controls and guides are outside the render surface. Native video encodes PNG frames as a bounded stream to FFmpeg at the exact rational frame rate. Native PNG sequences write numbered files to a temporary directory. Desktop output is validated before publication. Browser ZIP export is limited to 512 MiB.

## Remaining work

- Add a Cesium ellipsoidal globe, perspective camera and terrain adapter. Terrain flyovers, pitch, roll, globe orbit and integrated land/submarine elevation are unavailable.
- Add tiled vector and raster renderers, raster reprojection, PMTiles/COG and volume management. The current catalog is vector GeoJSON and best suited to lightweight regional or global layers.
- Verify licenses and datum alignment before shipping ArcticDEM, IBCAO, GEBCO, glacier, sea ice and remote sensing products. Ocean Depths and Planet to Region require those additional capabilities.
- Extend the animation editor with cubic Bézier handles, repeating tracks, camera splines and geodesic camera position tracks. Add shot transitions and inter-shot compositing.
- Expand drawing and compositing with screen-space titles, polygon tools, reference footage, blend modes, and finer rule-based label control. Additional import formats, SVG/EXR export, ProRes 422 and VP9 are unavailable.
- Add native file associations, richer crash recovery and per-device window/session preferences. Complete signed packaging and validation on Windows, Linux and Intel macOS.
