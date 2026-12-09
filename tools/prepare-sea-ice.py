"""Convert the NSIDC G02135 v4.0 monthly Arctic extent polygons to Boreal's WGS 84 series."""
import calendar
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
import math
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile

from pyproj import Transformer
import shapefile
from shapely import make_valid, segmentize
from shapely.geometry import Polygon, shape
from shapely.geometry.polygon import orient

YEAR = 2024
ARCHIVE = 'https://noaadata.apps.nsidc.org/NOAA/G02135/north/monthly/shapefiles/shp_extent'
OUTPUT = Path(__file__).resolve().parents[1] / 'apps/studio/static/geography/arctic-sea-ice-2024.json'
BOUND = 10_000_000
# EPSG:3411 places 0° and 180° on the diagonal x + y = 0.
EAST = Polygon([(BOUND, -BOUND), (BOUND, BOUND), (-BOUND, BOUND)])
WEST = Polygon([(-BOUND, BOUND), (-BOUND, -BOUND), (BOUND, -BOUND)])


def polygons(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type == 'Polygon':
        yield geometry
    elif geometry.geom_type in ('MultiPolygon', 'GeometryCollection'):
        for part in geometry.geoms:
            yield from polygons(part)


def lonlat(transform, xy, dateline):
    x, y = xy
    lon, lat = transform.transform(x, y)
    if abs(x + y) < 1e-5:  # Keep each side of the date line in its own longitude range.
        lon = dateline if y > 0 else 0
    return [round(lon, 6), round(lat, 6)]


def ring(transform, geometry, dateline):
    vertices = list(geometry.coords)[:-1]
    points = []
    for index, xy in enumerate(vertices):
        if math.hypot(*xy) < 1e-6:
            # A pole has no unique longitude. Preserve both sides of the corner.
            for adjacent in (vertices[index - 1], vertices[(index + 1) % len(vertices)]):
                points.append([lonlat(transform, adjacent, dateline)[0], 90])
        else:
            points.append(lonlat(transform, xy, dateline))
    points.append(points[0])
    if any(abs(a[0] - b[0]) > 180.000001 for a, b in zip(points, points[1:])):
        raise ValueError('An output ring still crosses the date line')
    return points


def observation(month):
    directory = f'{month:02}_{calendar.month_abbr[month]}'
    filename = f'extent_N_{YEAR}{month:02}_polygon_v4.0.zip'
    with urlopen(f'{ARCHIVE}/{directory}/{filename}', timeout=30) as response:
        raw = response.read()
    with ZipFile(BytesIO(raw)) as archive:
        files = {Path(item).suffix: archive.read(item) for item in archive.namelist()}
    transform = Transformer.from_crs(files['.prj'].decode(), 'EPSG:4326', always_xy=True)
    reader = shapefile.Reader(shp=BytesIO(files['.shp']), shx=BytesIO(files['.shx']))
    features = []
    for original in reader.iterShapes():
        projected = make_valid(shape(original.__geo_interface__))
        for polygon in polygons(projected):
            parts = [
                (part, longitude)
                for half, longitude in ((EAST, 180), (WEST, -180))
                for part in polygons(polygon.intersection(half))
            ]
            if not math.isclose(sum(part.area for part, _ in parts), polygon.area, rel_tol=1e-10):
                raise ValueError(f'Date line split changed the projected area in {filename}')
            for part, longitude in parts:
                part = orient(segmentize(part, 25_000))
                coordinates = [ring(transform, boundary, longitude) for boundary in (part.exterior, *part.interiors)]
                features.append({
                    'type': 'Feature',
                    'geometry': {'type': 'Polygon', 'coordinates': coordinates},
                    'properties': {}
                })
    if not features:
        raise ValueError(f'No extent polygons in {filename}')
    return {
        'start': f'{YEAR}-{month:02}-01',
        'end': f'{YEAR if month < 12 else YEAR + 1}-{month % 12 + 1:02}-01',
        'label': f'{calendar.month_name[month]} {YEAR}',
        'data': {'type': 'FeatureCollection', 'features': features},
    }


def main():
    with ThreadPoolExecutor(max_workers=6) as pool:
        observations = list(pool.map(observation, range(1, 13)))
    series = {
        'type': 'GeographicSeries', 'kind': 'fill',
        'credit': 'NSIDC Sea Ice Index v4 · G02135', 'observations': observations,
    }
    OUTPUT.write_text(json.dumps(series, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f'{len(observations)} monthly Arctic extent snapshots, {OUTPUT.stat().st_size:,} bytes')


if __name__ == '__main__':
    main()
