"""Generation d'une spec de jeu complete a partir d'un prompt utilisateur.

Sortie : specs/<slug>.json — la spec consommee par engine/engine.js.
Utilise Mistral si MISTRAL_API_KEY est defini, sinon un generateur
deterministe base de regles (biomes, quetes, PNJ, ennemis, boss).
"""
import argparse
import hashlib
import json
import math
import pathlib
import random
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from llm import call_llm, has_llm  # noqa: E402

ROOT = pathlib.Path(__file__).parent.parent
SPECS = ROOT / "specs"

THEME_KEYWORDS = {
    "brule": {"name": "Terres brûlées", "color": "#5a3020", "props": "lava", "propColor": "#3a2020"},
    "cendre": {"name": "Terres brûlées", "color": "#5a3020", "props": "lava", "propColor": "#3a2020"},
    "dragon": {"name": "Terres brûlées", "color": "#5a3020", "props": "lava", "propColor": "#3a2020"},
    "glace": {"name": "Toundra gelée", "color": "#c8d8e8", "props": "snow", "propColor": "#d8e0e8"},
    "neige": {"name": "Toundra gelée", "color": "#c8d8e8", "props": "snow", "propColor": "#d8e0e8"},
    "hiver": {"name": "Toundra gelée", "color": "#c8d8e8", "props": "snow", "propColor": "#d8e0e8"},
    "foret": {"name": "Forêt ancienne", "color": "#2f5a2f", "props": "forest", "propColor": "#2f6a2f"},
    "forest": {"name": "Forêt ancienne", "color": "#2f5a2f", "props": "forest", "propColor": "#2f6a2f"},
    "bois": {"name": "Forêt ancienne", "color": "#2f5a2f", "props": "forest", "propColor": "#2f6a2f"},
    "maudit": {"name": "Forêt maudite", "color": "#3a4a30", "props": "dead", "propColor": "#4a4038"},
    "lave": {"name": "Terres brûlées", "color": "#5a3020", "props": "lava", "propColor": "#3a2020"},
    "volcan": {"name": "Terres brûlées", "color": "#5a3020", "props": "lava", "propColor": "#3a2020"},
    "feu": {"name": "Terres brûlées", "color": "#5a3020", "props": "lava", "propColor": "#3a2020"},
    "desert": {"name": "Dunes arides", "color": "#c0a860", "props": "rock", "propColor": "#a89050"},
    "montagne": {"name": "Crêtes rocheuses", "color": "#7a7a72", "props": "rock", "propColor": "#8a8a82"},
    "marais": {"name": "Marais d'ombre", "color": "#3a4a3a", "props": "dead", "propColor": "#4a5040"},
    "swamp": {"name": "Marais d'ombre", "color": "#3a4a3a", "props": "dead", "propColor": "#4a5040"},
}

ENEMY_PRESETS = {
    "snow": {"name": "Loup des glaces", "name_ranged": "Lancier des glaces", "color": "#a8c8e0"},
    "forest": {"name": "Loup sauvage", "name_ranged": "Archier sylvain", "color": "#6a5a48"},
    "dead": {"name": "Squelette errant", "name_ranged": "Os-lanceur", "color": "#c8c0b0"},
    "lava": {"name": "Golem de magma", "name_ranged": "Cracheur de magma", "color": "#c05020"},
    "rock": {"name": "Harpy des crêtes", "name_ranged": "Harpy lanceuse", "color": "#9a9088"},
    "default": {"name": "Gobelin pillard", "name_ranged": "Gobelin frondeur", "color": "#5a8040"},
}

NAME_SYLLA = ["ael", "bran", "cor", "dra", "eld", "fen", "gal", "hor", "ith", "jor",
              "kal", "lyr", "mor", "nyn", "oth", "pra", "quel", "rha", "syl", "thal",
              "um", "var", "wyn", "xan", "yr", "zeph"]
NAME_SUFFIX = ["dor", "wen", "gar", "mir", "thas", "iel", "rok", "wyn", "dra", "las"]


