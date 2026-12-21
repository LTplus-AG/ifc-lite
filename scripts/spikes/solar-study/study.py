# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

"""Offline reference experiment. No alternate viewer loading or rendering path."""
import argparse
import hashlib
import json
import math
import time
from pathlib import Path

import ifcopenshell
import ifcopenshell.geom
from ifcopenshell.util.placement import get_axis2placement, get_local_placement, get_mappeditem_transformation
import numpy as np
import pandas as pd
import pvlib
import trimesh
from trimesh.ray.ray_pyembree import RayMeshIntersector

UP = np.array([0., 0., 1.])


def unit(x):
    return x / np.linalg.norm(x)


def angle(dms):
    return sum(v / k for v, k in zip(dms, (1, 60, 3600, 3.6e9)))


def cap_normal(slab):
    solids = [item for rep in slab.Representation.Representations
              if rep.RepresentationIdentifier == 'Body' for item in rep.Items]
    placement = get_local_placement(slab.ObjectPlacement)
    for _ in range(32):
        if len(solids) != 1 or not solids[0].is_a('IfcMappedItem'):
            break
        mapped = solids[0]
        placement = placement @ get_mappeditem_transformation(mapped)
        solids = mapped.MappingSource.MappedRepresentation.Items
    if len(solids) != 1 or not solids[0].is_a('IfcExtrudedAreaSolid'):
        return None
    profile = get_axis2placement(solids[0].Position) if solids[0].Position else np.eye(4)
    normal = np.linalg.solve((placement @ profile)[:3, :3].T, UP)
    return unit(normal if normal[2] >= 0 else -normal)


def roof_face(points, step, cap=None):
    """Accept only an unbroken rectangular top. The two triangles must share a diagonal."""
    normals = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
    upward = normals[:, 2] > 1e-8
    if not upward.any():
        raise ValueError('Need an upward-facing roof top')
    directions = normals[upward] / np.linalg.norm(normals[upward], axis=1)[:, None]
    # A rectangular prism alone does not identify which pair of faces are caps.
    if cap is None and not np.allclose(directions, directions[0], atol=1e-8):
        raise ValueError('Ambiguous roof top without an IFC profile plane')
    normal = directions[0] if cap is None else unit(cap)
    alignment = directions @ normal
    # Only the profile plane identifies the cap for an oblique extrusion.
    top = upward.copy()
    top[upward] = np.isclose(alignment, 1, atol=1e-8, rtol=0)
    vertices = np.unique(points[top].reshape(-1, 3), axis=0)
    if top.sum() != 2 or len(vertices) != 4:
        raise ValueError('Need two triangles forming one rectangular top per roof slab')
    # Derive in-plane axes from the two legs, excluding the shared diagonal.
    triangle = points[top][0]
    edges = np.roll(triangle, -1, axis=0) - triangle
    legs = np.delete(edges, np.argmax(np.linalg.norm(edges, axis=1)), axis=0)
    reference = unit(np.cross(UP, normal)) if normal[2] < 1 - 1e-10 else np.array([1., 0., 0.])
    axes = legs / np.linalg.norm(legs, axis=1)[:, None]
    u = axes[np.argmax(np.abs(axes @ reference))]
    if u @ reference < 0:
        u = -u
    v = np.cross(normal, u)
    axes = np.stack([u, v])
    uv = vertices @ axes.T
    size = np.ptp(uv, axis=0)
    area = np.linalg.norm(normals[top], axis=1).sum() / 2
    diagonal = [p for p in points[top][0] if np.any(np.all(points[top][1] == p, axis=1))]
    if (np.ptp(vertices @ normal) > 1e-5 or not np.isclose(area, size.prod())
            or len(diagonal) != 2 or not np.isclose(np.linalg.norm(diagonal[1]-diagonal[0]), np.linalg.norm(size))):
        raise ValueError('Irregular roof face, refusing to sample outside its boundary')
    origin = axes.T @ uv.min(axis=0) + normal * (vertices[0] @ normal)
    nx, ny = np.ceil(size / step).astype(int)
    x, y = np.meshgrid((np.arange(nx)+.5)*size[0]/nx, (np.arange(ny)+.5)*size[1]/ny)
    samples = origin + x.reshape(-1, 1)*u + y.reshape(-1, 1)*v + normal*.003
    return dict(normal=normal, origin=origin, u=u, v=v, size=size, nx=int(nx), ny=int(ny),
                area=float(area)), samples


