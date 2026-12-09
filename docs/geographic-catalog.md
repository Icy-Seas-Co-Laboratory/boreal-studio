# Geographic catalog

The starter catalog is in `apps/studio/static/geography`. It works as static files and ships within the browser build and desktop application. Serve a folder with its `catalog.json` and relative assets from any HTTP service or object store. Set the directory’s manifest URL in **Sources → Custom catalog URL**. Cross-origin hosts must allow browser CORS access to the manifest and the assets. Desktop custom catalog endpoints use HTTPS or loopback HTTP.

## Manifest v1

`catalog.json` has `schemaVersion: 1` and an `entries` array. The [bundled manifest](../apps/studio/static/geography/catalog.json) is a working example.

| Entry | Meaning |
| --- | --- |
| `id`, `version` | Stable dataset name and immutable version |
| `name`, `description`, `category` | Search and display metadata |
| `coverage`, `scale` | Human-readable region and cartographic scale |
| `kind`, `crs` | `fill`, `line` or `label` and `EPSG:4326` |
| `license`, `attribution`, `source` | License and provenance for publishing and crediting |
| `asset`, `bytes`, `sha256` | Relative or HTTP(S) GeoJSON URL, exact byte size and hex SHA-256 |
| `renderers`, `dependencies` | `["projected"]` and `[]` in this release |
| `temporal` | Optional boolean identifying a geographic series asset |

GeoJSON files are RFC 7946 FeatureCollections in longitude/latitude order. Label data uses point geometry and optional `name` and `rank` fields. Assets are checked against their pinned size and SHA-256 before use. The browser and desktop WebView use memory and Cache Storage when available. Offline use of a remote layer depends on an accessible cached catalog and asset. Source downloads report byte progress and can be cancelled. **Clear remote cache** removes cached remote downloads while leaving project assets and bundled geography available. A remote catalog may contain additional compatible datasets. A custom catalog cannot replace an identical bundled identifier/version pair.

## Time series

A geographic series is a JSON file with type `GeographicSeries` and one layer `kind` shared by all observations. Each observation contains a UTC start date, an exclusive UTC end date, and a WGS 84 GeoJSON FeatureCollection. Intervals must be sorted and may have gaps. The renderer uses the covering observation at the shot’s evaluated geographic date. Empty coverage stays empty, and the geometry changes at an observation boundary. For a new series, put **Composition → Geographic time** on the first observation and add date keyframes. Select the series layer to display the active period in the Inspector or include its label and source credit in the render.

Import a JSON series through **Assets → Import geography…** to embed the observations in the project. A catalog can serve the same file by marking its entry `temporal: true`.

```json
{
  "type": "GeographicSeries",
  "kind": "fill",
  "credit": "Example observation source",
  "observations": [
    {
      "start": "2024-01-01",
      "end": "2024-02-01",
      "label": "January 2024",
      "data": { "type": "FeatureCollection", "features": [] }
    }
  ]
}
```

## Bundled data and attribution

| Geography | Publisher | Version and scale | Redistribution |
| --- | --- | --- | --- |
| Land, coastlines, rivers, lakes and national boundaries | Natural Earth | v5.1.2, 1:50 million | Public domain |
| Alaska administrative outline | Natural Earth | v5.1.2, 1:50 million, Alaska subset | Public domain |
| Populated places | Natural Earth | v5.1.2, 1:110 million | Public domain |
| Arctic monthly sea ice extent polygons | NOAA@NSIDC Sea Ice Index | G02135 v4.0, January–December 2024, 25 km source grid | Source citation required |
| Graticule and polar circles | Boreal Studio | Generated from constant longitude/latitude intervals | Generated geometry |
| Regional label anchors and expedition waypoints | Boreal Studio | Manually placed editorial labels and illustrative waypoint locations | Authored for the examples |

Natural Earth recommends the credit **Made with Natural Earth**. Its source files are pinned at the v5.1.2 release. The build script copies their geometry and retains the name and ranking fields used by Boreal. [Natural Earth terms](https://www.naturalearthdata.com/about/terms-of-use/) · [Natural Earth v5.1.2](https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2)

Run `node tools/build-catalog.mjs` to recompute checksums from the bundled files. Run it with `--refresh` to retrieve the pinned source files and rebuild the starter catalog. Release data should carry an immutable version. New scientific assets will also need temporal coverage, vertical datums and any product-specific notices.

### Arctic sea ice extent, 2024

The showcase uses the archived Northern Hemisphere monthly extent polygon shapefiles for January through December 2024. The conversion tool splits polygons at the longitude boundary in the source projection, densifies long segments, and reprojects the original polar stereographic geometry (EPSG:3411) to WGS 84 longitude and latitude. It keeps the published extent geometry and does not derive ice concentration or infer shapes between observations. Attribution is embedded in the project and the rendered date caption. [NSIDC dataset and citation](https://nsidc.org/data/g02135/versions/4) · [Source shapefile archive](https://noaadata.apps.nsidc.org/NOAA/G02135/north/monthly/shapefiles/shp_extent/)

To reproduce the bundled series, install `pyshp`, `pyproj`, and `shapely` in a Python environment, run `python tools/prepare-sea-ice.py`, then run `node tools/build-catalog.mjs` to update the asset checksum.