def gen_name(rng: random.Random) -> str:
    return (rng.choice(NAME_SYLLA) + rng.choice(NAME_SUFFIX)).capitalize()


def slugify(text: str) -> str:
    text = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")
    return text or "jeu"


def _norm(text: str) -> str:
    import unicodedata
    return "".join(c for c in unicodedata.normalize("NFD", text.lower())
                   if unicodedata.category(c) != "Mn")


def detect_themes(prompt: str) -> list[str]:
    low = _norm(prompt)
    found = []
    seen = set()
    for kw in THEME_KEYWORDS:
        if _norm(kw) in low:
            biome_name = THEME_KEYWORDS[kw]["name"]
            if biome_name not in seen:
                seen.add(biome_name)
                found.append(kw)
    return found[:3] or ["foret"]


SUBJECT_RE = re.compile(
    r"(?:recrée|recree|crée|cree|créer|creer|fais|fait|génère|genere|veux|envie)"
    r"(?:[\s-]*(?:moi|nous))?\s+(.{3,140})",
    re.IGNORECASE,
)


def extract_subject(prompt: str) -> str:
    m = SUBJECT_RE.search(prompt)
    if not m:
        return ""
    subject = m.group(1).strip(" .!?")
    subject = re.sub(r"^(?:un|une|des|le|la|les|de|du|d')\s+", "", subject, flags=re.IGNORECASE)
    return subject.strip()[:120]


def title_from_prompt(prompt: str) -> str:
    subject = extract_subject(prompt)
    if not subject:
        return ""
    candidate = re.split(r"\s+(?:avec|et|qui)\s+", subject, flags=re.IGNORECASE)[0]
    candidate = candidate.strip(" ,.!?-\"«»“”")
    if 4 <= len(candidate) <= 48:
        return candidate
    return ""


CLASS_KEYWORDS = {
    "mage": {"mage", "magie", "magique", "sorcier", "sorciere", "ensorceleur", "arcanes", "arcane"},
    "ranger": {"archer", "arc", "rodeur", "ranger", "chasseur", "fleche", "fleches"},
}


def detect_class(prompt: str) -> str:
    words = set(prompt.lower().replace("'", " ").replace(",", " ").split())
    words |= {w.rstrip("s") for w in words}
    for cls, kws in CLASS_KEYWORDS.items():
        if words & kws:
            return cls
    return "warrior"


CLASS_SKILLS = {
    "warrior": [
        {"id": "w1", "name": "Frappe ardente", "desc": "Frappe de zone autour de vous",
         "mp": 12, "damage": 30, "radius": 6, "color": "#e06030", "maxRank": 3, "level": 1, "class": "warrior"},
        {"id": "w2", "name": "Second souffle", "desc": "Restaure des points de vie",
         "mp": 16, "heal": 45, "color": "#60d080", "maxRank": 3, "level": 2, "class": "warrior"},
        {"id": "w3", "name": "Tourbillon d'acier", "desc": "Explosion de zone ample",
         "mp": 24, "damage": 55, "radius": 9, "color": "#d8b060", "maxRank": 3, "level": 4, "class": "warrior"},
    ],
    "mage": [
        {"id": "m1", "name": "Explosion arcanique", "desc": "Frappe de zone autour de vous",
         "mp": 12, "damage": 28, "radius": 6, "color": "#60a0ff", "maxRank": 3, "level": 1, "class": "mage"},
        {"id": "m2", "name": "Soin sacre", "desc": "Restaure des points de vie",
         "mp": 14, "heal": 40, "color": "#60d080", "maxRank": 3, "level": 2, "class": "mage"},
        {"id": "m3", "name": "Tempete de givre", "desc": "Explosion de zone ample",
         "mp": 22, "damage": 55, "radius": 9, "color": "#60b0e0", "maxRank": 3, "level": 4, "class": "mage"},
    ],
    "ranger": [
        {"id": "r1", "name": "Pluie de fleches", "desc": "Frappe de zone autour de vous",
         "mp": 10, "damage": 26, "radius": 6, "color": "#d8e0a0", "maxRank": 3, "level": 1, "class": "ranger"},
        {"id": "r2", "name": "Esquive ombrale", "desc": "Se releve vite et récupere des PV",
         "mp": 14, "heal": 30, "color": "#80d090", "maxRank": 3, "level": 2, "class": "ranger"},
        {"id": "r3", "name": "Vollee perforante", "desc": "Explosion de zone ample",
         "mp": 22, "damage": 52, "radius": 9, "color": "#c8d060", "maxRank": 3, "level": 4, "class": "ranger"},
    ],
}


