"""CPU software reference renderer + DDA raycaster + isometric/2D modes.

Pipeline: model -> world -> view -> near-plane clipping (Sutherland-Hodgman
in view space) -> backface culling -> perspective projection -> barycentric
rasterization, depth buffer, perspective-correct normal/world/UV
interpolation -> per-pixel cel shading -> exp2 fog -> optional
depth-discontinuity outlines -> optional bloom -> vignette -> SSAA.

Two raster paths implement identical math: NumPy-vectorized per-triangle
bounding boxes when NumPy is present and enabled, and a pure-Python
fallback. A test asserts parity within 2/255 per channel. This backend is
the correctness reference / diagnostic oracle, not the real-time path.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from .mathcore import Vec2, Vec3

try:
    import numpy as _np
except Exception:  # pragma: no cover - NumPy is optional
    _np = None


def _to_byte(c: float) -> int:
    if c > 1.0 and c <= 255.0 and c == int(c):
        return int(c)
    return max(0, min(255, int(round(c * 255))))


class Framebuffer:
    def __init__(self, width: int, height: int):
        self.width = int(width)
        self.height = int(height)
        self.pixels = bytearray(self.width * self.height * 3)
        self.depth = [math.inf] * (self.width * self.height)

    def clear(self, color=(0, 0, 0)):
        rgb = bytes((_to_byte(color[0]), _to_byte(color[1]), _to_byte(color[2])))
        self.pixels[:] = rgb * (self.width * self.height)
        self.depth = [math.inf] * (self.width * self.height)

    def get_pixel(self, x: int, y: int):
        i = (y * self.width + x) * 3
        return (self.pixels[i], self.pixels[i + 1], self.pixels[i + 2])

    def set_pixel(self, x: int, y: int, color):
        if 0 <= x < self.width and 0 <= y < self.height:
            i = (y * self.width + x) * 3
            self.pixels[i] = _to_byte(color[0])
            self.pixels[i + 1] = _to_byte(color[1])
            self.pixels[i + 2] = _to_byte(color[2])

    def fill_rect(self, x, y, w, h, color):
        x0, y0 = max(0, int(x)), max(0, int(y))
        x1, y1 = min(self.width, int(x + w)), min(self.height, int(y + h))
        rgb = bytes((_to_byte(color[0]), _to_byte(color[1]), _to_byte(color[2])))
        for row in range(y0, y1):
            start = (row * self.width + x0) * 3
            self.pixels[start:start + (x1 - x0) * 3] = rgb * (x1 - x0)

    def fill_circle(self, cx, cy, radius, color):
        r = int(math.ceil(radius))
        for y in range(max(0, int(cy) - r), min(self.height, int(cy) + r + 1)):
            for x in range(max(0, int(cx) - r), min(self.width, int(cx) + r + 1)):
                if (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2:
                    self.set_pixel(x, y, color)

    def draw_line(self, x0, y0, x1, y1, color):
        steps = max(1, int(max(abs(x1 - x0), abs(y1 - y0))))
        for i in range(steps + 1):
            t = i / steps
            self.set_pixel(int(round(x0 + (x1 - x0) * t)),
                           int(round(y0 + (y1 - y0) * t)), color)

    def fill_polygon(self, points, color):
        if len(points) < 3:
            return
        for i in range(1, len(points) - 1):
            self._fill_triangle_2d(points[0], points[i], points[i + 1], color)

    def _fill_triangle_2d(self, p0, p1, p2, color):
        min_x = max(0, int(math.floor(min(p0[0], p1[0], p2[0]))))
        max_x = min(self.width - 1, int(math.ceil(max(p0[0], p1[0], p2[0]))))
        min_y = max(0, int(math.floor(min(p0[1], p1[1], p2[1]))))
        max_y = min(self.height - 1, int(math.ceil(max(p0[1], p1[1], p2[1]))))
        area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0])
        if area == 0:
            return
        rgb = (_to_byte(color[0]), _to_byte(color[1]), _to_byte(color[2]))
        for y in range(min_y, max_y + 1):
            for x in range(min_x, max_x + 1):
                px, py = x + 0.5, y + 0.5
                w0 = ((p1[0] - px) * (p2[1] - py) - (p1[1] - py) * (p2[0] - px)) / area
                w1 = ((p2[0] - px) * (p0[1] - py) - (p2[1] - py) * (p0[0] - px)) / area
                w2 = 1.0 - w0 - w1
                if w0 >= 0 and w1 >= 0 and w2 >= 0:
                    i = (y * self.width + x) * 3
                    self.pixels[i], self.pixels[i + 1], self.pixels[i + 2] = rgb


@dataclass
class RenderSettings:
    outlines: bool = True
    bloom: bool = False
    ssaa: int = 1
    vignette: float = 0.32
    use_numpy: bool = True
    outline_strength: float = 0.72


@dataclass
class RenderStats:
    triangles_submitted: int = 0
    triangles_drawn: int = 0
    triangles_culled: int = 0


class _Tri:
    __slots__ = ("screen", "z", "inv_w", "world", "normal", "uv", "material",
                 "view_depth")

    def __init__(self, screen, z, inv_w, world, normal, uv, material, view_depth):
        self.screen, self.z, self.inv_w = screen, z, inv_w
        self.world, self.normal, self.uv = world, normal, uv
        self.material, self.view_depth = material, view_depth


class SoftwareRenderer:
    def __init__(self, settings: RenderSettings | None = None):
        self.settings = settings or RenderSettings()
        self.stats = RenderStats()

    # -- public ---------------------------------------------------------
    def render(self, scene, width: int, height: int) -> Framebuffer:
        ssaa = max(1, int(self.settings.ssaa))
        if ssaa == 1:
            return self._render_once(scene, width, height)
        big = self._render_once(scene, width * ssaa, height * ssaa)
        out = Framebuffer(width, height)
        for y in range(height):
            for x in range(width):
                r = g = b = 0
                for dy in range(ssaa):
                    row = ((y * ssaa + dy) * big.width + x * ssaa) * 3
                    for dx in range(ssaa):
                        i = row + dx * 3
                        r += big.pixels[i]; g += big.pixels[i + 1]; b += big.pixels[i + 2]
                n = ssaa * ssaa
                j = (y * width + x) * 3
                out.pixels[j] = r // n; out.pixels[j + 1] = g // n; out.pixels[j + 2] = b // n
                out.depth[y * width + x] = big.depth[(y * ssaa) * big.width + x * ssaa]
        return out

    # -- triangle preparation ------------------------------------------
    def _prepare(self, scene, width, height):
        camera = scene.camera
        view = camera.view_matrix()
        proj = camera.projection_matrix(width / height)
        opaque, transparent = [], []
        submitted = drawn = 0
        for node, world_matrix in scene.draw_list():
            mesh = node.mesh
            world_verts = [world_matrix.transform_point(v) for v in mesh.vertices]
            view_verts = [view.transform_point(v) for v in world_verts]
            # Normal matrix: upper 3x3 of world (uniform-ish scale assumed;
            # renormalized per pixel, so direction is correct for rotation
            # and uniform scale; non-uniform scale is an approximation).
            world_normals = [world_matrix.transform_direction(n).normalized()
                             for n in mesh.normals]
            for i in range(0, len(mesh.indices) - 2, 3):
                submitted += 1
                idx = mesh.indices[i:i + 3]
                poly = [(view_verts[k], world_verts[k], world_normals[k], mesh.uvs[k])
                        for k in idx]
                # Backface culling in view space.
                a, b, c = poly[0][0], poly[1][0], poly[2][0]
                face_normal = (b - a).cross(c - a)
                centroid = (a + b + c) / 3.0
                if face_normal.dot(centroid) >= 0:
                    continue
                poly = self._clip_near(poly, camera.near)
                if len(poly) < 3:
                    continue
                for k in range(1, len(poly) - 1):
                    tri = self._project([poly[0], poly[k], poly[k + 1]],
                                        proj, width, height, node.material)
                    if tri is None:
                        continue
                    drawn += 1
                    (transparent if node.material.transparent else opaque).append(tri)
        transparent.sort(key=lambda t: -t.view_depth)  # far first
        self.stats = RenderStats(submitted, drawn, submitted - drawn)
        return opaque + transparent

    @staticmethod
    def _clip_near(poly, near):
        """Sutherland-Hodgman against view-space plane z = -near."""
        if not poly:
            return poly
        out = []
        for i in range(len(poly)):
            cur, prev = poly[i], poly[i - 1]
            cur_in, prev_in = cur[0].z <= -near, prev[0].z <= -near
            if cur_in != prev_in:
                t = (-near - prev[0].z) / (cur[0].z - prev[0].z)
                out.append((
                    prev[0].lerp(cur[0], t),
                    prev[1].lerp(cur[1], t),
                    prev[2].lerp(cur[2], t),
                    (prev[3][0] + (cur[3][0] - prev[3][0]) * t,
                     prev[3][1] + (cur[3][1] - prev[3][1]) * t),
                ))
            if cur_in:
                out.append(cur)
        return out

    @staticmethod
    def _project(verts, proj, width, height, material):
        screen, zs, inv_ws, worlds, normals, uvs = [], [], [], [], [], []
        for view_pos, world_pos, normal, uv in verts:
            clip = proj.transform_vec4(_vec4(view_pos))
            if clip.w <= 0:
                return None
            ndc_x, ndc_y, ndc_z = clip.x / clip.w, clip.y / clip.w, clip.z / clip.w
            screen.append(((ndc_x * 0.5 + 0.5) * (width - 1),
                           (1.0 - (ndc_y * 0.5 + 0.5)) * (height - 1)))
            zs.append(ndc_z)
            inv_ws.append(1.0 / clip.w)
            worlds.append(world_pos)
            normals.append(normal)
            uvs.append(uv)
        view_depth = -sum(v[0].z for v in verts) / 3.0
        return _Tri(screen, zs, inv_ws, worlds, normals, uvs, material, view_depth)

    # -- rasterization --------------------------------------------------
    def _render_once(self, scene, width, height):
        fb = Framebuffer(width, height)
        fb.clear(scene.background)
        triangles = self._prepare(scene, width, height)
        light_dir = scene.light.direction.normalized()
        if self.settings.use_numpy and _np is not None:
            self._raster_numpy(fb, triangles, scene, light_dir)
        else:
            self._raster_python(fb, triangles, scene, light_dir)
        if self.settings.outlines:
            self._apply_outlines(fb)
        if self.settings.bloom:
            self._apply_bloom(fb)
        if self.settings.vignette:
            self._apply_vignette(fb)
        return fb

    def _shade_pixel(self, material, normal, world, uv, scene, light_dir):
        view_dir = (scene.camera.position - world).normalized()
        color = material.shade(normal, view_dir, light_dir, uv, scene.time)
        if scene.fog_density > 0:
            dist = (scene.camera.position - world).length()
            factor = 1.0 - math.exp(-((scene.fog_density * dist) ** 2))
            color = tuple(color[i] + (scene.fog_color[i] - color[i]) * factor
                          for i in range(3))
        return color

    def _raster_python(self, fb, triangles, scene, light_dir):
        width, height = fb.width, fb.height
        for tri in triangles:
            (x0, y0), (x1, y1), (x2, y2) = tri.screen
            area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
            if area == 0:
                continue
            min_x = max(0, int(math.floor(min(x0, x1, x2))))
            max_x = min(width - 1, int(math.ceil(max(x0, x1, x2))))
            min_y = max(0, int(math.floor(min(y0, y1, y2))))
            max_y = min(height - 1, int(math.ceil(max(y0, y1, y2))))
            material = tri.material
            for y in range(min_y, max_y + 1):
                py = y + 0.5
                for x in range(min_x, max_x + 1):
                    px = x + 0.5
                    w0 = ((x1 - px) * (y2 - py) - (y1 - py) * (x2 - px)) / area
                    w1 = ((x2 - px) * (y0 - py) - (y2 - py) * (x0 - px)) / area
                    w2 = 1.0 - w0 - w1
                    if w0 < 0 or w1 < 0 or w2 < 0:
                        continue
                    z = w0 * tri.z[0] + w1 * tri.z[1] + w2 * tri.z[2]
                    index = y * width + x
                    if z >= fb.depth[index]:
                        continue
                    weights = (w0, w1, w2)
                    inv_w = sum(weights[i] * tri.inv_w[i] for i in range(3))
                    if inv_w == 0:
                        continue
                    # Perspective-correct interpolation.
                    normal = Vec3()
                    world = Vec3()
                    uv = [0.0, 0.0]
                    for i in range(3):
                        f = weights[i] * tri.inv_w[i] / inv_w
                        normal = normal + tri.normal[i] * f
                        world = world + tri.world[i] * f
                        uv[0] += tri.uv[i][0] * f
                        uv[1] += tri.uv[i][1] * f
                    color = self._shade_pixel(material, normal, world,
                                              tuple(uv), scene, light_dir)
                    i3 = index * 3
                    if material.transparent:
                        a = material.opacity
                        for ch in range(3):
                            fb.pixels[i3 + ch] = _to_byte(
                                color[ch] * a + fb.pixels[i3 + ch] / 255.0 * (1 - a))
                    else:
                        fb.depth[index] = z
                        fb.pixels[i3] = _to_byte(color[0])
                        fb.pixels[i3 + 1] = _to_byte(color[1])
                        fb.pixels[i3 + 2] = _to_byte(color[2])

    def _raster_numpy(self, fb, triangles, scene, light_dir):
        np = _np
        width, height = fb.width, fb.height
        pixels = np.frombuffer(fb.pixels, dtype=np.uint8).reshape(height, width, 3)
        depth = np.full((height, width), np.inf, dtype=np.float64)
        camera_pos = scene.camera.position
        for tri in triangles:
            (x0, y0), (x1, y1), (x2, y2) = tri.screen
            area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
            if area == 0:
                continue
            min_x = max(0, int(math.floor(min(x0, x1, x2))))
            max_x = min(width - 1, int(math.ceil(max(x0, x1, x2))))
            min_y = max(0, int(math.floor(min(y0, y1, y2))))
            max_y = min(height - 1, int(math.ceil(max(y0, y1, y2))))
            if min_x > max_x or min_y > max_y:
                continue
            ys, xs = np.mgrid[min_y:max_y + 1, min_x:max_x + 1]
            px, py = xs + 0.5, ys + 0.5
            w0 = ((x1 - px) * (y2 - py) - (y1 - py) * (x2 - px)) / area
            w1 = ((x2 - px) * (y0 - py) - (y2 - py) * (x0 - px)) / area
            w2 = 1.0 - w0 - w1
            z = w0 * tri.z[0] + w1 * tri.z[1] + w2 * tri.z[2]
            region_depth = depth[min_y:max_y + 1, min_x:max_x + 1]
            mask = (w0 >= 0) & (w1 >= 0) & (w2 >= 0) & (z < region_depth)
            if not mask.any():
                continue
            weights = (w0, w1, w2)
            inv_w = sum(weights[i] * tri.inv_w[i] for i in range(3))
            factors = [weights[i] * tri.inv_w[i] / np.where(inv_w == 0, 1, inv_w)
                       for i in range(3)]
            normal = np.zeros(px.shape + (3,))
            world = np.zeros(px.shape + (3,))
            uv = np.zeros(px.shape + (2,))
            for i in range(3):
                normal += factors[i][..., None] * np.array(tri.normal[i].as_tuple())
                world += factors[i][..., None] * np.array(tri.world[i].as_tuple())
                uv += factors[i][..., None] * np.array(tri.uv[i])
            color = self._shade_numpy(tri.material, normal, world, uv,
                                      scene, light_dir, camera_pos)
            region = pixels[min_y:max_y + 1, min_x:max_x + 1]
            byte_color = np.clip(np.rint(color * 255), 0, 255).astype(np.uint8)
            if tri.material.transparent:
                a = tri.material.opacity
                blended = np.clip(np.rint(
                    color * a * 255 + region.astype(np.float64) * (1 - a)),
                    0, 255).astype(np.uint8)
                region[mask] = blended[mask]
            else:
                region[mask] = byte_color[mask]
                region_depth[mask] = z[mask]
        fb.depth = depth.reshape(-1).tolist()

    def _shade_numpy(self, material, normal, world, uv, scene, light_dir, camera_pos):
        np = _np
        n = normal / np.maximum(np.linalg.norm(normal, axis=-1, keepdims=True), 1e-12)
        view = np.array(camera_pos.as_tuple()) - world
        dist = np.linalg.norm(view, axis=-1, keepdims=True)
        v = view / np.maximum(dist, 1e-12)
        l = np.array(light_dir.as_tuple())
        diffuse_raw = np.maximum(0.0, n @ l)
        if material.diffuse_bands > 0:
            diffuse = np.floor(diffuse_raw * material.diffuse_bands + 1e-9) / material.diffuse_bands
            diffuse = np.where(diffuse_raw >= 1.0, 1.0, diffuse)
        else:
            diffuse = diffuse_raw
        base = np.array(material.base_color, dtype=np.float64)
        if material.checker_strength > 0:
            cell = (np.floor(uv[..., 0] * material.checker_scale + 1e-7)
                    + np.floor(uv[..., 1] * material.checker_scale + 1e-7)) % 2
            base = base * np.where(cell[..., None] > 0,
                                   1.0 - material.checker_strength, 1.0)
        level = material.ambient + (1.0 - material.ambient) * diffuse
        color = base * level[..., None]
        if material.specular_strength > 0:
            h = l + v
            h = h / np.maximum(np.linalg.norm(h, axis=-1, keepdims=True), 1e-12)
            spec = material.specular_strength * np.maximum(
                0.0, np.sum(n * h, axis=-1)) ** material.specular_power
            spec = np.where(diffuse > 0, spec, 0.0)
            color = color + spec[..., None]
        if material.rim_strength > 0:
            rim = material.rim_strength * (1.0 - np.maximum(
                0.0, np.sum(n * v, axis=-1))) ** 3 * (0.35 + 0.65 * diffuse)
            color = color + np.array(material.rim_color) * rim[..., None]
        if material.emissive_strength > 0:
            pulse = 1.0
            if material.emissive_pulse > 0:
                pulse = 0.75 + 0.25 * math.sin(
                    scene.time * material.emissive_pulse * 2 * math.pi)
            color = color + np.array(material.emissive_color) * (
                material.emissive_strength * pulse)
        color = np.where(color <= 1.0, color,
                         1.0 + (1.0 - np.exp(-(color - 1.0))) * 0.25)
        if scene.fog_density > 0:
            factor = 1.0 - np.exp(-((scene.fog_density * dist[..., 0]) ** 2))
            color = color + (np.array(scene.fog_color) - color) * factor[..., None]
        return color

    # -- post -----------------------------------------------------------
    def _apply_outlines(self, fb):
        width, height, strength = fb.width, fb.height, self.settings.outline_strength
        depth = fb.depth
        marked = []
        for y in range(height):
            for x in range(width):
                d = depth[y * width + x]
                if d == math.inf:
                    continue
                for nx, ny in ((x + 1, y), (x, y + 1)):
                    if nx < width and ny < height:
                        nd = depth[ny * width + nx]
                        if nd == math.inf or abs(nd - d) > 0.012:
                            marked.append(y * width + x)
                            break
        for index in marked:
            i = index * 3
            fb.pixels[i] = int(fb.pixels[i] * (1 - strength))
            fb.pixels[i + 1] = int(fb.pixels[i + 1] * (1 - strength))
            fb.pixels[i + 2] = int(fb.pixels[i + 2] * (1 - strength))

    def _apply_bloom(self, fb):
        if _np is not None:
            np = _np
            img = np.frombuffer(fb.pixels, dtype=np.uint8).reshape(
                fb.height, fb.width, 3).astype(np.float64) / 255.0
            bright = np.maximum(0.0, img - 0.72) * 1.6
            for _ in range(3):  # separable-ish box blur via padded shifts
                padded = np.pad(bright, ((1, 1), (1, 1), (0, 0)), mode="edge")
                bright = sum(padded[dy:dy + fb.height, dx:dx + fb.width]
                             for dy in range(3) for dx in range(3)) / 9.0
            out = np.clip(np.rint((img + bright * 0.85) * 255), 0, 255).astype(np.uint8)
            fb.pixels[:] = out.tobytes()
        else:  # pragma: no cover - fallback without NumPy
            for i in range(0, len(fb.pixels), 3):
                for ch in range(3):
                    if fb.pixels[i + ch] > 200:
                        fb.pixels[i + ch] = 255

    def _apply_vignette(self, fb):
        strength = self.settings.vignette
        cx, cy = fb.width / 2, fb.height / 2
        max_dist = math.hypot(cx, cy) or 1.0
        for y in range(fb.height):
            for x in range(fb.width):
                factor = 1.0 - strength * (math.hypot(x - cx, y - cy) / max_dist) ** 2
                i = (y * fb.width + x) * 3
                fb.pixels[i] = int(fb.pixels[i] * factor)
                fb.pixels[i + 1] = int(fb.pixels[i + 1] * factor)
                fb.pixels[i + 2] = int(fb.pixels[i + 2] * factor)


def _vec4(v: Vec3):
    from .mathcore import Vec4
    return Vec4(v.x, v.y, v.z, 1.0)


# -- Raycaster (grid DDA) ------------------------------------------------

@dataclass
class RayHit:
    distance: float
    cell: tuple
    side: int            # 0 = x-side wall, 1 = y-side wall
    wall_x: float        # fractional hit position along the wall


def cast_ray(grid, position: Vec2, direction: Vec2, max_distance: float = 64.0):
    """Exact DDA grid traversal. Correct in all four quadrants: initial
    side distances use the sign-aware form, so traversal order, side and
    hit distance are right for negative direction components too."""
    direction = direction.normalized()
    if direction.length() == 0:
        return None
    cell_x, cell_y = math.floor(position.x), math.floor(position.y)
    if 0 <= cell_y < len(grid) and 0 <= cell_x < len(grid[cell_y]) \
            and grid[cell_y][cell_x] == "#":
        return RayHit(0.0, (cell_x, cell_y), 0, 0.0)
    delta_x = abs(1.0 / direction.x) if direction.x else math.inf
    delta_y = abs(1.0 / direction.y) if direction.y else math.inf
    if direction.x < 0:
        step_x, side_x = -1, (position.x - cell_x) * delta_x
    else:
        step_x, side_x = 1, (cell_x + 1 - position.x) * delta_x
    if direction.y < 0:
        step_y, side_y = -1, (position.y - cell_y) * delta_y
    else:
        step_y, side_y = 1, (cell_y + 1 - position.y) * delta_y
    side = 0
    while True:
        if side_x < side_y:
            distance, side = side_x, 0
            side_x += delta_x
            cell_x += step_x
        else:
            distance, side = side_y, 1
            side_y += delta_y
            cell_y += step_y
        if distance > max_distance:
            return None
        if not (0 <= cell_y < len(grid) and 0 <= cell_x < len(grid[cell_y])):
            return None
        if grid[cell_y][cell_x] == "#":
            if side == 0:
                wall_x = position.y + distance * direction.y
            else:
                wall_x = position.x + distance * direction.x
            return RayHit(distance, (cell_x, cell_y), side, wall_x - math.floor(wall_x))


def render_raycast(grid, position: Vec2, angle: float, width: int, height: int,
                   fov: float = math.radians(66)) -> Framebuffer:
    """2.5D raycast view with perpendicular-distance correction and
    quantized distance banding (cel shading applied to the raycaster)."""
    fb = Framebuffer(width, height)
    for y in range(height):
        t = y / max(1, height - 1)
        if y < height // 2:
            color = (0.05 + 0.10 * t, 0.06 + 0.08 * t, 0.13 + 0.12 * t)
        else:
            color = (0.16 - 0.08 * t, 0.13 - 0.05 * t, 0.11 - 0.03 * t)
        fb.fill_rect(0, y, width, 1, color)
    for x in range(width):
        ray_angle = angle + (x / max(1, width - 1) - 0.5) * fov
        direction = Vec2(math.cos(ray_angle), math.sin(ray_angle))
        hit = cast_ray(grid, position, direction)
        if hit is None:
            continue
        perp = max(0.05, hit.distance * math.cos(ray_angle - angle))
        wall_height = height / perp
        top = int((height - wall_height) / 2)
        bottom = int((height + wall_height) / 2)
        band = max(0.25, 1.0 - math.floor(perp) * 0.12)
        base = (0.62, 0.50, 0.42) if hit.side == 0 else (0.45, 0.38, 0.48)
        # Procedural panel marking from wall_x.
        if hit.wall_x < 0.06 or hit.wall_x > 0.94:
            band *= 0.55
        color = tuple(min(1.0, c * band + 0.08) for c in base)
        fb.fill_rect(x, max(0, top), 1, min(height, bottom) - max(0, top), color)
    return fb


# -- Isometric ------------------------------------------------------------

def iso_project(x: float, y: float, z: float, tile_w: float = 32.0,
                tile_h: float = 16.0):
    """2:1 isometric projection; +z is up on screen."""
    return ((x - y) * tile_w / 2.0, (x + y) * tile_h / 2.0 - z * tile_h)


def draw_iso_box(fb: Framebuffer, origin, gx: float, gy: float, size: float,
                 height: float, top_color, left_color, right_color,
                 tile_w: float = 54.0, tile_h: float = 27.0):
    def point(x, y, z):
        sx, sy = iso_project(x, y, z, tile_w, tile_h)
        return (origin[0] + sx, origin[1] + sy)

    x0, y0, x1, y1 = gx, gy, gx + size, gy + size
    top = [point(x0, y0, height), point(x1, y0, height),
           point(x1, y1, height), point(x0, y1, height)]
    left = [point(x0, y1, height), point(x1, y1, height),
            point(x1, y1, 0), point(x0, y1, 0)]
    right = [point(x1, y0, height), point(x1, y1, height),
             point(x1, y1, 0), point(x1, y0, 0)]
    fb.fill_polygon(left, left_color)
    fb.fill_polygon(right, right_color)
    fb.fill_polygon(top, top_color)
