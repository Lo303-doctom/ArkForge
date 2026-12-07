# Roadmap ArkForge

## MVP (fait)

- Moteur RPG 3D générique (Three.js) : monde procédural, combat, quêtes,
  dialogues arborescents, inventaire/équipement, XP/niveaux, compétences,
  boss + porte scellée, boutique, sauvegarde locale, audio procédural, HUD/minimap.
- Orchestrateur IA : prompt → spec JSON complète (Mistral API ou fallback local).
- Build : dossier statique jouable + ZIP partageable.
- Graphismes avancés : ciel atmosphérique physique + éclairage d'environnement
  PMREM ciblé (terrain/eau), bloom, ACES, ombres douces 4096², miroir d'eau
  Reflector + vagues PBR, SMAA, étalonnage cinéma (grain + aberration
  chromatique), rayons volumétriques (torches, rais de soleil), 15 000 particules
  GPU, normal map de terrain, hit-stop, screen-shake, qualité adaptative auto.
- Compréhension client : questionnaire IA de 3 questions à choix avant génération
  (fallback local), réponses injectées dans la génération.
- Contenu : donjons à étages (miniboss par étage, difficulté croissante),
  artisanat (matériaux + recettes), compagnon combattant, élites, ennemis à distance.
- Archétypes d'ennemis : invocateurs (serviteurs en combat) et volants (ailes,
  projectiles, rapidité).
- Donjons multi-salles : cloisons, portes, pièges à pointes, salles au trésor.
- Classes : guerrier / mage (boules de feu) / rôdeur (flèches, rapide), stats et
  arbres de compétences distincts par classe.
- Quêtes à choix : branches avec objectifs/récompenses différents, conséquences
  rappelées sur l'écran de victoire.
- Galerie du Studio : grille de cartes pour tous les jeux (jouer / ZIP / révision IA).
- Donjons immersifs : disque de runes en rotation, mur d'enceinte avec brèche,
  piliers ruinés + torches vivantes, obélisques lumineuses, poussière magique.
- Studio conversationnel : prompt → réponse de l'IA en français → fiche → jouer/ZIP.
- Cycle jour/nuit complet (8 min/jour) : soleil animé, aube/crépuscule dorés,
  nuit étoilée (900 étoiles), fog et ambiance dynamiques.
- Météo vivante : dégagé / couvert / pluie (2 600 gouttes) / orage avec éclairs
  + tonnerre, transitions automatiques, brouillard et ciel adaptés.
- Manette : sticks + boutons (attaque, interaction, compétence, inventaire).
- Modification par l'IA : champ « Demander à l'IA » sur chaque jeu du Studio →
  l'IA réécrit la spec existante, rebuild + ZIP automatiques.
- Multi-fournisseurs : Mistral > Groq > Google > Ollama (IA locale gratuite
  sans clé ni internet), détection automatique, retries sur limite de débit
  (respect du délai demandé), fallback local silencieux.

## Phase 2 — Profondeur de contenu

- Donjons multi-salles générés (couloirs, pièges, coffres, miniboss)
- More enemy archetypes : invocateurs, volants, boss intermédiaires
- Arbre de compétences, classes de personnage
- Économie plus riche (vente, enchères, réparation)
- Narration : arcs de quêtes longs, choix avec conséquences, compagnons avec
  personnalité et dialogue propre
- Musique et ambiances par biome (banques CC0 + génération)

## Phase 3 — Plateforme

- Interface web : éditeur de prompt, prévisualisation, retouche de la spec
- Comptes utilisateurs, bibliothèque de jeux, liens de partage publics
- Import d'assets : GLTF, textures, audio (CC0 indexés + upload utilisateur)
- ✅ Textures PBR par build : 8 styles procéduraux hors-ligne (albedo + normal
  + roughness, tuilables 512x512) + option IA gratuite (Pollinations sans clé)
  ou Stable Diffusion local (`ARKFORGE_SD_URL`)
- Export desktop (Electron / Tauri)

## Phase 4 — Ambition SAO (solo)

- Villes habitées avec routines PNJ, factions, réputation
- Système de floors monde entier : monde qui s'étend progressivement, comme Aincrad
  (les donjons ont déjà leurs étages, reste le monde extérieur)
- Monde persistant local (sauvegardes riches, saisonnalités)
- Donjons proceduraux infinis avec mise à l'échelle de difficulté
- IA de PNJ contextuelle (mémoire du joueur, dialogues dynamiques LLM)
