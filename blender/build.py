"""Stage 1: generate rigged test characters with MPFB and report what is really there."""
import bpy, addon_utils, json, math, os, sys
from mathutils import Vector, Quaternion

addon_utils.enable("bl_ext.user_default.mpfb", default_set=True)
from bl_ext.user_default.mpfb.services.humanservice import HumanService
from bl_ext.user_default.mpfb.services.targetservice import TargetService
from bl_ext.user_default.mpfb.services.locationservice import LocationService

OUT = sys.argv[sys.argv.index("--") + 1]
os.makedirs(OUT, exist_ok=True)

# name: (gender, height, muscle, weight)   gender 0 = female, 1 = male
CHARACTERS = {
    "male_base": (1.0, 0.5, 0.5, 0.5),
    "female_base": (0.0, 0.5, 0.5, 0.5),
    "male_short_slim": (1.0, 0.15, 0.4, 0.2),
    "male_tall_muscular": (1.0, 0.85, 0.95, 0.65),
}

def active(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

def strip_helpers(mesh):
    """Keep only the 'body' vertex group (MakeHuman helper geometry is removed)."""
    import bmesh
    idx = mesh.vertex_groups["body"].index
    bm = bmesh.new()
    bm.from_mesh(mesh.data)
    layer = bm.verts.layers.deform.active
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if idx not in v[layer]], context="VERTS")
    bm.to_mesh(mesh.data)
    bm.free()

def limit_weights(mesh, rig):
    bones = {b.name for b in rig.data.bones}
    unweighted = 0
    for v in mesh.data.vertices:
        all_groups = [(g.group, g.weight) for g in v.groups]
        keep = sorted([(i, w) for i, w in all_groups
                       if mesh.vertex_groups[i].name in bones and w > 0], key=lambda x: -x[1])[:4]
        total = sum(w for _, w in keep)
        for i, _ in all_groups:
            mesh.vertex_groups[i].remove([v.index])
        if total == 0:
            unweighted += 1
            continue
        for i, w in keep:
            mesh.vertex_groups[i].add([v.index], w / total, "REPLACE")
    for g in [g for g in mesh.vertex_groups if g.name not in bones]:
        mesh.vertex_groups.remove(g)
    return unweighted

def add_bend_test(rig):
    bends = {"lowerarm_l": -80, "lowerarm_r": -80, "calf_l": 80, "calf_r": 80}
    missing = [n for n in bends if n not in rig.pose.bones]
    if missing:
        raise RuntimeError(f"Missing bones {missing}. Found: {[b.name for b in rig.data.bones]}")
    active(rig)
    rig.animation_data_create()
    rig.animation_data.action = bpy.data.actions.new("test_bend")
    for name, degrees in bends.items():
        pb = rig.pose.bones[name]
        pb.rotation_mode = "QUATERNION"
        axis = pb.bone.matrix_local.to_3x3().inverted() @ Vector((1, 0, 0))
        for frame, amount in ((1, 0), (24, degrees), (48, 0)):
            pb.rotation_quaternion = Quaternion(axis, math.radians(amount))
            pb.keyframe_insert("rotation_quaternion", frame=frame)
    bpy.context.scene.frame_start, bpy.context.scene.frame_end = 1, 48
    bpy.context.scene.frame_set(1)

def build(name, gender, height, muscle, weight):
    bpy.ops.wm.read_homefile(use_empty=True)
    macros = TargetService.get_default_macro_info_dict()
    macros.update(gender=gender, height=height, muscle=muscle, weight=weight)
    mesh = HumanService.create_human(macro_detail_dict=macros)
    rig = HumanService.add_builtin_rig(mesh, "game_engine")

    active(mesh)
    if mesh.data.shape_keys:  # bake the body shape into the vertices
        bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
    for m in [m for m in mesh.modifiers if m.type != "ARMATURE"]:
        mesh.modifiers.remove(m)
    strip_helpers(mesh)
    unweighted = limit_weights(mesh, rig)

    mat = bpy.data.materials.new("skin")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.55, 0.33, 0.23, 1)
    bsdf.inputs["Roughness"].default_value = 0.6
    mesh.data.materials.clear()
    mesh.data.materials.append(mat)
    for p in mesh.data.polygons:
        p.use_smooth = True
    add_bend_test(rig)

    path = os.path.join(OUT, f"{name}.glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_tangents=True,
                              export_animations=True, export_skins=True)
    zs = [v.co.z for v in mesh.data.vertices]
    mesh.data.calc_loop_triangles()
    return {
        "height_m": round(max(zs) - min(zs), 3),
        "triangles": len(mesh.data.loop_triangles),
        "vertices": len(mesh.data.vertices),
        "unweighted_vertices": unweighted,
        "bones": [b.name for b in rig.data.bones],
        "bytes": os.path.getsize(path),
    }

report = {"blender": bpy.app.version_string, "characters": {}}
for name, params in CHARACTERS.items():
    report["characters"][name] = build(name, *params)

# Inventory of the real face targets, so slider names are never guessed.
root = LocationService.get_mpfb_data("targets")
report["targets"] = {
    folder: sorted(f for f in os.listdir(os.path.join(root, folder)))
    for folder in ("nose", "chin", "eyes", "cheek", "mouth")
    if os.path.isdir(os.path.join(root, folder))
}
report["target_folders"] = sorted(os.listdir(root))
with open(os.path.join(OUT, "report.json"), "w") as f:
    json.dump(report, f, indent=2)

bad = {n: c["unweighted_vertices"] for n, c in report["characters"].items() if c["unweighted_vertices"]}
if bad:
    raise RuntimeError(f"Unweighted vertices: {bad}")
