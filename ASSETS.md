# Asset and tool record (checked 30 December 2026)

| Item | Version | Source | Licence | Shipped in app? |
|---|---|---|---|---|
| MPFB code | v2.0.18 | github.com/makehumancommunity/mpfb2 | GPLv3 | No, build tool only |
| MPFB base mesh, targets, rigs, weights | v2.0.18 | same repository, src/mpfb/data | CC0 1.0 | Yes |
| Blender | 4.5.18 LTS | download.blender.org | GPL | No, build tool only |
| three.js | 0.170.0 | cdn.jsdelivr.net/npm/three | MIT | Yes |
| gltf-validator | 2.0.0-dev.3.10 | npm | Apache 2.0 | No, build check only |

Stage 1 uses no external asset packs.

Stage 3D adds MakeHuman faceunits01 (CC0 1.0), https://files.makehumancommunity.org/functional/faceunits01.zip, and MPFB face targets (CC0 1.0).

Stage 3E adds skin textures from MakeHuman system assets (CC0 1.0), https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip, resized with sharp 0.33.5 (Apache 2.0, build only).
