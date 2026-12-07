# Schéma de spec (spec.json)

Document de référence du contrat entre le générateur IA (`ai/generate.py`) et le
moteur (`engine/engine.js`).

## Racine

| Champ | Type | Description |
|---|---|---|
| `version` | int | Version du schéma |
| `title` | str | Titre du jeu (sert aussi de clé de sauvegarde) |
| `tagline` | str | Sous-titre affiché sur l'écran titre |
| `seed` | int | Graine du bruit procédural (terrain, placement) |
| `victory` | str | Message affiché à la mort du boss |
| `lore` | [str] | Lignes de lore affichées au démarrage |

### Textures PBR (générées au build, pas dans la spec)

Le build produit `dist/<slug>/textures/` : `ground_albedo.png`,
`ground_normal.png`, `ground_rough.png`, `rock_*.png` (512x512 tuilables) et
`manifest.json` (`{size, ai, ground:{style, repeat, albedo, normal, rough},
rock:{...}}`). Le style du sol est déduit du thème (8 styles : grass, forest,
rock, sand, snow, ice, volcanic, swamp). Le moteur charge ces textures au
démarrage et retombe sur ses textures canvas si le dossier est absent.
Options IA (facultatives) : `ARKFORGE_SD_URL` (Stable Diffusion local) ou
`ARKFORGE_AI_TEXTURES=1` (Pollinations, sans clé) — fallback procédural
automatique.

## world

- `size` : taille du monde en unités (400–500 recommandé)
- `baseColor` : couleur de sol par défaut
- `fog` : `{color, near, far}`
- `biomes[]` : `{name, color, props, propColor?, center:[x,z], radius, flat}`
  - `props` ∈ `village | forest | snow | rock | lava | dead`
  - `flat` ∈ [0,1] : aplanit le terrain (village ≈ 0.95)
  - un biome `village` est requis près de `[0,0]`
- `dungeon` : `{name, center:[x,z], radius, color, gateLevel, floors?, rooms?, miniboss?}` —
  porte scellée jusqu'au `gateLevel`. À l'ouverture : trois salles en colonnades, trois
  coffres (butin aléatoire).
  - `floors` (défaut 1) : nombre d'étages. Chaque interaction avec la porte ouverte
    fait monter d'un étage ; un miniboss (`miniboss`, stats ×1.35^(étage-2) et +2
    niveaux par étage) et 2 coffres temporaires apparaissent à chaque étage
    intermédiaire, et il faut le vaincre pour monter. Le boss final attend au
    dernier étage. La mort ramène au village et redémarre au premier étage.
  - `rooms` (défaut 1, max 4) : cloisons intérieures en pierre qui découpent chaque
    étage en salles reliées par des portes ; ajoute des pièges à pointes
    (dégâts de zone au pas) et 1-2 coffres de salle au trésor.

## Entités

- `startPosition` : `[x, z]` du joueur (village)
- `npcs[]` : `{id, name, position, color, role, dialogue[], shop[]}`
  - `dialogue[]` : nœuds `{id, text, options:[{text, next|null, action?}]}`
  - ids spéciaux utilisés par le moteur : `start`, `quest`, `turnin`
- `enemies[]` : `{id, name, biome, level, hp, attack, defense, xp, color, count, aggro,
  loot, ranged?, archetype?, eliteChance?}`
  - `ranged: true` : attaque à distance (projectiles esquivables, portée 22, aggro élargi)
  - `archetype` :
    - `"flying"` : vole et plane (≈2,5 m au-dessus du sol) avec des ailes battantes,
      plus rapide (+25 %), tire des projectiles à distance
    - `"invoker"` : orbite violette au-dessus de la tête ; toutes les 9 s invoque
      2 serviteurs (16 % de ses PV, 50 % de son ATQ, récompense réduite), max 4 vivants
  - `eliteChance` : probabilité qu'une instance devienne Élite (×2.2 PV, ×1.4 ATQ,
    ×2 XP, ×2 or, plus grande et plus claire) — défaut 0.12
- `boss` : `{id: "boss", name, level, hp, attack, defense, xp, color, scale, drop}`
- `companion?` : `{id, name, color, attack, joinsAfterQuest?}` — allié qui suit le
  joueur, attaque automatiquement les ennemis à moins de 9 m (toutes les 1,4 s).
  Sans `joinsAfterQuest`, il est présent dès le début ; sinon il rejoint à la
  complétion de la quête indiquée.

## Quêtes

`{id, name, giver, type, target, targetName?, count, rewardXp, rewardGold,
rewardItem?, next?, summary, branches?}`

- `type` ∈ `kill | collect | talk | reach`
- `next` : id de quête débloquée à la complétion (chaînage)
- Les quêtes `talk` se valident en parlant au PNJ `target`.
- `branches` : `{prompt, options:[{label, goal:{target, count}, reward:{gold?, xp?},
  text}]}` (2-3 options) — au moment d'accepter, le joueur choisit une voie :
  objectif et récompenses diffèrent selon le choix, et le texte de conséquence est
  affiché. Les choix faits sont rappelés sur l'écran de victoire.

## Joueur

- `player.class` ∈ `warrior | mage | ranger` (défaut `warrior`) :
  - `warrior` : +25 PV max, +2 ATQ, attaque au corps à corps (épée)
  - `mage` : +35 PM max, régen PM rapide, attaque de base = boule de feu à
    distance (×0.9 ATQ), bâton
  - `ranger` : +5 PV, +10 PM, +1 ATQ, déplacement +15 %, attaque de base =
    flèche à distance rapide (×0.8 ATQ), arc
- `skills[]` acceptent `class` : la compétence n'est visible/achetable que par
  cette classe (écran touche K).

## items

Dictionnaire `id → {name, type, attack?, defense?, heal?, mp?, value}`.
`type` ∈ `weapon | armor | potion | quest | key | material`.

## recipes

`[{id, name, inputs: {item_id: quantité}, output}]` — artisanat (écran touche C).
Les `inputs` (matériaux, type `material`) sont consommés de l'inventaire, l'`output`
est ajouté. Prévoir les matériaux dans les `loot.items` des ennemis/miniboss.

## skills

`{id, name, desc, mp, damage?|heal?, radius?, color, maxRank, level}`

- Le joueur gagne 1 point de compétence par niveau (écran touche K)
- Chaque rang augmente la puissance : dégâts +45 %/rang (zone +1), soin +50 %/rang
- `level` : niveau de déblocage ; `maxRank` : rangs investissables (1–4)
- La compétence active (choisie dans l'écran K) se lance avec F
