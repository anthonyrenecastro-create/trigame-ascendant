"""TriGame Ascendant test suite. Run: python3 -m unittest discover -s tests -v"""
import json
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from trigame_ascendant.adaptive import AdaptiveController
from trigame_ascendant.agents import Agent, State, StateMachine, astar, formation_offsets, line_of_sight
from trigame_ascendant.animation import AnimationClip, Bone, Keyframe, blend_poses, procedural_gait, two_bone_ik
from trigame_ascendant.assets import load_obj, node_from_json, scene_to_json, write_png
from trigame_ascendant.ecs import FixedStepper, ObjectPool, World
from trigame_ascendant.integrations import ADAPTERS, IntegrationUnavailable
from trigame_ascendant.mathcore import AABB, Mat4, Quaternion, Ray, SpatialHash, Vec2, Vec3, Vec4
from trigame_ascendant.physics import Particle, ParticleSystem, PhysicsWorld, RigidSphere, SixDofBody, Spring
from trigame_ascendant.procedural import box, sdf_box, sdf_sphere, sphere, terrain, torus
from trigame_ascendant.renderer import Framebuffer, RenderSettings, SoftwareRenderer, cast_ray, iso_project, render_raycast
from trigame_ascendant.rng import Rng, fbm_2d, value_noise_2d
from trigame_ascendant.sanctum import SANCTUM_GRID, SanctumSimulation, build_sanctum
from trigame_ascendant.scene import Camera, Material, Node, Scene


class TestMath(unittest.TestCase):
    def test_vec_ops(self):
        a, b = Vec3(1, 2, 3), Vec3(4, -1, 0.5)
        self.assertEqual(a + b, Vec3(5, 1, 3.5))
        self.assertAlmostEqual(a.dot(b), 3.5)
        self.assertAlmostEqual(Vec3(1, 0, 0).cross(Vec3(0, 1, 0)).z, 1.0)
        self.assertAlmostEqual(Vec3(3, 4, 0).length(), 5.0)

    def test_mat4_transform_and_composition(self):
        m = Mat4.translation(Vec3(1, 2, 3)) @ Mat4.rotation_y(math.pi / 2)
        p = m.transform_point(Vec3(1, 0, 0))  # rotY(90): +X -> -Z, then translate
        self.assertAlmostEqual(p.x, 1.0, places=6)
        self.assertAlmostEqual(p.z, 2.0, places=6)
        ident = Mat4.identity() @ Mat4.translation(Vec3(5, 0, 0))
        self.assertEqual(ident.transform_point(Vec3()), Vec3(5, 0, 0))

    def test_perspective_and_look_at(self):
        proj = Mat4.perspective(math.radians(60), 16 / 9, 0.1, 100)
        near_clip = proj.transform_vec4(Vec4(0, 0, -0.1, 1))
        self.assertAlmostEqual(near_clip.z / near_clip.w, -1.0, places=5)
        view = Mat4.look_at(Vec3(0, 0, 5), Vec3(0, 0, 0))
        self.assertAlmostEqual(view.transform_point(Vec3(0, 0, 0)).z, -5.0, places=6)
        self.assertAlmostEqual(view.transform_point(Vec3(0, 0, 5)).length(), 0.0, places=6)

    def test_quaternion_rotation_and_slerp(self):
        q = Quaternion.axis_angle(Vec3(0, 1, 0), math.pi / 2)
        rotated = q.rotate(Vec3(1, 0, 0))
        self.assertAlmostEqual(rotated.z, -1.0, places=6)
        half = Quaternion().slerp(q, 0.5)
        self.assertAlmostEqual(half.rotate(Vec3(1, 0, 0)).x, math.cos(math.pi / 4), places=6)
        via_matrix = q.to_mat4().transform_point(Vec3(1, 0, 0))
        self.assertAlmostEqual(via_matrix.z, rotated.z, places=6)

    def test_ray_intersections(self):
        ray = Ray(Vec3(0, 0, 5), Vec3(0, 0, -1))
        self.assertAlmostEqual(ray.intersect_sphere(Vec3(), 1.0), 4.0)
        self.assertIsNone(ray.intersect_sphere(Vec3(5, 0, 0), 1.0))
        box_bounds = AABB(Vec3(-1, -1, -1), Vec3(1, 1, 1))
        self.assertAlmostEqual(ray.intersect_aabb(box_bounds), 4.0)
        self.assertAlmostEqual(ray.intersect_plane(Vec3(), Vec3(0, 0, 1)), 5.0)

    def test_spatial_hash(self):
        grid = SpatialHash(cell_size=2.0)
        grid.insert(1, Vec3(0, 0, 0))
        grid.insert(2, Vec3(1, 0, 0))
        grid.insert(3, Vec3(10, 0, 0))
        self.assertEqual(grid.query_radius(Vec3(), 1.5), [1, 2])
        grid.remove(1)
        self.assertEqual(grid.query_radius(Vec3(), 1.5), [2])