def build_fallback_spec(prompt: str, name: str | None) -> dict:
    themes = detect_themes(prompt)
    rng = random.Random(int(hashlib.sha256(prompt.encode()).hexdigest()[:8], 16))
    seed = int(hashlib.sha256((prompt + "seed").encode()).hexdigest()[:8], 16)
    title = name or title_from_prompt(prompt) or f"Chroniques de {gen_name(rng)}"
    pclass = detect_class(prompt)

    biomes = [{
        "name": "Val du Depart", "color": "#7a8c5a", "props": "village",
        "center": [0, 0], "radius": 50, "flat": 0.95,
    }]
    positions = [(130, 70), (-140, 90), (120, -140), (-130, -130), (0, 170), (-20, -190)]
    for i, kw in enumerate(themes):
        t = THEME_KEYWORDS[kw]
        cx, cz = positions[i % len(positions)]
        biomes.append({
            "name": t["name"], "color": t["color"], "props": t["props"],
            "propColor": t.get("propColor"), "center": [cx, cz], "radius": 85, "flat": 0.5,
        })

    dg_angle = rng.uniform(0, 6.28)
    dungeon = {
        "name": f"Donjon de {gen_name(rng)}",
        "center": [int(200 * math.cos(dg_angle)), int(200 * math.sin(dg_angle))],
        "radius": 55, "color": "#3a3a4a", "gateLevel": 6, "floors": 3,
        "rooms": rng.choice([2, 3]),
        "miniboss": {
            "id": "miniboss", "name": f"Champion {gen_name(rng)}",
            "level": 7, "hp": 220, "attack": 15, "defense": 4,
            "xp": 250, "color": "#b06030", "aggro": 14,
            "loot": {"gold": [40, 80], "items": ["potion_soin", "essence_ombre"], "chance": 0.7},
        },
    }

    items = {
        "potion_soin": {"name": "Potion de soin", "type": "potion", "heal": 50, "value": 25},
        "potion_mana": {"name": "Éther bleu", "type": "potion", "heal": 0, "mp": 30, "value": 30},
        "epee_fer": {"name": "Épée de fer", "type": "weapon", "attack": 8, "value": 60},
        "epee_lune": {"name": "Lame de lune", "type": "weapon", "attack": 16, "value": 200},
        "armure_cuir": {"name": "Armure de cuir", "type": "armor", "defense": 5, "value": 50},
        "armure_garde": {"name": "Plate du garde", "type": "armor", "defense": 9, "value": 120},
        "cristaux": {"name": "Cristaux d'ambre", "type": "quest", "value": 5},
        "minerai_fer": {"name": "Minerai de fer", "type": "material", "value": 8},
        "essence_ombre": {"name": "Essence d'ombre", "type": "material", "value": 18},
        "epee_acier": {"name": "Épée d'acier", "type": "weapon", "attack": 12, "value": 150},
        "armure_plaques": {"name": "Armure de plaques", "type": "armor", "defense": 7, "value": 140},
        "potion_grande": {"name": "Potion majeure", "type": "potion", "heal": 90, "value": 60},
    }

    recipes = [
        {"id": "r_epee", "name": "Épée d'acier", "inputs": {"minerai_fer": 4}, "output": "epee_acier"},
        {"id": "r_armure", "name": "Armure de plaques", "inputs": {"minerai_fer": 6, "essence_ombre": 1}, "output": "armure_plaques"},
        {"id": "r_potion", "name": "Potion majeure", "inputs": {"essence_ombre": 2}, "output": "potion_grande"},
    ]

    enemies = []
    for i, kw in enumerate(themes):
        props = THEME_KEYWORDS[kw]["props"]
        preset = ENEMY_PRESETS.get(props, ENEMY_PRESETS["default"])
        lvl = 2 + i * 2
        archetype = "flying" if i == 1 and len(themes) > 1 else ("invoker" if i == 2 and len(themes) > 2 else None)
        enemies.append({
            "id": f"mob{i}", "name": preset["name_ranged"] if i == 1 and not archetype else preset["name"],
            "biome": THEME_KEYWORDS[kw]["name"],
            "level": lvl, "hp": 30 + lvl * 8, "attack": 5 + lvl * 2, "defense": lvl,
            "xp": 12 + lvl * 6, "color": preset["color"], "count": 8,
            "aggro": 20 if i == 1 else 12, "ranged": False,
            "archetype": archetype,
            "eliteChance": 0.12,
            "loot": {"gold": [2, 4 + lvl], "items": ["potion_soin", "minerai_fer"], "chance": 0.35},
        })

    if len(enemies) == 1:
        enemies[0]["archetype"] = "flying"
    if not any(e.get("archetype") == "invoker" for e in enemies):
        last = enemies[-1]
        lvl = last["level"] + 2
        enemies.append({
            "id": "invoker0", "name": "Invocateur " + gen_name(rng),
            "biome": last["biome"],
            "level": lvl, "hp": 40 + lvl * 9, "attack": 5 + lvl * 2, "defense": lvl,
            "xp": 14 + lvl * 6, "color": "#7a40a0", "count": 4,
            "aggro": 14, "ranged": False, "archetype": "invoker",
            "eliteChance": 0.12,
            "loot": {"gold": [3, 6 + lvl], "items": ["potion_mana", "essence_ombre"], "chance": 0.4},
        })

    elder, smith, scout = gen_name(rng), gen_name(rng), gen_name(rng)
    npc_color = ["#c0a060", "#80a0c0", "#a0c080"]
    npcs = [
        {
            "id": "elder", "name": f"Doyen {elder}", "position": [-6, -10], "color": npc_color[0], "role": "quest",
            "dialogue": [
                {"id": "start", "text": f"Bienvenue, voyageur. {title} souffre : des creatures ragent au-dela du val.\nPreuve-moi ta valeur.", "options": [{"text": "Comment aider ?", "next": "more"}, {"text": "Je repasserai.", "next": None}]},
                {"id": "more", "text": "Chasse les creatures de la region, puis affronte ce qui hante le donjon.\nLe forgeron t'equipera.", "options": [{"text": "J'y vais.", "next": None}]},
            ],
            "shop": [],
        },
        {
            "id": "smith", "name": f"Forgeron {smith}", "position": [10, -14], "color": npc_color[1], "role": "shop",
            "dialogue": [
                {"id": "start", "text": "Acier traite, prix honnetes !", "options": [{"text": "Montre-moi.", "action": "shop"}, {"text": "Plus tard.", "next": None}]},
            ],
            "shop": ["epee_fer", "armure_cuir", "potion_soin", "potion_mana"],
        },
        {
            "id": "scout", "name": f"Eclaireur {scout}", "position": [0, 14], "color": npc_color[2], "role": "quest",
            "dialogue": [
                {"id": "start", "text": "J'ai vu des cristaux briller dans les terres sauvages.\nRapporte-les-moi et je te recompenserai.", "options": [{"text": "Occupe-toi-en.", "next": None}]},
            ],
            "shop": [],
        },
    ]

    quests = [
        {"id": "q_kill", "name": "Nettoyer les terres", "giver": "elder", "type": "kill",
         "target": "mob0", "targetName": enemies[0]["name"], "count": 5,
         "rewardXp": 90, "rewardGold": 40, "rewardItem": "epee_fer", "next": "q_collect",
         "summary": f"Eliminez 5 {enemies[0]['name']}s.",
         "branches": {
             "prompt": "Le doyen vous laisse choisir votre approche :",
             "options": [
                 {"label": "La force : 6 creatures, recompense doublée",
                  "goal": {"target": "mob0", "count": 6}, "reward": {"gold": 80},
                  "text": "Vous choisissez la force brutale — le doyen approuve."},
                 {"label": "La finesse : 3 creatures, en silence",
                  "goal": {"target": "mob0", "count": 3}, "reward": {"gold": 25, "xp": 130},
                  "text": "Vous preferez la discretion — l'eclaireur vous salue."},
             ],
         }},
        {"id": "q_collect", "name": "Cristaux d'ambre", "giver": "scout", "type": "collect",
         "target": "cristaux", "count": 4, "rewardXp": 120, "rewardGold": 60,
         "rewardItem": "armure_cuir", "next": "q_talk",
         "summary": "Ramassez 4 cristaux d'ambre dans les terres sauvages."},
        {"id": "q_talk", "name": "Conseil de guerre", "giver": "elder", "type": "talk",
         "target": "smith", "rewardXp": 60, "rewardGold": 20, "next": "q_boss",
         "summary": "Consultez le forgeron sur la menace du donjon."},
        {"id": "q_boss", "name": "Le coeur des tenebres", "giver": "elder", "type": "kill",
         "target": "boss", "targetName": "Gardien", "count": 1,
         "rewardXp": 400, "rewardGold": 300, "rewardItem": "epee_lune",
         "summary": "Ouvrez la porte du donjon (niveau 6) et terrassez le Gardien."},
    ]

    boss_name = f"{gen_name(rng)} le Devorateur"
    companion = {
        "id": "comp", "name": f"Compagnon {gen_name(rng)}", "color": "#4a80c0",
        "attack": 8, "joinsAfterQuest": "q_kill",
    }
    return {
        "version": 1,
        "title": title,
        "tagline": prompt[:120],
        "seed": seed,
        "victory": "Le Gardien est tombe",
        "world": {
            "size": 460,
            "baseColor": "#4a6a38",
            "fog": {"color": "#a8bccd", "near": 70, "far": 400},
            "biomes": biomes,
            "dungeon": dungeon,
        },
        "startPosition": [0, 22],
        "player": {"class": pclass, "hp": 100, "mp": 40, "attack": 10, "defense": 3},
        "npcs": npcs,
        "enemies": enemies,
        "boss": {
            "id": "boss", "name": boss_name, "level": 8, "hp": 420, "attack": 20,
            "defense": 6, "xp": 600, "color": "#8040a0", "scale": 2.6, "drop": "epee_lune",
        },
        "quests": quests,
        "items": items,
        "recipes": recipes,
        "companion": companion,
        "skills": CLASS_SKILLS[pclass],
        "lore": [
            f"Autrefois prospere, {title} est tombe sous l'ombre du {boss_name}.",
            "Les anciens scellerent son donjon d'une porte runique.",
            "Seul un heros aguerri pourra la briser.",
        ],
    }


