"""M3-01 Blender Cycles Renderer — headless deterministic bridge.

Invoked by ``blender-engine.ts`` as::

    blender --background --factory-startup --disable-autoexec \
            --python-exit-code 1 --python blender-bridge.py -- <job.json>

The frozen job JSON carries ``width``, ``height``, ``fps``, ``durationInFrames``,
``frames: [{ frame, seed, outputPath, cameraPose }]``, ``stage``, ``slots`` and
``renderSettings``. This script builds the requested procedural PBR stage with
Blender 4.2 Principled BSDF nodes, configures Cycles deterministically and
renders each requested frame with its own explicit seed and camera pose.

Determinism notes (verified against Blender 4.2.9 LTS on an 8-core Xeon):
  - Cycles CPU accumulation is deterministic when ``use_animated_seed`` and
    adaptive sampling are off, the thread count is fixed and denoising is off;
    the same frame in ``[0, 12]`` vs ``[12, 0]`` order is byte-identical.
  - OpenImageDenoise is NOT bit-stable on this build even with a fixed thread
    count, pure-RGB passes and single-frame renders (its threaded reductions
    cause ±1 LSB variation). The engine therefore defaults ``useDenoising`` to
    false; when a caller explicitly opts in, the bridge still configures OIDN
    exactly as requested and the caller accepts that variance.
  - Blender still appends time-varying PNG metadata chunks (``tEXt`` with
    ``Date``/``RenderTime``, ``eXIf``, ``oFFs``, ``pHYs``). ``strip_png_metadata``
    drops every non-critical chunk after each render so the final file is a pure
    function of the build, the seed and the pose.

Only ``bpy``/``mathutils`` plus the Python standard library are used, so the
script runs from ``--factory-startup`` with no add-on or network access.
"""

import json
import math
import os
import struct
import sys

import bpy
from mathutils import Quaternion, Vector

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
PNG_CRITICAL_CHUNKS = {b"IHDR", b"PLTE", b"IDAT", b"IEND"}

DEFAULT_COLORS = ["#e8d9c0", "#c98b6b", "#7fa7a0", "#5b6b8c"]

# `slots.screenImagePath` is loaded with `bpy.data.images.load`, so it is an
# arbitrary-file read. Only these image extensions may reach the loader; the
# TypeScript adapter/engine enforce the same allowlist.
SCREEN_IMAGE_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".exr",
    ".hdr",
    ".tif",
    ".tiff",
    ".bmp",
}


# ---------------------------------------------------------------------------
# Job loading
# ---------------------------------------------------------------------------


def load_job():
    argv = sys.argv
    if "--" not in argv:
        raise RuntimeError("blender-bridge: expected a job JSON path after '--'")
    tail = argv[argv.index("--") + 1 :]
    if not tail:
        raise RuntimeError("blender-bridge: expected a job JSON path after '--'")
    with open(tail[0], "r", encoding="utf-8") as handle:
        return json.load(handle)


# ---------------------------------------------------------------------------
# Colour + material helpers
# ---------------------------------------------------------------------------


def clamp(value, minimum, maximum):
    return max(minimum, min(maximum, value))


def hex_to_srgb(value, fallback):
    text = value if isinstance(value, str) else fallback
    text = text.strip()
    if text.startswith("#"):
        text = text[1:]
    if len(text) == 3:
        text = "".join(character * 2 for character in text)
    if len(text) != 6:
        return hex_to_srgb(fallback, "808080")
    try:
        return (
            int(text[0:2], 16) / 255.0,
            int(text[2:4], 16) / 255.0,
            int(text[4:6], 16) / 255.0,
        )
    except ValueError:
        return hex_to_srgb(fallback, "808080")


def srgb_channel_to_linear(channel):
    if channel <= 0.04045:
        return channel / 12.92
    return ((channel + 0.055) / 1.055) ** 2.4


def hex_to_linear(value, fallback):
    red, green, blue = hex_to_srgb(value, fallback)
    return (
        srgb_channel_to_linear(red),
        srgb_channel_to_linear(green),
        srgb_channel_to_linear(blue),
    )