class TestDeterminism(unittest.TestCase):
    def test_rng_reproducible(self):
        a = [Rng(42).random() for _ in range(1)]
        r1, r2 = Rng(42), Rng(42)
        self.assertEqual([r1.next_u64() for _ in range(100)],
                         [r2.next_u64() for _ in range(100)])
        self.assertTrue(0 <= a[0] < 1)
        self.assertNotEqual(Rng(1).next_u64(), Rng(2).next_u64())

    def test_noise_deterministic_and_bounded(self):
        self.assertEqual(value_noise_2d(1.3, 2.7, seed=5), value_noise_2d(1.3, 2.7, seed=5))
        for i in range(50):
            v = fbm_2d(i * 0.37, i * 0.11, seed=3)
            self.assertTrue(0.0 <= v <= 1.0)

    def test_terrain_deterministic(self):
        t1, t2 = terrain(10, 8, seed=9), terrain(10, 8, seed=9)
        self.assertEqual([v.as_tuple() for v in t1.vertices],
                         [v.as_tuple() for v in t2.vertices])


class TestEcs(unittest.TestCase):
    def test_world_query_and_systems(self):
        world = World()
        e1 = world.create_entity(Vec3(1, 0, 0))
        world.create_entity("tag-only")
        self.assertEqual(world.query(Vec3), [e1])
        seen = []
        world.add_system(lambda w, dt: seen.append(dt))
        world.step(0.016)
        self.assertEqual(seen, [0.016])
        world.destroy_entity(e1)
        self.assertEqual(world.query(Vec3), [])

    def test_fixed_stepper(self):
        stepper = FixedStepper(1 / 60, max_steps=5)
        self.assertEqual(stepper.advance(1 / 60), 1)
        self.assertEqual(stepper.advance(1 / 30), 2)
        self.assertEqual(stepper.advance(10.0), 5)  # spiral guard
        self.assertGreater(stepper.dropped_time, 0)

    def test_object_pool(self):
        pool = ObjectPool(factory=list, reset=lambda o: o.clear())
        obj = pool.acquire()
        obj.append(1)
        pool.release(obj)
        self.assertEqual(pool.acquire(), [])


class TestRenderer(unittest.TestCase):
    def _cube_scene(self):
        scene = Scene()
        scene.camera = Camera(Vec3(0, 0, 5), Vec3(0, 0, 0))
        scene.fog_density = 0
        node = Node("cube", mesh=box(Vec3(2, 2, 2)),
                    material=Material(base_color=(0.8, 0.3, 0.2)))
        scene.root.add(node)
        return scene

    def test_renders_cube_center_not_background(self):
        fb = SoftwareRenderer(RenderSettings(outlines=False, vignette=0)).render(
            self._cube_scene(), 64, 48)
        center = fb.get_pixel(32, 24)
        corner = fb.get_pixel(2, 2)
        self.assertNotEqual(center, corner)
        self.assertGreater(center[0], center[2])  # reddish material

    def test_depth_buffer_nearest_wins(self):
        scene = self._cube_scene()
        far = Node("far", mesh=box(Vec3(4, 4, 1)),
                   material=Material(base_color=(0.1, 0.1, 0.9)))
        far.transform.position = Vec3(0, 0, -3)
        scene.root.add(far)
        fb = SoftwareRenderer(RenderSettings(outlines=False, vignette=0)).render(scene, 64, 48)
        self.assertGreater(fb.get_pixel(32, 24)[0], fb.get_pixel(32, 24)[2])

    def test_numpy_and_python_paths_agree(self):
        scene = build_sanctum(1.0)
        fast = SoftwareRenderer(RenderSettings(outlines=False, vignette=0, use_numpy=True)).render(scene, 96, 54)
        slow = SoftwareRenderer(RenderSettings(outlines=False, vignette=0, use_numpy=False)).render(scene, 96, 54)
        diffs = [abs(a - b) for a, b in zip(fast.pixels, slow.pixels)]
        self.assertLessEqual(max(diffs), 2)

    def test_cel_bands_quantize(self):
        mat = Material(diffuse_bands=3, specular_strength=0, rim_strength=0)
        values = set()
        for i in range(21):
            angle = i / 20 * math.pi / 2
            normal = Vec3(math.sin(angle), math.cos(angle), 0)
            color = mat.shade(normal, Vec3(0, 0, 1), Vec3(0, 1, 0))
            values.add(round(color[0], 6))
        self.assertLessEqual(len(values), 5)  # ambient + 3 bands + floor step

    def test_raycast_dda(self):
        grid = ["#####", "#...#", "#.#.#", "#...#", "#####"]
        hit = cast_ray(grid, Vec2(1.5, 1.5), Vec2(1, 0))
        self.assertIsNotNone(hit)
        self.assertAlmostEqual(hit.distance, 2.5)
        fb = render_raycast(grid, Vec2(1.5, 3.5), 0.0, 64, 48)
        self.assertNotEqual(fb.get_pixel(32, 24), fb.get_pixel(32, 2))

    def test_isometric_projection(self):
        self.assertEqual(iso_project(0, 0, 0), (0.0, 0.0))
        x, y = iso_project(1, 0, 0)
        self.assertEqual((x, y), (16.0, 8.0))
        _, y_up = iso_project(0, 0, 1)
        self.assertLess(y_up, 0)

    def test_png_writer(self):
        import tempfile
        fb = Framebuffer(4, 3)
        fb.clear((1, 0, 0))
        with tempfile.TemporaryDirectory() as tmp:
            path = write_png(fb, Path(tmp) / "x.png")
            data = path.read_bytes()
        self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))


