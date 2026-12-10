"""Asset IO: PNG/PPM framebuffer export, OBJ import, JSON scene save/load.

Mesh geometry is referenced by name in JSON scenes (compact parameter /
registry model); hierarchy, transforms and materials round-trip exactly.
"""
from __future__ import annotations

import json
import struct
import zlib
from pathlib import Path

from .mathcore import Quaternion, Vec3
from .scene import Material, Mesh, Node, Scene, Transform


def write_png(framebuffer, path) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    width, height = framebuffer.width, framebuffer.height
    raw = bytearray()
    stride = width * 3
    for y in range(height):
        raw.append(0)  # filter: none
        raw.extend(framebuffer.pixels[y * stride:(y + 1) * stride])

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(bytes(raw), 6))
           + chunk(b"IEND", b""))
    path.write_bytes(png)
    return path


def write_ppm(framebuffer, path) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    header = f"P6\n{framebuffer.width} {framebuffer.height}\n255\n".encode()
    path.write_bytes(header + bytes(framebuffer.pixels))
    return path


def load_obj(source, name: str = "obj") -> Mesh:
    """Parse Wavefront OBJ text (or a path to one): v/vt/vn/f, fan-triangulated."""
    text = str(source)
    if "\n" not in text and Path(text).exists():
        text = Path(text).read_text(encoding="utf-8", errors="replace")
    positions, texcoords, normals_in = [], [], []
    vertices, normals, uvs, indices = [], [], [], []
    cache: dict = {}

    def resolve(index_str, count):
        idx = int(index_str)
        return idx - 1 if idx > 0 else count + idx

    def vertex_for(token):
        if token in cache:
            return cache[token]
        parts = token.split("/")
        vi = resolve(parts[0], len(positions))
        vertices.append(positions[vi])
        if len(parts) > 1 and parts[1]:
            uvs.append(texcoords[resolve(parts[1], len(texcoords))])
        else:
            uvs.append((0.0, 0.0))
        if len(parts) > 2 and parts[2]:
            normals.append(normals_in[resolve(parts[2], len(normals_in))])
        else:
            normals.append(None)
        cache[token] = len(vertices) - 1
        return cache[token]

    for line in text.splitlines():
        parts = line.strip().split()
        if not parts:
            continue
        if parts[0] == "v":
            positions.append(Vec3(*map(float, parts[1:4])))
        elif parts[0] == "vt":
            texcoords.append((float(parts[1]), float(parts[2])))
        elif parts[0] == "vn":
            normals_in.append(Vec3(*map(float, parts[1:4])).normalized())
        elif parts[0] == "f":
            face = [vertex_for(tok) for tok in parts[1:]]
            for i in range(1, len(face) - 1):
                indices.extend([face[0], face[i], face[i + 1]])
    if any(n is None for n in normals):
        computed = Mesh(vertices, [], uvs, indices, name).normals
        normals = [n if n is not None else computed[i] for i, n in enumerate(normals)]
    return Mesh(vertices, normals, uvs, indices, name)


_MATERIAL_FIELDS = ("name", "base_color", "ambient", "diffuse_bands",
                    "specular_strength", "specular_power", "rim_strength",
                    "rim_color", "emissive_color", "emissive_strength",
                    "emissive_pulse", "checker_strength", "checker_scale",
                    "opacity")


def _material_to_json(material: Material) -> dict:
    data = {}
    for field_name in _MATERIAL_FIELDS:
        value = getattr(material, field_name)
        data[field_name] = list(value) if isinstance(value, tuple) else value
    return data


def _material_from_json(data: dict) -> Material:
    kwargs = {}
    for field_name in _MATERIAL_FIELDS:
        if field_name in data:
            value = data[field_name]
            if field_name.endswith("_color"):
                value = tuple(value)
            kwargs[field_name] = value
    return Material(**kwargs)


def node_to_json(node: Node) -> dict:
    t = node.transform
    return {
        "name": node.name,
        "mesh": node.mesh.name if node.mesh is not None else None,
        "material": _material_to_json(node.material),
        "transform": {
            "position": list(t.position.as_tuple()),
            "rotation": [t.rotation.w, t.rotation.x, t.rotation.y, t.rotation.z],
            "scale": list(t.scale.as_tuple()),
        },
        "visible": node.visible,
        "children": [node_to_json(child) for child in node.children],
    }


def node_from_json(data: dict, mesh_registry: dict | None = None) -> Node:
    registry = mesh_registry or {}
    transform_data = data.get("transform", {})
    transform = Transform(
        position=Vec3(*transform_data.get("position", (0, 0, 0))),
        rotation=Quaternion(*transform_data.get("rotation", (1, 0, 0, 0))),
        scale=Vec3(*transform_data.get("scale", (1, 1, 1))),
    )
    mesh_name = data.get("mesh")
    node = Node(data.get("name", "node"),
                mesh=registry.get(mesh_name) if mesh_name else None,
                material=_material_from_json(data.get("material", {})),
                transform=transform)
    node.visible = data.get("visible", True)
    for child in data.get("children", []):
        node.add(node_from_json(child, registry))
    return node


def scene_to_json(scene: Scene) -> str:
    data = {
        "version": 1,
        "root": node_to_json(scene.root),
        "camera": {
            "position": list(scene.camera.position.as_tuple()),
            "target": list(scene.camera.target.as_tuple()),
        },
        "background": list(scene.background),
        "fog_density": scene.fog_density,
        "fog_color": list(scene.fog_color),
    }
    return json.dumps(data, indent=2)


def scene_from_json(text: str, mesh_registry: dict | None = None) -> Scene:
    data = json.loads(text)
    scene = Scene()
    scene.root = node_from_json(data["root"], mesh_registry)
    camera = data.get("camera", {})
    if "position" in camera:
        scene.camera.position = Vec3(*camera["position"])
    if "target" in camera:
        scene.camera.target = Vec3(*camera["target"])
    if "background" in data:
        scene.background = tuple(data["background"])
    scene.fog_density = data.get("fog_density", scene.fog_density)
    if "fog_color" in data:
        scene.fog_color = tuple(data["fog_color"])
    return scene