LLM_SYSTEM = """Tu es un game designer expert et un assistant chaleureux. A partir du prompt
utilisateur (souvent une demande en langage naturel, ex. "recree-moi Shangri-La Frontier"),
tu produis un JSON avec DEUX cles :

1. "message" : ta reponse conversationnelle en francais (2-4 phrases). Tu confirmes la demande
   avec enthousiasme, tu precises honnetement ce que tu fais : une replique la plus fidele
   possible de l'univers demande, adaptee en RPG solo complet (pas de MMO, pas de contenu sous
   droits), avec monde ouvert, quetes, donjons, boss et progression.
2. "spec" : la spec complete du jeu, structure exacte ci-dessous.

Reponds UNIQUEMENT avec le JSON, sans texte autour.
Structure de "spec" (respecte exactement les cles et types) :
{
  "version": 1, "title": str, "tagline": str, "seed": int, "victory": str,
  "world": {"size": 460, "baseColor": "#hex", "fog": {"color": "#hex", "near": 70, "far": 400},
    "biomes": [{"name": str, "color": "#hex", "props": "village|forest|snow|rock|lava|dead",
                "propColor": "#hex", "center": [x, z], "radius": int, "flat": 0..1}],
    "dungeon": {"name": str, "center": [x, z], "radius": int, "color": "#hex", "gateLevel": int,
    "floors": int (2-4 : nombre d'etages du donjon ; le boss se trouve au dernier etage, un
    miniboss plus fort garde chaque etage intermediaire),
    "rooms": int (1-4 : cloisons interieures par etage — 2-3 recommande ; cree des salles
    reliees par des portes, des pieges a pointes et des salles au tresor),
    "miniboss": {"id": "miniboss", "name": str, "level": int, "hp": int, "attack": int,
    "defense": int, "xp": int, "color": "#hex", "aggro": int,
    "loot": {"gold": [min, max], "items": [item_id...], "chance": 0..1}}}},
  "startPosition": [x, z],
  "player": {"class": "warrior|mage|ranger" (guerrier corps a corps ; mage : attaque de
    base = boule de feu a distance, +PM, régen PM rapide ; rodeur : attaque de base = fleche
    a distance rapide, +vitesse), "hp": 100, "mp": 40, "attack": 10, "defense": 3},
  "npcs": [{"id": str, "name": str, "position": [x, z], "color": "#hex", "role": "quest|shop|lore",
    "dialogue": [{"id": str, "text": str, "options": [{"text": str, "next": str|null, "action": "shop"?}]}],
    "shop": [item_id...]}],
  "enemies": [{"id": str, "name": str, "biome": biome_name, "level": int, "hp": int, "attack": int,
    "defense": int, "xp": int, "color": "#hex", "count": int, "aggro": int,
    "ranged"?: bool (attaque a distance avec projectiles, aggro 18-22),
    "archetype"?: "invoker" (invoque des serviteurs pendant le combat, orbite violette
    au-dessus de la tete) | "flying" (vole et plane au-dessus du sol avec des ailes,
    tire a distance, plus rapide),
    "eliteChance"?: float (default 0.12),
    "loot": {"gold": [min, max], "items": [item_id...], "chance": 0..1}}],
  "boss": {"id": "boss", "name": str, "level": int, "hp": int, "attack": int, "defense": int,
    "xp": int, "color": "#hex", "scale": float, "drop": item_id},
  "quests": [{"id": str, "name": str, "giver": npc_id, "type": "kill|collect|talk",
    "target": str, "targetName": str?, "count": int, "rewardXp": int, "rewardGold": int,
    "rewardItem": item_id?, "next": quest_id?, "summary": str,
    "branches"?: {"prompt": str (question posee au joueur au moment d'accepter),
      "options": [2-3 options {"label": str, "goal": {"target": str, "count": int},
      "reward": {"gold"?: int, "xp"?: int}, "text": str (consequence annoncee)}]}
    — les branches creent un vrai choix du joueur avec des objectifs et recompenses
    differents ; ses choix sont rappelles sur l'ecran de victoire ;
    INCLUDES AU MOINS UNE quete avec branches (au moins une des 3-4 quetes),}],
  "items": {id: {"name": str, "type": "weapon|armor|potion|quest|key|material", "attack"?: int,
    "defense"?: int, "heal"?: int, "mp"?: int, "value": int}},
  "recipes": [{"id": str, "name": str, "inputs": {item_id: quantite}, "output": item_id}],
  2-4 recettes d'artisanat : au moins une arme, une armure et une potion, fabriquees a partir
  de materiaux (type "material") drops par les ennemis et miniboss ;
  "companion": {"id": str, "name": str, "color": "#hex", "attack": int,
  "joinsAfterQuest"?: quest_id} optionnel : un allie qui suit le joueur et combat a ses cotes ;
  "skills": [{"id": str, "name": str, "desc": str, "mp": int,
    "damage"?: int, "radius"?: int (si damage), "heal"?: int (competence de soin),
    "color": "#hex", "maxRank": 1-4, "level": int (niveau de deblocage),
    "class"?: "warrior|mage|ranger" (competence reservee a une classe)}],
  au moins 3 competences coherentes avec player.class (un AoE basique niveau 1,
  un soin, une grosse zone niveau 4), chacune taggee class = player.class ;
  "lore": [str, str, str]
}
Contraintes : monde 400-500 unites ; village pres de [0,0] et startPosition a proximite ;
3-4 quetes chainees (next) dont une finale sur le boss ; gateLevel 5-7 coherente avec la
difficulte ; au moins une boutique ; 2-3 biomes thematiques lies au prompt ; IDs en anglais
simple, textes en francais ; les ennemis doivent dropper les materiaux necessaires aux
recettes (ajoute-les a leurs loot.items)."""

