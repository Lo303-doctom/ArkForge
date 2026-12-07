"""Assemblage : spec + moteur -> jeu jouable autonome dans dist/<slug>/.

Le jeu produit est un dossier statique (index.html + engine.js + ui.css +
spec.json) servable par n'importe quel serveur HTTP, zippable et partageable.
"""
import argparse
import json
import pathlib
import shutil
import sys
import zipfile

ROOT = pathlib.Path(__file__).parent.parent
ENGINE = ROOT / "engine"
DIST = ROOT / "dist"
sys.path.insert(0, str(pathlib.Path(__file__).parent))


def build(spec_path: pathlib.Path, zip_output: bool = True) -> pathlib.Path:
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    slug = spec_path.stem
    out = DIST / slug
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    for fname in ("index.html", "engine.js", "ui.css"):
        shutil.copy2(ENGINE / fname, out / fname)
    shutil.copy2(spec_path, out / "spec.json")

    try:
        import textures
        textures.generate(out, spec)
    except Exception as exc:
        print(f"[textures] generation echouee ({exc}), jeu sans textures PBR.")

    (out / "README.txt").write_text(
        f"{spec['title']}\n"
        f"{'=' * len(spec['title'])}\n\n"
        "Jeu genere par ArkForge.\n\n"
        "Pour jouer : servez ce dossier avec n'importe quel serveur HTTP, ex. :\n"
        "  python3 -m http.server 8080\n"
        "puis ouvrez http://localhost:8080\n\n"
        "Controles : ZQSD/WASD deplacer · souris camera · clic attaquer ·\n"
        "F competence · E interagir · I inventaire · J quetes · M son\n",
        encoding="utf-8",
    )

    if zip_output:
        zip_path = DIST / f"{slug}.zip"
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for f in out.rglob("*"):
                zf.write(f, f.relative_to(out))
        print(f"ZIP : {zip_path}")

    print(f"Jeu construit : {out}")
    print(f"Jouer : cd {out} && python3 -m http.server 8080")
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description="Construit un jeu jouable depuis une spec.")
    ap.add_argument("spec", type=pathlib.Path)
    ap.add_argument("--no-zip", action="store_true")
    args = ap.parse_args()
    build(args.spec, zip_output=not args.no_zip)


if __name__ == "__main__":
    main()