class TestProceduralAndAssets(unittest.TestCase):
    def test_primitives(self):
        self.assertEqual(box().triangle_count(), 12)
        self.assertGreater(sphere(1, 12, 8).triangle_count(), 100)
        self.assertGreater(torus().triangle_count(), 100)
        for mesh in (box(), sphere(), torus()):
            for n in mesh.normals:
                self.assertAlmostEqual(n.length(), 1.0, places=4)

    def test_sdf(self):
        self.assertAlmostEqual(sdf_sphere(Vec3(2, 0, 0), Vec3(), 1.0), 1.0)
        self.assertLess(sdf_box(Vec3(), Vec3(), Vec3(1, 1, 1)), 0)

    def test_obj_loader(self):
        mesh = load_obj("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")
        self.assertEqual(mesh.triangle_count(), 1)

    def test_scene_json_round_trip(self):
        scene = Scene()
        node = Node("thing", mesh=box(), material=Material(name="m"))
        node.transform.position = Vec3(1, 2, 3)
        scene.root.add(node)
        data = json.loads(scene_to_json(scene))
        restored = node_from_json(data["root"], {"box": box()})
        self.assertEqual(restored.children[0].transform.position, Vec3(1, 2, 3))
        self.assertEqual(restored.children[0].material.name, "m")


class TestPhysics(unittest.TestCase):
    def test_gravity_and_bounce(self):
        world = PhysicsWorld()
        body = world.add(RigidSphere(Vec3(0, 2, 0), radius=0.5, restitution=0.5))
        for _ in range(120):
            world.step(1 / 60)
        self.assertGreaterEqual(body.position.y, 0.5 - 1e-9)

    def test_elastic_collision_conserves_momentum(self):
        world = PhysicsWorld(gravity=Vec3(), ground_y=None)
        a = world.add(RigidSphere(Vec3(-1, 0, 0), Vec3(1, 0, 0), 0.5, 1.0, restitution=1.0))
        b = world.add(RigidSphere(Vec3(1, 0, 0), Vec3(-1, 0, 0), 0.5, 1.0, restitution=1.0))
        before = a.momentum() + b.momentum()
        for _ in range(90):
            world.step(1 / 60)
        after = a.momentum() + b.momentum()
        self.assertAlmostEqual((after - before).length(), 0.0, places=6)
        self.assertLess(a.velocity.x, 0)  # bounced apart
        self.assertGreater(b.velocity.x, 0)

    def test_spring_and_six_dof(self):
        spring = Spring(Vec3(0, 2, 0), rest_length=1.0, stiffness=10, damping=0)
        body = RigidSphere(Vec3(0, 0, 0))
        self.assertGreater(spring.force_on(body).y, 0)  # pulled toward anchor
        ship = SixDofBody()
        ship.apply_thrust(Vec3(0, 0, -10), 0.1)
        ship.step(0.1)
        self.assertLess(ship.position.z, 0)
        ship.apply_torque(Vec3(0, 2, 0), 0.1)
        for _ in range(10):
            ship.step(1 / 60)
        self.assertGreater(abs(ship.forward.x), 0.01)  # yawed

    def test_particle_capacity_bounded(self):
        system = ParticleSystem(capacity=4)
        results = [system.emit(Particle(life=10)) for _ in range(6)]
        self.assertEqual(results, [True] * 4 + [False] * 2)