CLARIFY_SYSTEM = """Tu es un game designer qui veut comprendre exactement ce que le joueur attend.
A partir de sa demande, pose 3 questions courtes EN FRANCAIS pour cerner sa vision
(ambiance, difficulte, style de monde, contenu prioritaire, univers aimes...).
Repond UNIQUEMENT en JSON :
{"questions": [{"id": str court, "question": str, "options": [str, str, str, str?]}]}
3 questions, chacune avec 3 ou 4 options courtes (3-6 mots) et concrettes.
Les options doivent etre adaptees AU PROMPT du joueur (pas des questions generiques).
Si le prompt est deja tres precis, pose quand meme 3 questions utiles pour affiner."""


def clarify(prompt: str) -> list:
    """Retourne une liste de questions de clarification (IA si dispo, sinon regles)."""
    if has_llm():
        data = call_llm(CLARIFY_SYSTEM, f"Demande du joueur : {prompt}", temperature=0.6)
        qs = (data or {}).get("questions")
        if isinstance(qs, list) and qs:
            out = []
            for q in qs[:3]:
                if isinstance(q, dict) and q.get("question") and q.get("options"):
                    out.append({
                        "id": str(q.get("id") or f"q{len(out)}")[:24],
                        "question": str(q["question"])[:220],
                        "options": [str(o)[:60] for o in q["options"][:4]],
                    })
            if out:
                return out
    return [
        {"id": "ambiance", "question": "Quelle ambiance te ferait vibrer ?",
         "options": ["Heroique et lumineuse", "Sombre et dangereuse", "Mystique et onirique", "Epique et grandiose"]},
        {"id": "difficulte", "question": "Quel niveau de defi ?",
         "options": ["Decouverte tranquille", "Equilibre classique", "Dur comme SAO"]},
        {"id": "priorite", "question": "Qu'est-ce qui compte le plus ?",
         "options": ["Exploration du monde", "Combats et boss", "Histoire et quetes", "Equipe et compagnons"]},
    ]