def model(path, step):
    f = ifcopenshell.open(str(path))
    site, = f.by_type('IfcSite')
    context, = [c for c in f.by_type('IfcGeometricRepresentationContext', include_subtypes=False)
                if c.CoordinateSpaceDimension == 3 and c.ContextType == 'Model']
    north = unit(np.array([*context.TrueNorth.DirectionRatios[:2], 0.]))
    if not np.isfinite(north).all():
        raise ValueError('Invalid true north')
    settings = ifcopenshell.geom.settings()
    settings.set(settings.USE_WORLD_COORDS, True)
    triangles, roofs = [], []
    for e in f.by_type('IfcElement'):
        if not e.Representation or e.is_a('IfcFeatureElement'):
            continue
        shape = ifcopenshell.geom.create_shape(settings, e)
        verts = np.array(shape.geometry.verts).reshape(-1, 3)
        faces = np.array(shape.geometry.faces, dtype=int).reshape(-1, 3)
        triangles.append(verts[faces])
        if e.is_a('IfcSlab') and e.PredefinedType == 'ROOF':
            face, pts = roof_face(verts[faces], step, cap_normal(e))
            roofs.append(({**face, 'name': e.Name or str(e.id()), 'id': e.GlobalId}, pts))
    if not roofs:
        raise ValueError('No IfcSlab with PredefinedType ROOF')
    return (angle(site.RefLatitude), angle(site.RefLongitude)), north, np.concatenate(triangles), roofs


def weather(path, site, north):
    # EPW intervals are in fixed local standard time. Use a common non-leap TMY year.
    w, meta = pvlib.iotools.read_epw(path, coerce_year=2025)
    expected = pd.date_range('2025-01-01', periods=8760, freq='h', tz=w.index.tz)
    if not w.index.equals(expected) or w.minute.nunique(dropna=False) != 1 or w.minute.iloc[0] not in (0, 60):
        raise ValueError('Expected one complete non-leap hourly EPW in chronological order')
    for key, low, high in [('dni', 0, 2000), ('dhi', 0, 2000), ('ghi', 0, 2000),
                           ('temp_air', -70, 70), ('wind_speed', 0, 60)]:
        if not w[key].between(low, high).all():
            raise ValueError('Missing or implausible EPW field: ' + key)
    lat, lon = site
    distance = 6371*math.acos(np.clip(
        math.sin(math.radians(lat))*math.sin(math.radians(meta['latitude'])) +
        math.cos(math.radians(lat))*math.cos(math.radians(meta['latitude'])) *
        math.cos(math.radians(lon-meta['longitude'])), -1, 1))
    if distance > 50:
        raise ValueError(f'Station is {distance:.1f} km from the site (spike limit 50 km)')
    sun = pvlib.solarposition.get_solarposition(w.index + pd.Timedelta(minutes=30), lat, lon,
                                               altitude=meta['altitude'])
    az, alt = np.radians(sun[['azimuth', 'elevation']].values).T
    rays = (np.outer(np.sin(az)*np.cos(alt), np.cross(north, UP)) +
            np.outer(np.cos(az)*np.cos(alt), north) + np.outer(np.sin(alt), UP))
    return w, rays, dict(station=meta['city'], wmo=meta['WMO_code'], source=meta['data_type'],
                         offset=meta['TZ'], distanceKm=round(distance, 2))


def visible(scene, pts, directions):
    # Keep temporary ray buffers bounded. No framebuffer, camera or depth-map dependencies.
    result = np.empty((len(pts), len(directions)), dtype=bool)
    for start in range(0, len(pts), 32):
        batch = pts[start:start+32]
        hits = scene.intersects_any(np.repeat(batch, len(directions), axis=0),
                                    np.tile(directions, (len(batch), 1)))
        result[start:start+len(batch)] = ~hits.reshape(len(batch), -1)
    return result


def sky_factor(scene, pts, normal, count=256):
    # Equal solid-angle quadrature, normalized to the analytic unobstructed isotropic sky.
    i = np.arange(count)
    z = (i+.5)/count
    az = i*np.pi*(3-np.sqrt(5))
    r = np.sqrt(1-z*z)
    rays = np.stack([r*np.cos(az), r*np.sin(az), z], axis=1)
    weights = (rays @ normal).clip(min=0)
    return (visible(scene, pts, rays) @ weights) / weights.sum() * (1+normal[2])/2


def layouts(face, hourly_power):
    # Two centred, flush grids. Integrate fractions of intersected cells, even at edges.
    width, height = face['size']
    x = np.linspace(0, width, face['nx']+1)
    y = np.linspace(0, height, face['ny']+1)
    options = []
    for dx, dy in [(1.134, 1.722), (1.722, 1.134)]:
        grid = []
        def starts(span, length):
            count = int(np.floor((span-2*.4+.02+1e-10)/(length+.02)))
            return (span - count*(length+.02)+.02)/2 + np.arange(count)*(length+.02)
        for left in starts(width, dx):
            for bottom in starts(height, dy):
                wx = (np.minimum(x[1:], left+dx)-np.maximum(x[:-1], left)).clip(min=0)
                wy = (np.minimum(y[1:], bottom+dy)-np.maximum(y[:-1], bottom)).clip(min=0)
                weights = np.outer(wy, wx).ravel() / (dx*dy)
                covered = weights > 0
                module_power = weights[covered] @ hourly_power[covered]
                energy = np.clip(module_power, 0, 400).sum()/1000
                grid.append([left, bottom, dx, dy, energy])
        options.append(sorted(grid, key=lambda p: -round(p[4], 6)))
    return options


