# ArkForge

Générateur IA de RPG complets : un prompt → un jeu 3D jouable, téléchargeable et partageable.

## Vision

L'utilisateur décrit son jeu en une phrase (« un RPG de fantasy avec une forêt maudite,
un donjon de glace et un roi-liche final »). ArkForge :

1. **Génère** le contenu du jeu via IA : monde (biomes, zones, donjons), quêtes,
   PNJ, arbres de dialogue, ennemis, boss, objets, compétences, économie, lore.
2. **Assemble** tout dans un moteur RPG 3D temps réel (Three.js) — le moteur est
   générique, le contenu vient de la spec générée.
3. **Exporte** un jeu 100 % autonome (HTML5) : jouable dans le navigateur,
   téléchargeable en ZIP, partageable par lien.

## Structure

```
arkforge/
├── engine/          # Moteur RPG générique (Three.js, WebGL)
│   ├── index.html   # Point d'entrée du jeu buildé
│   ├── engine.js    # Runtime : monde, combat, quêtes, dialogues, progression
│   └── ui.css       # HUD, dialogues, inventaire
├── ai/              # Orchestrateur IA
│   ├── llm.py       # Client LLM (Mistral) avec fallback déterministe hors-ligne
│   ├── generate.py  # Prompt utilisateur → spec de jeu JSON complète
│   └── build.py     # Assemblage : spec + moteur → jeu jouable dans dist/
├── specs/           # Specs de jeux générées
└── docs/            # Schéma de spec, roadmap
```

## Utilisation

### Studio web (recommandé)

```bash
python3 ai/studio.py
# → http://127.0.0.1:8123
```

Interface locale : parlez naturellement (« recrée-moi Shangri-La Frontier »),
l'IA répond puis génère le jeu — cliquez **Créer**, puis **Jouer** ou
**Télécharger le ZIP**. Liste des jeux déjà générés incluse.

### Ligne de commande

```bash
# Générer un jeu depuis un prompt (utilise Mistral si une clé est fournie, sinon fallback local)
python3 ai/generate.py "Un RPG médiéval-fantasy avec une forêt interdite et un donjon de dragon" --name "Royaume de Cendres"

# Builder le jeu jouable
python3 ai/build.py specs/royaume_de_cendres.json

# Jouer
cd dist/royaume_de_cendres && python3 -m http.server 8080
# → http://localhost:8080
```

### Le questionnaire de compréhension

Avant de générer, l'IA analyse votre demande et pose 3 questions à choix
(ambiance, difficulté, priorités — adaptées à votre prompt). Vos réponses sont
injectées dans la génération pour un résultat fidèle à votre vision. Vous pouvez
tout passer (« Passer, lancez direct ») : le fallback local propose aussi ses
questions si l'IA en ligne est indisponible.

### Brancher l'IA (Mistral, Groq ou Google — gratuit possible)

Sans clé, un générateur local par règles produit déjà des jeux complets.
Pour que l'IA rédige elle-même les mondes (et réponde en français dans le
Studio), mettez une clé dans un fichier `.env` à la racine :

```
MISTRAL_API_KEY=votre-cle        # https://console.mistral.ai
GROQ_API_KEY=votre-cle           # https://console.groq.com/keys (gratuit)
GOOGLE_API_KEY=votre-cle         # https://aistudio.google.com/apikey (gratuit)
```

Le fournisseur, l'endpoint et le modèle par défaut sont détectés
automatiquement selon la clé présente (priorité Mistral > Groq > Google).
Le modèle est surchargeable via `ARKFORGE_MODEL` et l'endpoint via
`ARKFORGE_API_URL` (tout endpoint compatible OpenAI fonctionne). Le Studio
affiche « IA activée » dès qu'une clé est détectée, et retombe silencieusement
sur le mode local en cas d'erreur réseau (nouvelles tentatives automatiques
en cas de limite de débit, avec respect du délai demandé par le fournisseur).

### IA 100 % locale et gratuite avec Ollama (sans aucune clé, sans internet)