class TestAgentsAnimation(unittest.TestCase):
    def test_astar_finds_and_blocks(self):
        grid = [".....", ".###.", ".....", ".###.", "....."]
        path = astar(grid, (0, 0), (4, 4))
        self.assertEqual(path[0], (0, 0))
        self.assertEqual(path[-1], (4, 4))
        self.assertEqual(astar(["###", "#.#", "###"], (1, 1), (0, 0)), [])
        self.assertTrue(line_of_sight(grid, (0.5, 0.5), (4.5, 0.5)))
        self.assertFalse(line_of_sight(grid, (2.5, 0.5), (2.5, 4.5)))  # wall column

    def test_state_machine_and_formations(self):
        machine = StateMachine([
            State("patrol", on_update=lambda dt: "chase"),
            State("chase"),
        ], "patrol")
        machine.update(0.1)
        self.assertEqual(machine.current, "chase")
        self.assertEqual(len(formation_offsets(6, shape="wedge")), 6)
        self.assertEqual(len(formation_offsets(5, shape="ring")), 5)

    def test_agent_follows_path(self):
        agent = Agent(Vec3(), speed=10)
        agent.set_path([Vec3(1, 0, 0), Vec3(1, 0, 1)])
        for _ in range(60):
            agent.step(1 / 60)
        self.assertTrue(agent.arrived)

    def test_skeleton_fk_and_ik(self):
        root = Bone("hip")
        knee = root.add(Bone("knee", offset=Vec3(0, -1, 0)))
        knee.add(Bone("foot", offset=Vec3(0, -1, 0)))
        transforms = root.world_transforms()
        self.assertEqual(transforms["foot"][0], Vec3(0, -2, 0))
        mid, end = two_bone_ik(Vec3(), Vec3(1, -1, 0), 1.0, 1.0)
        self.assertAlmostEqual((mid - Vec3()).length(), 1.0, places=5)
        self.assertAlmostEqual((end - mid).length(), 1.0, places=5)
        _, far_end = two_bone_ik(Vec3(), Vec3(10, 0, 0), 1.0, 1.0)
        self.assertLessEqual(far_end.length(), 2.0)

    def test_clip_blend_and_gait(self):
        clip = AnimationClip("wave", [
            Keyframe(0.0, {"arm": Quaternion()}),
            Keyframe(1.0, {"arm": Quaternion.axis_angle(Vec3(0, 0, 1), math.pi / 2)}),
        ])
        mid = clip.sample(0.5)["arm"]
        self.assertAlmostEqual(mid.rotate(Vec3(1, 0, 0)).y, math.sin(math.pi / 4), places=5)
        blended = blend_poses({"a": Quaternion()}, {"a": Quaternion.axis_angle(Vec3(1, 0, 0), 1)}, 0.0)
        self.assertEqual(blended["a"], Quaternion())
        left, right = procedural_gait(0.25)
        self.assertGreater(left.y, right.y)  # left foot lifted mid-stride


class TestAdaptiveAndIntegrations(unittest.TestCase):
    def test_adaptive_controller_scales_down_under_load(self):
        controller = AdaptiveController(target_frame_ms=33.3, start_tier=1)
        start = controller.tier_index
        for _ in range(200):
            controller.observe(120.0)
        self.assertGreater(controller.tier_index, start)
        w, h = controller.scaled_size(1280, 720)
        self.assertLess(w, 1280)

    def test_adapters_disabled_until_registered(self):
        adapter = ADAPTERS["brmo_flash"]
        self.assertFalse(adapter.status().available)
        with self.assertRaises(IntegrationUnavailable):
            adapter.invoke("compress", b"data")


class TestSanctum(unittest.TestCase):
    def test_simulation_deterministic_and_agents_move(self):
        sim_a, sim_b = SanctumSimulation(seed=7), SanctumSimulation(seed=7)
        start = [a.position for a in sim_a.agents]
        for _ in range(240):
            sim_a.step()
            sim_b.step()
        self.assertEqual([a.position for a in sim_a.agents],
                         [a.position for a in sim_b.agents])
        self.assertTrue(any(a.position != s for a, s in zip(sim_a.agents, start)))
        self.assertGreater(len(sim_a.particles.particles), 0)
        scene = sim_a.scene()
        self.assertGreater(len(scene.draw_list()), 50)

    def test_sanctum_grid_routes_exist(self):
        self.assertTrue(astar(SANCTUM_GRID, (1, 7), (13, 1)))


if __name__ == "__main__":
    unittest.main()
