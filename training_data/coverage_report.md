# Savage DRX Ground-Truth Coverage Matrix

Auto-generated from all `270` official `script/standard/objects/*.object` definitions in `savage0.s2z` (`public/assets/params.json`).

## Summary (Core Playable RTS Objects)

| Category | Total | In `config.js` | Official Model Extracted | Renders Official Mesh | Seen in 43 Demos | In Loop A Suite | In Loop B Suite |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Units** | 23 | 15/23 (65%) | 14/23 (61%) | 14/23 (61%) | 14/23 (61%) | 6/23 (26%) | 12/23 (52%) |
| **Weapons** | 27 | 24/27 (89%) | 20/27 (74%) | 20/27 (74%) | 25/27 (93%) | 6/27 (22%) | 15/27 (56%) |
| **Items** | 25 | 16/25 (64%) | 16/25 (64%) | 16/25 (64%) | 16/25 (64%) | 15/25 (60%) | 16/25 (64%) |
| **Buildings** | 35 | 32/35 (91%) | 31/35 (89%) | 31/35 (89%) | 32/35 (91%) | 6/35 (17%) | 2/35 (6%) |
| **Upgrades** | 17 | 17/17 (100%) | 17/17 (100%) | 17/17 (100%) | 0/17 (0%) | 0/17 (0%) | 0/17 (0%) |
| **CORE TOTAL** | **127** | **81.9%** | **77.2%** | **77.2%** | **68.5%** | **26.0%** | **35.4%** |

Tech-tree dependency edges tracked: **218**.

## Tactical Items & Deployables Detail

| Object | Race | Tier | Prereq | Official Model | Config | Model Extracted | Loop A | Loop B | Corpus Hits |
| :--- | :--- | :---: | :--- | :--- | :---: | :---: | :---: | :---: | ---: |
| `beast_altar_entropy` | beast | T3 | `beast_entropy_shrine` | `altar_entropy.model` | N | N | N | N | 0 |
| `beast_altar_fire` | beast | T3 | `beast_fire_shrine` | `altar_fire.model` | N | N | N | N | 0 |
| `beast_altar_strata` | beast | T3 | `beast_strata_shrine` | `altar_strata.model` | N | N | N | N | 0 |
| `beast_boomshroom` | beast | T1 | `—` | `mushrooms_projectile.model` | N | N | N | N | 0 |
| `beast_camouflage` | beast | T3 | `beast_strata_shrine` | `mistshroud_projectile.model` | Y | Y | Y | Y | 26214 |
| `beast_fire_trap` | beast | T3 | `beast_fire_shrine` | `fireward_projectile.model` | Y | Y | Y | Y | 5226903 |
| `beast_immolate` | beast | T3 | `beast_fire_shrine` | `sacrifice_projectile.model` | Y | Y | Y | Y | 7785 |
| `beast_mana_stone` | beast | T3 | `beast_arcana` | `manast_projectile.model` | Y | Y | Y | Y | 50467 |
| `beast_protect` | beast | T3 | `beast_strata_shrine` | `stormshield_projectile.model` | Y | Y | Y | Y | 59490 |
| `beast_sheepify` | beast | T1 | `—` | `sphere_projectile.model` | N | N | N | N | 0 |
| `beast_snare` | beast | T3 | `beast_entropy_shrine` | `snare_projectile.model` | Y | Y | Y | Y | 1144 |
| `beast_stamina_boost` | beast | T3 | `beast_arcana` | `frenzy_projectile.model` | Y | Y | Y | Y | 77747 |
| `beast_tracking_sense` | beast | T3 | `beast_entropy_shrine` | `—` | Y | Y | Y | Y | 61 |
| `human_ammo_pack` | human | T2 | `human_research_center` | `—` | Y | Y | N | Y | 44155 |
| `human_cache_chemical` | human | T3 | `human_chemical_factory` | `cache_chem.model` | N | N | N | N | 0 |
| `human_cache_electric` | human | T3 | `human_electric_factory` | `cache_elec.model` | N | N | N | N | 0 |
| `human_cache_magnetic` | human | T3 | `human_magnetic_factory` | `cache_mag.model` | N | N | N | N | 0 |
| `human_demo_pack` | human | T3 | `human_chemical_factory` | `demopack_projectile.model` | Y | Y | Y | Y | 55991 |
| `human_disruptor` | human | T3 | `human_electric_factory` | `disrupter_projectile.model` | Y | Y | Y | Y | 8252 |
| `human_force_field` | human | T1 | `—` | `—` | N | N | N | N | 0 |
| `human_imobilizer` | human | T3 | `human_magnetic_factory` | `immobilizer_projectile.model` | Y | Y | Y | Y | 12865 |
| `human_landmine` | human | T3 | `human_chemical_factory` | `land_mine_projectile.model` | Y | Y | Y | Y | 3908552 |
| `human_medkit` | human | T2 | `human_research_center` | `medpack_projectile.model` | Y | Y | Y | Y | 126787 |
| `human_motion_sensor` | human | T3 | `human_magnetic_factory` | `electric_eye.model` | Y | Y | Y | Y | 2698350 |
| `human_relocater` | human | T3 | `human_electric_factory` | `relocator_projectile.model` | Y | Y | Y | Y | 2968926 |