REVISE_SYSTEM = """Tu es un game designer senior. On te donne la spec JSON complete d'un RPG
solo existant, plus une demande de modification du joueur.
Applique UNIQUEMENT les changements demandes : garde tout le reste identique
(ids, structure, valeurs non concernees) et respecte strictement le contrat de format.
Tu peux ajouter/supprimer/modifier biomes, quetes, ennemis, boss, objets, recettes,
competences, PNJ, lore, compagnon — selon la demande.
Repond UNIQUEMENT en JSON :
{"spec": {<spec complete modifiee>}, "message": "explication en francais de tes changements"}
Le message doit etre chaleureux et precis (2-4 phrases)."""


def revise_with_message(spec: dict, instruction: str) -> tuple[dict, str] | None:
    """Applique une modification IA a une spec existante. None si IA indisponible."""
    if not has_llm():
        return None
    user = ("Spec actuelle du jeu :\n" + json.dumps(spec, ensure_ascii=False)
            + "\n\nDemande de modification du joueur : " + instruction)
    data = call_llm(REVISE_SYSTEM, user)
    if isinstance(data, dict) and isinstance(data.get("spec"), dict):
        new_spec = validate(data["spec"])
        return new_spec, data.get("message") or "Modifications appliquees."
    return None


def build_fallback_message(prompt: str, title: str) -> str:
    subject = extract_subject(prompt)
    if len(subject) < 3:
        subject = title
    return (f"Aucun souci ! Voici une réplique la plus fidèle possible de « {subject} », "
            "adaptée en RPG solo complet — pas de MMO, mais un monde ouvert à explorer, "
            "des quêtes, des donjons, un boss final et une vraie progression.")


