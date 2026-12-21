# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

"""Small analytic reference cases independent of the Archicad/EPW inputs."""
import tempfile
import unittest
from pathlib import Path

import ifcopenshell
import numpy as np
import pandas as pd
import trimesh
from trimesh.ray.ray_pyembree import RayMeshIntersector

from study import UP, analyse, cap_normal, layouts, roof_face, select, sky_factor, visible, weather


def box(x, y, z):
    return RayMeshIntersector(trimesh.creation.box(extents=[2, 2, 2]).apply_translation([x, y, z]))


def horizontal():
    a, b, c, d = [0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]
    return np.array([[a, b, c], [a, c, d]], dtype=float)


class StudyTests(unittest.TestCase):
    def test_mapped_cap_normal(self):
        # #13848 a mapped slab can be pitched by its representation transform.
        model = ifcopenshell.file(schema="IFC4")
        zero = model.createIfcCartesianPoint((0., 0., 0.))
        axis = model.createIfcAxis2Placement3D(zero)
        normal = model.createIfcDirection((0., -0.6, 0.8))
        target = model.createIfcCartesianTransformationOperator3D(
            LocalOrigin=zero, Axis3=normal)
        solid = model.createIfcExtrudedAreaSolid(Position=axis)
        shape = model.createIfcShapeRepresentation(Items=[solid])
        mapping = model.createIfcRepresentationMap(axis, shape)
        item = model.createIfcMappedItem(mapping, target)
        body = model.createIfcShapeRepresentation(RepresentationIdentifier="Body", Items=[item])
        slab = model.createIfcSlab(Representation=model.createIfcProductDefinitionShape(Representations=[body]))
        np.testing.assert_allclose(cap_normal(slab), (0., -0.6, 0.8))

    def test_exact_margins(self):
        # #13848 decimal margins can round below an integer count.
        face = dict(size=[1.934, 2.522], nx=1, ny=1)
        self.assertEqual(len(layouts(face, np.ones((1, 1)))[0]), 1)
        face['size'][0] -= 1e-6
        self.assertFalse(layouts(face, np.ones((1, 1)))[0])

    def test_capacity_precedes_yield_13848(self):
        faces = [{'options': [[(0, 0, 1, 1, 400.)], [(x, 0, 1, 1, 150.) for x in range(2)]]}]
        self.assertEqual(select(faces, 2), 300.)
        self.assertEqual(len(faces[0]['panels']), 2)

    def test_zero_yield_keeps_feasible_module_count(self):
        # #13848: shading must not shrink the comparison layout on an energy tie.
        faces = [{'options': [[(x, 0, 1, 1, 0.) for x in range(4)]]}]
        self.assertEqual(select(faces, 3), 0.)
        self.assertEqual(len(faces[0]['panels']), 3)

    def test_rectangles_and_openings(self):
        face, pts = roof_face(horizontal(), .5)
        self.assertEqual(face['area'], 24)
        self.assertEqual(len(pts), 96)
        cut = horizontal()
        cut[1, 2, 0] = 1
        with self.assertRaises(ValueError):
            roof_face(cut, .5)

    def test_oblique_extrusion_13848(self):
        slab = trimesh.creation.box(extents=[6, 4, .2])
        slab.vertices[:, 0] += slab.vertices[:, 2] * 2
        self.assertEqual(np.count_nonzero(slab.face_normals[:, 2] > 1e-8), 4)
        face, points = roof_face(slab.triangles, .5, UP)
        np.testing.assert_allclose(sorted(face['size']), [4, 6])
        np.testing.assert_allclose(points[:, 2], .103)

    def test_normal_extrusion_with_upward_sides(self):
        # #13848: rotating the solid tilts both its cap and its extrusion direction.
        slab = trimesh.creation.box(extents=[6, 4, .2])
        slab.apply_transform(trimesh.transformations.rotation_matrix(np.pi/6, [1, 0, 0]))
        self.assertEqual(np.count_nonzero(slab.face_normals[:, 2] > 1e-8), 4)
        face, pts = roof_face(slab.triangles, .5, np.array([0, -.5, np.sqrt(.75)]))
        np.testing.assert_allclose(face['normal'], [0, -.5, np.sqrt(.75)], atol=1e-12)
        self.assertAlmostEqual(face['area'], 24)
        np.testing.assert_allclose(pts @ face['normal'], .103)

    def test_steep_and_rotated_rectangles(self):
        # #13848: an upward extrusion side must not displace the actual roof.
        for pitch in [0, np.pi / 3]:
            slab = trimesh.creation.box(extents=[6, 4, .2])
            slab.apply_transform(trimesh.transformations.rotation_matrix(pitch, [1, 0, 0]))
            slab.apply_transform(trimesh.transformations.rotation_matrix(np.pi / 4, [0, 0, 1]))
            normal = np.array([np.sin(pitch)/np.sqrt(2), -np.sin(pitch)/np.sqrt(2), np.cos(pitch)])
            face, points = roof_face(slab.triangles, .5, normal)
            self.assertAlmostEqual(face['area'], 24)
            self.assertAlmostEqual(face['normal'][2], np.cos(pitch))
            np.testing.assert_allclose(points @ face['normal'], .103)

    def test_thick_narrow_roof_uses_profile_plane(self):
        # #13848: the side has more area than the cap.
        slab = trimesh.creation.box(extents=[6, .2, .3])
        rotation = trimesh.transformations.rotation_matrix(np.pi/3, [1, 0, 0])
        slab.apply_transform(rotation)
        with self.assertRaisesRegex(ValueError, 'Ambiguous'):
            roof_face(slab.triangles, .1)
        face, _ = roof_face(slab.triangles, .1, rotation[:3, 2])
        self.assertAlmostEqual(face['area'], 1.2)

    def test_analytic_shadow_boundary(self):
        # Box x=[1,3], height 2. At 45 degrees the west shadow edge is x=-1.
        pts = np.array([[-1.01, 0, 0], [-.99, 0, 0]])
        ray = np.array([[1, 0, 1]]) / np.sqrt(2)
        np.testing.assert_array_equal(visible(box(2, 0, 1), pts, ray), [[True], [False]])

    def test_unobstructed_tilt_factor(self):
        n = np.array([0, np.sqrt(.75), .5])
        sky = sky_factor(box(0, 0, -5), np.zeros((1, 3)), n)
        self.assertAlmostEqual(sky.item(), .75)

    def test_components_and_blocked_hours(self):
        face, pts = roof_face(horizontal(), 1)
        w = pd.DataFrame(dict(dni=[800, 0], dhi=[100, 0], ghi=[900, 0],
                              temp_air=[20, 10], wind_speed=[1, 1]))
        rays = np.array([UP, -UP])
        open_grid = analyse(box(0, 0, -4), face, pts, w, rays)['grid']
        shaded = analyse(box(.5, .5, 3), face, pts, w, rays)['grid']
        np.testing.assert_allclose(open_grid['total'], .9)
        self.assertEqual(shaded['direct'][0], 0)
        self.assertTrue(0 < shaded['diffuse'][0] < .1)
        np.testing.assert_array_equal(shaded['hours']+shaded['shadow'], np.ones(len(pts)))
        self.assertLess(shaded['ac'][0], open_grid['ac'][0])

    def test_packing_and_budget(self):
        face, pts = roof_face(horizontal(), .5)
        faces = [{'options': layouts(face, np.full((len(pts), 2000), power))}
                 for power in (150., 210.)]
        self.assertAlmostEqual(select(faces, 3), 1260.)
        self.assertEqual(len(faces[0]['panels']), 0)
        panels = faces[1]['panels']
        for i, (x, y, w, h, _) in enumerate(panels):
            self.assertTrue(x >= .4 and y >= .4 and x+w <= 5.6 and y+h <= 3.6)
            for a, b, c, d, _ in panels[:i]:
                self.assertTrue(x+w <= a or a+c <= x or y+h <= b or b+d <= y)

    def test_module_clips_after_hourly_footprint_average(self):
        # #13848: the centred module covers equal areas of the two cells.
        face = dict(size=(2, 3), nx=2, ny=1)
        grid, _ = layouts(face, np.array([[500., 500.], [300., 100.]]))
        self.assertEqual(len(grid), 1)
        self.assertAlmostEqual(grid[0][4], .7)  # 400 Wh + 300 Wh
        grid, _ = layouts(face, np.array([[600., 300.], [400., 100.]]))
        self.assertAlmostEqual(grid[0][4], .6)  # 400 Wh + 200 Wh

    def test_epw_standard_clock_and_rejections(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/'sample.epw'
            header = 'LOCATION,Test,State,Country,TMY,0,0,0,0,0\n' + 'header\n'*7
            rows = [f'2020,{d.month},{d.day},{d.hour+1},60,?,20,0,0,101325,0,0,0,500,400,100,0,0,0,0,0,1'
                    + ',0'*13 for d in pd.date_range('2025-01-01', periods=8760, freq='h')]
            path.write_text(header+'\n'.join(rows))
            north = np.array([0, 1, 0])
            _, rays, _ = weather(path, (0, 0), north)
            self.assertGreater(rays[78*24+6, 0], .95)  # Equatorial morning points east.
            self.assertLess(rays[78*24+17, 0], -.95)
            with self.assertRaisesRegex(ValueError, 'km from'):
                weather(path, (45, 0), north)
            path.write_text(header+'\n'.join(rows[:-1]))
            with self.assertRaisesRegex(ValueError, 'complete'):
                weather(path, (0, 0), north)
            # #13848: a missing minute after a valid first row invalidates the file.
            path.write_text(header+'\n'.join(rows[:-1]+[rows[-1].replace(',60,?', ',,?')]))
            with self.assertRaisesRegex(ValueError, 'complete'):
                weather(path, (0, 0), north)
            rows[1] = rows[1].replace(',400,', ',9999,')
            path.write_text(header+'\n'.join(rows))
            with self.assertRaisesRegex(ValueError, 'dni'):
                weather(path, (0, 0), north)


if __name__ == '__main__':
    unittest.main()