def analyse(scene, face, pts, w, sun):
    normal = face['normal']
    incidence = sun @ normal
    eligible = (sun[:, 2] > 0) & (incidence > 0)
    clear = visible(scene, pts, sun[eligible]) if eligible.any() else np.zeros((len(pts), 0))
    hours = clear.sum(axis=1)
    sky = sky_factor(scene, pts, normal)
    beam = clear * (incidence[eligible]*w.dni.values[eligible])
    # Keep all EPW diffuse energy, including sunrise/sunset intervals straddling the horizon.
    diffuse = sky*w.dhi.sum()
    reflected = .2*(1-normal[2])/2*w.ghi.values
    hourly_power = np.empty((len(pts), len(w)))
    for start in range(0, len(pts), 32):
        s = slice(start, start+32)
        poa = np.outer(sky[s], w.dhi.values) + reflected
        poa[:, eligible] += beam[s]
        temp = pvlib.temperature.faiman(poa, w.temp_air.values, w.wind_speed.values)
        dc = pvlib.pvsystem.pvwatts_dc(poa, temp, 430, -.0035)
        hourly_power[s] = dc*.9*.96
    # The grid shows the yield of a module exposed uniformly to each cell's conditions.
    ac = np.clip(hourly_power, 0, 400).sum(axis=1)/1000
    direct = beam.sum(axis=1)
    values = dict(hours=hours, shadow=eligible.sum()-hours, direct=direct/1000,
                  diffuse=diffuse/1000, total=(direct+diffuse+reflected.sum())/1000, ac=ac)
    return {**face, 'eligible': int(eligible.sum()), 'grid': {k: v.round(3) for k,v in values.items()},
            'options': layouts(face, hourly_power)}


def select(faces, limit):
    # Exact choice across two orientations per face for a small module budget.
    states = {0: (0, [])}
    for face in faces:
        options = face.pop('options')
        next_states = {}
        for n, (energy, chosen) in states.items():
            for grid in options:
                for k in range(min(limit-n, len(grid))+1):
                    value = energy + sum(p[4] for p in grid[:k])
                    if n+k not in next_states or value > next_states[n+k][0]:
                        next_states[n+k] = value, chosen+[grid[:k]]
        states = next_states
    best, chosen = states[max(states)]
    for face, panels in zip(faces, chosen):
        face['panels'] = panels
    return best


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('ifc', 'epw', 'output'):
        parser.add_argument(key, type=Path)
    parser.add_argument('--step', type=float, default=.5)
    parser.add_argument('--panels', type=int, default=12)
    parser.add_argument('--box', nargs=6, type=float, required=True, metavar=('X','Y','Z','DX','DY','DZ'))
    args = parser.parse_args()
    if not .1 <= args.step <= 2 or not 1 <= args.panels <= 100 or not np.isfinite(args.box).all() or min(args.box[3:]) <= 0:
        parser.error('Use 0.1–2 m cells, 1–100 panels and finite centre coordinates with positive box dimensions')
    start = time.perf_counter()
    site, north, triangles, roofs = model(args.ifc, args.step)
    w, sun, station = weather(args.epw, site, north)
    box = trimesh.creation.box(extents=args.box[3:]).apply_translation(args.box[:3])
    result = dict(site=site, north=north, weather=station, model=args.ifc.name, epw=args.epw.name,
                  modelHash=digest(args.ifc), epwHash=digest(args.epw), step=args.step, budget=args.panels,
                  box=args.box, triangles=len(triangles), scenarios=[])
    for name, data in [('IFC only', triangles), ('IFC + hypothetical neighbour', np.vstack([triangles, box.triangles]))]:
        mesh = trimesh.Trimesh(data.reshape(-1, 3), np.arange(data.size//3).reshape(-1, 3), process=False)
        scene = RayMeshIntersector(mesh)
        faces = [analyse(scene, face, pts, w, sun) for face, pts in roofs]
        # Keep the original panel positions as a control when the obstacle is introduced.
        if result['scenarios']:
            for face, base in zip(faces, result['scenarios'][0]['faces']):
                positions = {tuple(p[:4]): p for grid in face['options'] for p in grid}
                face['fixed'] = [positions[tuple(p[:4])] for p in base['panels']]
        energy = select(faces, args.panels)
        for face in faces:
            face.setdefault('fixed', face['panels'])
        result['scenarios'].append(dict(name=name, faces=faces, energy=energy))
        print(name, round(energy, 2), 'kWh AC', [(f['name'], len(f['panels']), len(f['grid']['hours']),
              {key: round(float(v.mean()), 2) for key,v in f['grid'].items()}) for f in faces])
    payload = json.dumps(result, default=lambda a: a.tolist(), allow_nan=False, ensure_ascii=True).replace('<', r'\u003c')
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output/'study.json').write_text(payload)
    template = Path(__file__).with_name('report.html').read_text()
    (args.output/'study.html').write_text(template.replace('__STUDY_DATA__', payload))
    print(len(triangles), 'triangles', station, round(time.perf_counter()-start, 2), 'seconds')


if __name__ == '__main__':
    main()