def set_socket(bsdf, name, value):
    socket = bsdf.inputs.get(name)
    if socket is not None:
        socket.default_value = value


def principled_material(
    name,
    base_color,
    metallic=0.0,
    roughness=0.5,
    transmission=0.0,
    coat=0.0,
    emission_color=None,
    emission_strength=0.0,
    alpha=1.0,
):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    bsdf = material.node_tree.nodes.get("Principled BSDF")
    if bsdf is None:
        raise RuntimeError("blender-bridge: Principled BSDF node is missing")
    set_socket(bsdf, "Base Color", (base_color[0], base_color[1], base_color[2], 1.0))
    set_socket(bsdf, "Metallic", metallic)
    set_socket(bsdf, "Roughness", roughness)
    # Blender 4.2 renamed these sockets; the names below are verified against
    # 4.2.9 LTS ("Transmission Weight", "Coat Weight", "Emission Color").
    set_socket(bsdf, "Transmission Weight", transmission)
    set_socket(bsdf, "Coat Weight", coat)
    set_socket(bsdf, "Alpha", alpha)
    if emission_color is not None:
        set_socket(
            bsdf,
            "Emission Color",
            (emission_color[0], emission_color[1], emission_color[2], 1.0),
        )
        set_socket(bsdf, "Emission Strength", emission_strength)
    return material


def emissive_material(name, color, strength):
    return principled_material(
        name,
        base_color=color,
        metallic=0.0,
        roughness=0.35,
        emission_color=color,
        emission_strength=strength,
    )


def assign_material(obj, material):
    obj.data.materials.append(material)
    return obj


def shade_smooth(obj):
    for polygon in obj.data.polygons:
        polygon.use_smooth = True


# ---------------------------------------------------------------------------
# Geometry helpers
# ---------------------------------------------------------------------------


def add_plane(name, size, location, rotation=(0.0, 0.0, 0.0), material=None):
    bpy.ops.mesh.primitive_plane_add(size=size, location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = name
    if material is not None:
        assign_material(obj, material)
    return obj


def add_cube(name, location, scale, material=None, bevel=0.0, bevel_segments=2):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    if bevel > 0.0:
        modifier = obj.modifiers.new(name="Bevel", type="BEVEL")
        modifier.width = bevel
        modifier.segments = bevel_segments
        modifier.limit_method = "ANGLE"
    if material is not None:
        assign_material(obj, material)
    return obj


def add_cylinder(name, radius, depth, location, material=None, vertices=64):
    bpy.ops.mesh.primitive_cylinder_add(
        radius=radius, depth=depth, location=location, vertices=vertices
    )
    obj = bpy.context.object
    obj.name = name
    if material is not None:
        assign_material(obj, material)
    return obj


def add_cone(name, radius, depth, location, material=None, vertices=64):
    bpy.ops.mesh.primitive_cone_add(
        radius1=radius, depth=depth, location=location, vertices=vertices
    )
    obj = bpy.context.object
    obj.name = name
    if material is not None:
        assign_material(obj, material)
    return obj


def add_sphere(name, radius, location, material=None):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=radius, location=location, segments=32, ring_count=16)
    obj = bpy.context.object
    obj.name = name
    shade_smooth(obj)
    if material is not None:
        assign_material(obj, material)
    return obj


def add_text(name, body, location, size, material, rotation=(math.pi / 2.0, 0.0, 0.0)):
    curve = bpy.data.curves.new(name, type="FONT")
    curve.body = body
    curve.align_x = "CENTER"
    curve.align_y = "CENTER"
    curve.size = size
    curve.extrude = 0.01
    curve.resolution_u = 4
    obj = bpy.data.objects.new(name, curve)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = Vector(location)
    obj.rotation_euler = rotation
    if material is not None:
        assign_material(obj, material)
    return obj


# ---------------------------------------------------------------------------
# Lighting + world helpers
# ---------------------------------------------------------------------------