def generate_with_message(prompt: str, name: str | None = None,
                          answers: dict | None = None) -> tuple[dict, str]:
    spec = None
    message = None
    if has_llm():
        print("[llm] generation via Mistral...")
        user = f"Demande du joueur : {prompt}"
        if name:
            user += f"\nTitre impose : {name}"
        if answers:
            precisions = "\n".join(f"- {k} : {v}" for k, v in answers.items() if v)
            if precisions:
                user += "\nPrecisions du joueur (a respecter dans le monde, les quetes et le ton) :\n" + precisions
        data = call_llm(LLM_SYSTEM, user)
        if isinstance(data, dict) and isinstance(data.get("spec"), dict):
            spec = data["spec"]
            message = data.get("message")
    if spec is None:
        print("[llm] generation locale (fallback deterministe).")
        spec = build_fallback_spec(prompt, name)
    spec = validate(spec)
    if not message:
        message = build_fallback_message(prompt, spec["title"])
    return spec, message


def generate(prompt: str, name: str | None = None, answers: dict | None = None) -> dict:
    spec, _ = generate_with_message(prompt, name, answers)
    return spec


def validate(spec: dict) -> dict:
    assert spec.get("title"), "titre manquant"
    w = spec["world"]
    assert w.get("biomes"), "biomes manquants"
    if not any(b.get("props") == "village" for b in w["biomes"]):
        w["biomes"].insert(0, {"name": "Village", "color": "#7a8c5a", "props": "village",
                               "center": [0, 0], "radius": 50, "flat": 0.95})
    spec.setdefault("startPosition", [0, 22])
    spec.setdefault("quests", [])
    spec.setdefault("recipes", [])
    spec.setdefault("items", {})
    spec.setdefault("npcs", [])
    spec.setdefault("enemies", [])
    spec.setdefault("skills", [])
    spec.setdefault("lore", [])
    spec.setdefault("version", 1)
    spec.setdefault("player", {})
    cls = spec["player"].setdefault("class", "warrior")
    if cls not in ("warrior", "mage", "ranger"):
        spec["player"]["class"] = "warrior"
    dg = w.get("dungeon")
    if isinstance(dg, dict):
        rooms = dg.get("rooms") or 1
        try:
            dg["rooms"] = max(1, min(4, int(rooms)))
        except (TypeError, ValueError):
            dg["rooms"] = 1
    for e in spec["enemies"]:
        if e.get("archetype") not in ("invoker", "flying", None):
            e["archetype"] = None
    for q in spec["quests"]:
        q.setdefault("count", 1)
        q.setdefault("rewardXp", 50)
        q.setdefault("rewardGold", 20)
        br = q.get("branches")
        if br:
            opts = br.get("options") if isinstance(br, dict) else None
            if not opts or not isinstance(opts, list) or len(opts) < 2:
                q.pop("branches", None)
    return spec


def main() -> None:
    ap = argparse.ArgumentParser(description="Genere une spec de RPG depuis un prompt.")
    ap.add_argument("prompt")
    ap.add_argument("--name", default=None, help="Titre du jeu")
    ap.add_argument("--out", default=None, help="Chemin de sortie")
    args = ap.parse_args()

    spec, message = generate_with_message(args.prompt, args.name)
    print("IA :", message)
    slug = slugify(args.name or spec["title"])
    SPECS.mkdir(exist_ok=True)
    out = pathlib.Path(args.out) if args.out else SPECS / f"{slug}.json"
    out.write_text(json.dumps(spec, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Spec ecrite : {out}")
    print(f"Builder : python3 ai/build.py {out}")


if __name__ == "__main__":
    main()