Vous ne voulez ni clé ni compte ? Installez [Ollama](https://ollama.com), puis :

```
ollama pull llama3.2
```

Relancez le Studio : ArkForge détecte Ollama tout seul (port 11434) et l'IA
fonctionne exactement comme avec une clé en ligne — messages en français,
questionnaire, création ET modification de jeux — sans internet, sans limite
de quota, sans rien envoyer à l'extérieur. Modèle au choix :

```
OLLAMA_MODEL=qwen2.5:7b python3 ai/studio.py
```

(Des modèles plus gros = des jeux plus riches, mais plus lents à générer.)

### Galerie

Tous les jeux créés apparaissent dans une galerie en grille (titre, biomes,
quêtes, ennemis, boss, compétences), avec Jouer / Télécharger / « Demander à
l'IA » directement sur chaque carte.

### Demander à l'IA (modification d'un jeu existant)

Chaque jeu du Studio (nouveau ou déjà créé) a un champ « Demander à l'IA » :
écrivez une modification en français (« ajoute un volcan actif au nord du
monde », « rend le monde plus sombre », « ajoute un dragon de glace comme boss
final ») et l'IA réécrit la spec du jeu en gardant tout le reste intact, puis
le Studio reconstruit automatiquement le jeu et son ZIP. Nécessite l'IA en
ligne (le mode local ne sait pas modifier un jeu existant).

### Textures PBR (sol + roche, generees au build)

Chaque jeu construit recoit un vrai jeu de **textures PBR tuilables 512x512**
(albedo + normal map + roughness) appliquees au terrain et aux murs de donjon :

- Le style du sol est **deduit automatiquement du theme** du jeu : herbe,
  foret, roche, sable (dunes), neige, glace, **volcanique** (fissures de
  braises), marais (flaques) — 8 styles, bruit de Perlin tuilable, masque
  flou (unsharp) pour la nettete.
- **100 % hors-ligne** : generation procedurale en Python pur (stdlib),
  aucune cle, aucune connexion requise, deterministe (meme spec = memes
  textures). Environ 25 s par jeu au build.
- **Option IA (gratuite)** : pour une albedo generee par IA, definissez
  `ARKFORGE_AI_TEXTURES=1` (API gratuite Pollinations, sans cle) ou
  `ARKFORGE_SD_URL=http://127.0.0.1:7860` (votre Stable Diffusion local,
  illimite sur votre carte graphique). Si l'IA est indisponible, la texture
  procedurale est conservee automatiquement — le build ne casse jamais.
- Les couleurs de biomes (vertex colors) se melangent a la texture : chaque
  biome garde son identite tout en gagnant le detail PBR.

## Ce que le moteur couvre (MVP)

- Monde 3D procédural (terrain, biomes, forêts, donjons) piloté par la spec
- Combat temps réel (attaque, esquive, ennemis avec IA d'aggro, loot)
- Système de quêtes (tuer / ramasser / parler, chaînes de quêtes)
- PNJ avec dialogues arborescents
- Progression : XP, niveaux, statistiques, équipement, inventaire
- Donjons à étages (à la SAO) : porte scellée, miniboss gardien par étage avec
  difficulté croissante, coffres, boss final au dernier étage
- Donjons immersifs : disque de runes gravé en rotation au sol, mur d'enceinte
  en pierre avec brèche, piliers ruinés/inclinés portant des torches flambantes
  (lumières vacillantes), obélisques aux bandes violette lumineuses, poussière
  magique en suspension, halo violet au centre
- Artisanat (écran C) : matériaux lâchés par les ennemis, recettes arme/armure/potion
- Compagnon : allié qui suit le joueur et combat à ses côtés
- Ennemis élites (variants renforcés) et ennemis à distance (projectiles esquivables)
- Archétypes d'ennemis : **invocateurs** (orbite violette, invoquent des
  serviteurs en plein combat) et **volants** (ailes battantes, planent à 2,5 m,
  tirent à distance, plus rapides)
- Donjons multi-salles : cloisons de pierre découpant chaque étage en salles
  reliées par des portes, **pièges à pointes** au sol et salles au trésor
- **3 classes de personnage** : guerrier (corps à corps, +PV), mage (boules de
  feu à distance, +PM, régen rapide, bâton), rôdeur (flèches rapides, +vitesse,
  arc) — avec arbres de compétences propres à chaque classe (écran K)
- **Quêtes à choix** : certains PNJ proposent plusieurs voies (objectifs et
  récompenses différents) ; vos choix sont rappelés sur l'écran de victoire
- Arbre de compétences : points par niveau, rangs, compétence active (écran K)
- Boss de fin de donjon avec porte scellée
- Rendu « à fond » : ciel atmosphérique physique (diffusion Rayleigh/Mie,
  disque solaire) + éclairage d'environnement global (PMREM) qui réfléchit sur
  tous les matériaux, bloom (UnrealBloom), tone mapping ACES, ombres douces
  4096² temps réel (soleil + lanternes + braseros), matériaux PBR avec relief,
  eau réfléchissante PBR, anti-aliasing SMAA, étalonnage cinéma (grain de film,
  aberration chromatique légère, vignette)
- Cycle jour/nuit complet (journée de 8 minutes) : soleil qui traverse le ciel,
  aube et crépuscule dorés, nuit étoilée (900 étoiles), brouillard et ambiance
  qui se transforment, lanternes et fenêtres qui reprennent le relais la nuit
- Météo dynamique : ciel dégagé, couvert, pluie (2 600 gouttes suivant la
  caméra) et orage avec éclairs qui illuminent la scène + tonnerre procédural —
  la météo évolue toute seule au fil du jeu (brouillard, ciel et visibilité
  s'adaptent)
- Manette compatible : sticks pour se déplacer/regarder, boutons pour attaquer,
  interagir, lancer la compétence et ouvrir l'inventaire
- Impact des coups : hit-stop (micro-ralenti) sur les compétences, screen-shake
  amorti sur chaque impact
- Vrai miroir d'eau (Reflector) sous la couche de vagues animées, rayons de
  lumière volumétriques (torches du donjon, rais de soleil dans les forêts),
  15 000 particules d'ambiance animées 100 % GPU (shader, coût CPU nul),
  relief du terrain par normal map procédurale
- Qualité adaptative : si le PC décroche (< 26 fps), le moteur baisse tout seul
  ombres/résolution/post-processing et l'annonce dans le chat — rien à régler
- Vivant : prairies d'herbes instanciées, nuages dérivants, fumée de cheminées,
  fenêtres éclairées, particules d'ambiance (neige / braises)
- Personnages détaillés : épaulettes, ceintures, armes distinctes (épée, hache
  de boss, bâton lumineux pour les lanceurs), capes animées, animation de
  frappe des ennemis
- Personnages articulés (bras/jambes animés à la marche, swing d'épée à
  l'attaque, yeux luisants + couronne pour les boss)
- Eau animée (vagues + reflets spéculaires), terrain texturé, arbres et rochers
  variés, particules d'ambiance (neige / braises selon le biome)
- Effets de jeu : flash lumineux sur chaque coup, anneaux d'impact, lumières
  vacillantes
- Audio procédural (musique d'ambiance + SFX, WebAudio)
- Sauvegarde/chargement (localStorage)
- HUD complet : vie, mana, XP, journal de quêtes, minimap enrichie (PNJ or,
  ennemis rouge/poursuite, boss pulsant, objets à ramasser, village, direction
  du joueur)

## Publier sur internet (gratuit)

### Jeux en ligne (GitHub Pages)

Les jeux builds sont des dossiers statiques : `dist/<slug>/`. Ce depot inclut
la galerie `index.html` a la racine qui liste tous les jeux. Une fois GitHub
Pages active sur la branche principale (racine), la galerie et les jeux sont
accessibles publiquement :

```
https://<utilisateur>.github.io/<depot>/            <- galerie
https://<utilisateur>.github.io/<depot>/dist/<slug>/ <- un jeu
```

### Studio en ligne (Render, plan gratuit)

Le depot contient `render.yaml` (blueprint) et un `Procfile`. Sur Render :
**New + > Blueprint > connecter le depot** — le service demarre
`python3 ai/studio.py` avec `HOST=0.0.0.0` et le `PORT` fourni par la
plateforme. Ajoutez votre cle IA dans **Environment variables**
(`GROQ_API_KEY`, etc.) — jamais dans le code. Sans cle, le Studio fonctionne
en mode local.

En local, le Studio reste toujours sur `127.0.0.1:8123` (surcharge possible
via `HOST`/`PORT`).

## Roadmap

Voir `docs/ROADMAP.md`.