def point_at(obj, target):
    direction = Vector(target) - obj.location
    if direction.length < 1e-9:
        return
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def add_area_light(name, location, energy, size, target=(0.0, 0.0, 1.0), color=(1.0, 1.0, 1.0)):
    light_data = bpy.data.lights.new(name, type="AREA")
    light_data.energy = energy
    light_data.size = size
    light_data.color = color
    obj = bpy.data.objects.new(name, light_data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = Vector(location)
    point_at(obj, target)
    return obj


def configure_world(scene, color, strength):
    world = bpy.data.worlds.new("BlenderBridgeWorld")
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    if background is not None:
        background.inputs[0].default_value = (color[0], color[1], color[2], 1.0)
        background.inputs[1].default_value = strength
    scene.world = world
    return world


# ---------------------------------------------------------------------------
# Stage presets
# ---------------------------------------------------------------------------


def stage_frosted_glass_showcase(scene, slots):
    colors = slots.get("colors") or DEFAULT_COLORS
    accent = hex_to_linear(slots.get("accentColor"), colors[0] if colors else "#e8d9c0")
    metal = hex_to_linear(colors[0] if colors else "#2b2f36", "#2b2f36")
    metallic = clamp(float(slots.get("metallic", 0.85)), 0.0, 1.0)
    roughness = clamp(float(slots.get("roughness", 0.28)), 0.0, 1.0)
    intensity = clamp(float(slots.get("lightIntensity", 1.0)), 0.0, 1000.0)
    title = slots.get("title") or "MOTION"

    configure_world(scene, (0.012, 0.014, 0.02), 0.35)

    base_material = principled_material(
        "AnodizedBase", metal, metallic=metallic, roughness=roughness
    )
    glass_material = principled_material(
        "FrostedGlass",
        (0.72, 0.82, 0.9),
        metallic=0.0,
        roughness=0.22,
        transmission=1.0,
        coat=0.35,
    )
    accent_material = emissive_material("Accent", accent, 1.5 + 3.0 * intensity)
    chrome_material = principled_material(
        "Chrome", (0.85, 0.86, 0.9), metallic=1.0, roughness=0.08
    )

    add_cylinder("StageBase", radius=3.0, depth=0.4, location=(0.0, 0.0, 0.2), material=base_material)
    # A second, thinner anodized ring for a layered "product plinth" read.
    add_cylinder(
        "StageInset", radius=2.5, depth=0.08, location=(0.0, 0.0, 0.44), material=base_material
    )
    add_cube(
        "GlassSlab",
        location=(0.0, 0.0, 0.56),
        scale=(2.2, 1.4, 0.16),
        material=glass_material,
        bevel=0.06,
    )

    if slots.get("screenImagePath"):
        add_screen_panel(scene, slots["screenImagePath"], (0.0, 0.72, 1.35), (1.9, 1.1), accent)
    else:
        add_plane(
            "AccentPanel",
            size=1.0,
            location=(0.0, 0.78, 1.32),
            rotation=(math.pi / 2.0, 0.0, 0.0),
            material=accent_material,
        ).scale = (1.9, 1.1, 1.0)

    add_text("Title", title, (0.0, -0.1, 1.55), 0.34, accent_material)
    add_sphere("ChromeOrbA", 0.2, (-1.25, -0.5, 0.62), chrome_material)
    add_sphere("ChromeOrbB", 0.14, (1.3, -0.35, 0.6), chrome_material)

    add_area_light("KeyLight", (4.5, -4.5, 5.0), 650.0 * intensity, 4.0, (0.0, 0.0, 0.9))
    add_area_light(
        "FillLight", (-4.0, -2.5, 2.6), 260.0 * intensity, 3.0, (0.0, 0.0, 0.8)
    )
    add_area_light(
        "RimLight",
        (0.5, 4.5, 4.0),
        520.0 * intensity,
        3.0,
        (0.0, 0.0, 1.0),
        color=(0.72, 0.84, 1.0),
    )


def stage_obsidian_metal_data_stage(scene, slots):
    colors = slots.get("colors") or DEFAULT_COLORS
    accent = hex_to_linear(slots.get("accentColor"), "#22d3ee")
    metallic = clamp(float(slots.get("metallic", 0.92)), 0.0, 1.0)
    roughness = clamp(float(slots.get("roughness", 0.08)), 0.0, 1.0)
    intensity = clamp(float(slots.get("lightIntensity", 1.0)), 0.0, 1000.0)
    title = slots.get("title") or "DATA STAGE"
    raw_values = slots.get("values") or [0.18, 0.42, 0.66, 0.9, 0.55, 0.33]
    values = [clamp(float(value), 0.0, 1.0) for value in raw_values]

    configure_world(scene, (0.004, 0.005, 0.008), 0.2)

    obsidian_material = principled_material(
        "Obsidian", (0.015, 0.017, 0.024), metallic=metallic, roughness=roughness
    )
    pedestal_material = principled_material(
        "Pedestal", (0.02, 0.022, 0.03), metallic=0.8, roughness=0.18
    )
    accent_material = emissive_material("DataAccent", accent, 2.0 + 5.0 * intensity)
    title_material = emissive_material("TitleGlow", accent, 1.4)

    add_plane("ObsidianFloor", size=40.0, location=(0.0, 0.0, 0.0), material=obsidian_material)
    add_cube(
        "PedestalSlab",
        location=(0.0, 0.0, 0.16),
        scale=(7.4, 2.2, 0.32),
        material=pedestal_material,
        bevel=0.04,
    )
    add_plane(
        "Backdrop",
        size=24.0,
        location=(0.0, 5.5, 4.0),
        rotation=(math.pi / 2.0, 0.0, 0.0),
        material=obsidian_material,
    )

    count = len(values)
    spacing = 1.05
    start_x = -((count - 1) * spacing) / 2.0
    for index, value in enumerate(values):
        height = 0.35 + value * 2.4
        add_cube(
            "DataBar%02d" % index,
            location=(start_x + index * spacing, 0.0, 0.32 + height / 2.0),
            scale=(0.5, 0.5, height),
            material=accent_material,
            bevel=0.04,
        )
        add_cylinder(
            "DataCap%02d" % index,
            radius=0.06,
            depth=0.06,
            location=(start_x + index * spacing, 0.0, 0.32 + height + 0.03),
            material=title_material,
            vertices=24,
        )

    add_text("Title", title, (0.0, -2.6, 2.4), 0.5, title_material)

    add_area_light("KeyLight", (5.0, -5.0, 6.0), 700.0 * intensity, 5.0, (0.0, 0.0, 1.0))
    add_area_light(
        "RimLight",
        (-4.0, 4.0, 5.0),
        560.0 * intensity,
        3.5,
        (0.0, 0.0, 1.0),
        color=(0.55, 0.78, 1.0),
    )
    add_area_light("FillLight", (0.0, -6.0, 2.2), 180.0 * intensity, 4.0, (0.0, 0.0, 0.8))


def stage_storybook_miniature_diorama(scene, slots):
    colors = slots.get("colors") or DEFAULT_COLORS
    clay = hex_to_linear(colors[0] if colors else "#e8d9c0", "#e8d9c0")
    accent = hex_to_linear(slots.get("accentColor"), colors[1] if len(colors) > 1 else "#c98b6b")
    leaf = hex_to_linear(colors[2] if len(colors) > 2 else "#7fa7a0", "#7fa7a0")
    roof = hex_to_linear(colors[3] if len(colors) > 3 else "#5b6b8c", "#5b6b8c")
    roughness = clamp(float(slots.get("roughness", 0.85)), 0.0, 1.0)
    intensity = clamp(float(slots.get("lightIntensity", 1.0)), 0.0, 1000.0)
    title = slots.get("title") or "STORYBOOK"

    configure_world(scene, (0.05, 0.045, 0.04), 0.4)

    clay_material = principled_material("Clay", clay, metallic=0.0, roughness=roughness)
    accent_material = principled_material("ClayAccent", accent, metallic=0.0, roughness=roughness)
    leaf_material = principled_material("Leaf", leaf, metallic=0.0, roughness=roughness)
    roof_material = principled_material("Roof", roof, metallic=0.0, roughness=roughness)
    paper_material = principled_material("Paper", (0.95, 0.92, 0.86), metallic=0.0, roughness=0.95)
    title_material = principled_material("InkTitle", (0.09, 0.07, 0.06), metallic=0.0, roughness=0.9)

    add_cylinder(
        "DioramaGround", radius=4.0, depth=0.3, location=(0.0, 0.0, 0.15), material=clay_material
    )
    # Rounded "paper hill" blocks.
    add_cube(
        "HillA", location=(-1.6, 0.5, 0.55), scale=(1.8, 1.5, 0.6), material=accent_material, bevel=0.18
    )
    add_cube(
        "HillB", location=(1.7, 1.2, 0.45), scale=(1.5, 1.3, 0.5), material=leaf_material, bevel=0.16
    )
    add_cube(
        "HillC", location=(0.6, -1.6, 0.4), scale=(1.3, 1.1, 0.45), material=paper_material, bevel=0.15
    )

    # A small house: clay body + roof cone + door.
    add_cube(
        "HouseBody", location=(0.0, 0.7, 0.95), scale=(1.1, 1.0, 1.1), material=paper_material, bevel=0.05
    )
    add_cone("HouseRoof", radius=0.95, depth=0.75, location=(0.0, 0.7, 1.75), material=roof_material)
    add_cube(
        "HouseDoor", location=(0.0, 0.18, 0.65), scale=(0.28, 0.08, 0.5), material=title_material, bevel=0.02
    )

    # A tree: trunk + rounded foliage.
    add_cylinder(
        "TreeTrunk", radius=0.12, depth=1.0, location=(-1.9, -0.6, 0.8), material=accent_material, vertices=16
    )
    add_sphere("TreeFoliage", 0.55, (-1.9, -0.6, 1.55), leaf_material)

    add_text("Title", title, (0.0, 2.1, 1.9), 0.4, title_material, rotation=(math.pi / 2.0, 0.0, math.pi))

    add_area_light(
        "WarmKey", (4.0, -5.0, 5.0), 480.0 * intensity, 5.0, (0.0, 0.0, 1.0), color=(1.0, 0.9, 0.78)
    )
    add_area_light(
        "SoftFill", (-3.5, -2.0, 2.4), 190.0 * intensity, 4.0, (0.0, 0.0, 0.8), color=(0.85, 0.9, 1.0)
    )
    add_area_light(
        "BackRim", (0.0, 4.0, 3.4), 320.0 * intensity, 3.0, (0.0, 0.0, 1.2), color=(1.0, 0.82, 0.65)
    )


def validate_screen_image_path(image_path):
    """Fail closed on any path that must not reach ``bpy.data.images.load``.

    Mirrors ``screen-image.ts``: reject null bytes, relative paths, literal
    ``..`` traversal, non-image extensions, symlinks (including symlinked
    parents) and non-regular files. Returns the canonical path on success.
    """
    if not isinstance(image_path, str) or not image_path:
        raise ValueError("screenImagePath must be a non-empty string")
    if "\0" in image_path:
        raise ValueError("screenImagePath must not contain a null byte: %r" % image_path)
    if not os.path.isabs(image_path):
        raise ValueError("screenImagePath must be an absolute path: %r" % image_path)
    if ".." in image_path.replace("\\", "/").split("/"):
        raise ValueError('screenImagePath contains a literal ".." segment: %r' % image_path)
    extension = os.path.splitext(image_path)[1].lower()
    if extension not in SCREEN_IMAGE_EXTENSIONS:
        raise ValueError(
            "screenImagePath must use one of %s, received %r"
            % (", ".join(sorted(SCREEN_IMAGE_EXTENSIONS)), extension)
        )
    if os.path.islink(image_path):
        raise ValueError("screenImagePath must not be a symbolic link: %r" % image_path)
    real_path = os.path.realpath(image_path)
    if real_path != os.path.abspath(image_path):
        raise ValueError("screenImagePath must not traverse symbolic links: %r" % image_path)
    if not os.path.isfile(real_path):
        raise ValueError("screenImagePath must be a regular file: %r" % image_path)
    return real_path


def add_screen_panel(scene, image_path, location, size, fallback_color):
    # Validate before entering the try/except fallback below: a rejected path
    # must abort the render instead of silently loading an arbitrary file.
    resolved_image = validate_screen_image_path(image_path)
    obj = add_plane(
        "ScreenPanel",
        size=1.0,
        location=location,
        rotation=(math.pi / 2.0, 0.0, 0.0),
    )
    obj.scale = (size[0], size[1], 1.0)
    material = bpy.data.materials.new("ScreenTexture")
    material.use_nodes = True
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    try:
        image = bpy.data.images.load(resolved_image, check_existing=False)
        image.colorspace_settings.name = "sRGB"
        texture = nodes.new("ShaderNodeTexImage")
        texture.image = image
        texture.extension = "EXTEND"
        if bsdf is not None:
            links.new(texture.outputs["Color"], bsdf.inputs["Base Color"])
            set_socket(bsdf, "Roughness", 0.4)
            set_socket(bsdf, "Emission Color", (1.0, 1.0, 1.0, 1.0))
            set_socket(bsdf, "Emission Strength", 0.6)
    except Exception:  # noqa: BLE001 - a missing texture must not fail the render
        set_socket(bsdf, "Base Color", (fallback_color[0], fallback_color[1], fallback_color[2], 1.0))
        set_socket(bsdf, "Emission Color", (fallback_color[0], fallback_color[1], fallback_color[2], 1.0))
        set_socket(bsdf, "Emission Strength", 1.6)
    assign_material(obj, material)
    return obj


STAGES = {
    "frosted-glass-showcase": stage_frosted_glass_showcase,
    "obsidian-metal-data-stage": stage_obsidian_metal_data_stage,
    "storybook-miniature-diorama": stage_storybook_miniature_diorama,
}


# ---------------------------------------------------------------------------
# Render configuration
# ---------------------------------------------------------------------------


def configure_gpu(scene, device):
    scene.cycles.device = "GPU"
    try:
        preferences = bpy.context.preferences.addons["cycles"].preferences
        preferences.compute_device_type = device
        preferences.get_devices()
        enabled = False
        for candidate in preferences.devices:
            selected = candidate.type == device
            candidate.use = selected
            enabled = enabled or selected
        if not enabled:
            raise RuntimeError("no %s device reported by Cycles" % device)
    except Exception as error:  # noqa: BLE001 - re-raised with context below
        raise RuntimeError(
            "requested Cycles device %s is unavailable on this host: %s" % (device, error)
        )


def configure_render(scene, job, threads):
    settings = job.get("renderSettings") or {}
    device = settings.get("device", "CPU")
    transparent = bool(settings.get("transparentBackground", False))

    scene.render.engine = "CYCLES"
    if device == "CPU":
        scene.cycles.device = "CPU"
    else:
        configure_gpu(scene, device)

    scene.cycles.samples = max(1, int(settings.get("samples", 64)))
    scene.cycles.use_denoising = bool(settings.get("useDenoising", False))
    if scene.cycles.use_denoising:
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        # OIDN's albedo/normal auxiliary passes are refreshed asynchronously and
        # make otherwise identical renders differ by a few 8-bit values, so use
        # pure-RGB denoising when the caller explicitly opts in.
        scene.cycles.denoising_input_passes = "RGB"
    scene.cycles.use_animated_seed = False
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.seed = 0
    scene.cycles.max_bounces = 8
    scene.cycles.transmission_bounces = 8
    scene.cycles.glossy_bounces = 6

    # Fixed thread count + no adaptive sampling: the two knobs that make
    # per-frame accumulation order-independent on a multi-core CPU.
    scene.render.threads_mode = "FIXED"
    scene.render.threads = max(1, int(threads))
    scene.render.use_persistent_data = False
    scene.render.use_stamp = False
    scene.render.use_file_extension = False

    # The validated camera rig's motion blur is forwarded by the engine; never
    # silently ignore it.
    motion_blur = job.get("motionBlur") or {}
    scene.render.use_motion_blur = bool(motion_blur.get("enabled", False))
    scene.render.motion_blur_shutter = float(motion_blur.get("shutter", 0.5))

    scene.render.resolution_x = int(job["width"])
    scene.render.resolution_y = int(job["height"])
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = transparent
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
    scene.render.image_settings.color_depth = "8"
    scene.render.image_settings.compression = 15

    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0


def setup_camera(scene):
    camera_data = bpy.data.cameras.new("BlenderBridgeCamera")
    camera = bpy.data.objects.new("BlenderBridgeCamera", camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    return camera


def apply_camera_pose(camera, pose):
    position = pose["position"]
    target = pose["target"]
    camera.location = Vector((float(position["x"]), float(position["y"]), float(position["z"])))
    direction = Vector((float(target["x"]), float(target["y"]), float(target["z"]))) - camera.location
    if direction.length < 1e-9:
        direction = Vector((0.0, 0.0, -1.0))
    quaternion = direction.to_track_quat("-Z", "Y")
    roll = math.radians(float(pose.get("rollDeg", 0.0)))
    if abs(roll) > 1e-12:
        # Post-multiply: rotate around the camera's own (local) view axis.
        quaternion = quaternion @ Quaternion((0.0, 0.0, 1.0), roll)
    camera.rotation_mode = "QUATERNION"
    camera.rotation_quaternion = quaternion

    camera.data.lens = float(pose["focalLengthMm"])
    camera.data.sensor_width = float(pose["sensorWidthMm"])
    camera.data.sensor_fit = "HORIZONTAL"
    camera.data.dof.use_dof = bool(pose.get("dofEnabled", False))
    camera.data.dof.focus_distance = max(float(pose["focusDistance"]), 1e-3)
    camera.data.dof.aperture_fstop = max(float(pose["fStop"]), 0.7)
    camera.data.dof.aperture_blades = 7


# ---------------------------------------------------------------------------
# Deterministic PNG finalisation
# ---------------------------------------------------------------------------


def strip_png_metadata(path):
    """Drop every ancillary chunk so the file is reproducible byte-for-byte.

    Blender embeds wall-clock metadata (``Date``/``RenderTime``) and fixed
    device chunks (``eXIf``/``oFFs``/``pHYs``). Only critical chunks affect the
    pixels, so keeping them and dropping the rest makes the PNG a pure function
    of the render result.
    """
    with open(path, "rb") as handle:
        data = handle.read()
    if data[:8] != PNG_MAGIC:
        raise RuntimeError("blender-bridge: render output is not a PNG: %s" % path)

    output = bytearray(PNG_MAGIC)
    offset = 8
    while offset < len(data):
        if offset + 8 > len(data):
            raise RuntimeError("blender-bridge: truncated PNG chunk header: %s" % path)
        length = struct.unpack(">I", data[offset : offset + 4])[0]
        chunk_type = data[offset + 4 : offset + 8]
        end = offset + 12 + length
        if end > len(data):
            raise RuntimeError("blender-bridge: truncated PNG chunk body: %s" % path)
        if chunk_type in PNG_CRITICAL_CHUNKS:
            output += data[offset:end]
        offset = end

    with open(path, "wb") as handle:
        handle.write(output)


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def main():
    job = load_job()

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    stage = job.get("stage", "frosted-glass-showcase")
    builder = STAGES.get(stage)
    if builder is None:
        raise RuntimeError(
            "blender-bridge: unknown stage %r (expected one of %s)"
            % (stage, ", ".join(sorted(STAGES)))
        )

    slots = job.get("slots") or {}
    builder(scene, slots)

    threads = job.get("threads")
    if threads is None:
        threads = min(8, os.cpu_count() or 1)
    configure_render(scene, job, threads)

    camera = setup_camera(scene)

    rendered = 0
    for entry in job["frames"]:
        scene.cycles.seed = int(entry["seed"])
        apply_camera_pose(camera, entry["cameraPose"])
        scene.render.filepath = entry["outputPath"]
        bpy.ops.render.render(write_still=True)
        strip_png_metadata(entry["outputPath"])
        rendered += 1

    print("BLENDER_BRIDGE_OK frames=%d stage=%s" % (rendered, stage))


main()
