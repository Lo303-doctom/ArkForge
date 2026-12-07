"""Studio local ArkForge : interface web de creation de jeux.

Serveur 100 % local, lie a 127.0.0.1 uniquement :
  GET  /                   page de creation (studio.html)
  GET  /api/status         etat (IA Mistral activee ?)
  GET  /api/games          liste des jeux deja generes
  POST /api/clarify        {"prompt": str} -> questions de clarification (3 max)
  POST /api/generate       {"prompt": str, "name"?: str, "answers"?: {id: choix}}
                           -> genere + construit un jeu
  POST /api/revise         {"slug": str, "prompt": str} -> modifie un jeu existant via l'IA
  GET  /play/<slug>/...    jeu jouable (dossier dist/<slug>/)
  GET  /download/<slug>.zip archive partageable
"""
import json
import os
import pathlib
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).parent.parent
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import build as build_mod  # noqa: E402
from generate import clarify, generate_with_message, revise_with_message, slugify  # noqa: E402
from llm import has_llm  # noqa: E402

SPECS = ROOT / "specs"
DIST = ROOT / "dist"
# Hebergement (ex. Render/Railway) : HOST=0.0.0.0 et PORT fournis par la plateforme.
# Par defaut, le Studio reste 100 % local : 127.0.0.1:8123.
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8123"))

TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".zip": "application/zip",
}


def spec_summary(spec: dict, slug: str) -> dict:
    return {
        "slug": slug,
        "title": spec["title"],
        "tagline": spec.get("tagline", ""),
        "biomes": [b["name"] for b in spec["world"]["biomes"]],
        "nbQuests": len(spec.get("quests", [])),
        "nbEnemies": sum(e.get("count", 5) for e in spec.get("enemies", [])),
        "boss": (spec.get("boss") or {}).get("name", ""),
        "skills": [s["name"] for s in spec.get("skills", [])],
        "llm": has_llm(),
    }


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: bytes, ctype: str = "application/json; charset=utf-8"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode())

    def _file(self, path: pathlib.Path):
        if not path.is_file():
            self._json({"error": "introuvable"}, 404)
            return
        self._send(200, path.read_bytes(), TYPES.get(path.suffix, "application/octet-stream"))

    def do_GET(self):  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        try:
            if path in ("/", "/index.html"):
                self._file(ROOT / "ai" / "studio.html")
            elif path == "/api/status":
                self._json({"llm": has_llm()})
            elif path == "/api/games":
                games = []
                for f in sorted(SPECS.glob("*.json")):
                    try:
                        games.append(spec_summary(json.loads(f.read_text(encoding="utf-8")), f.stem))
                    except Exception:  # noqa: BLE001
                        pass
                self._json({"games": games})
            elif path.startswith("/play/"):
                rel = path[len("/play/"):]
                segs = rel.split("/")
                if any(s in ("..", ".") for s in segs):
                    self._json({"error": "chemin invalide"}, 400)
                    return
                base_dir = (DIST / segs[0]).resolve()
                target = (DIST / rel).resolve()
                if not str(target).startswith(str(base_dir)):
                    self._json({"error": "chemin invalide"}, 400)
                elif target.is_dir():
                    self._file(target / "index.html")
                else:
                    self._file(target)
            elif path.startswith("/download/") and path.endswith(".zip"):
                self._file(DIST / path[len("/download/"):])
            else:
                self._json({"error": "route inconnue"}, 404)
        except BrokenPipeError:
            pass
        except Exception as exc:  # noqa: BLE001
            self._json({"error": str(exc)}, 500)

    def do_POST(self):  # noqa: N802
        route = urllib.parse.urlparse(self.path).path
        if route not in ("/api/generate", "/api/clarify", "/api/revise"):
            self._json({"error": "route inconnue"}, 404)
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            payload = json.loads(self.rfile.read(length) or b"{}")
            prompt = (payload.get("prompt") or "").strip()
            if not prompt:
                self._json({"error": "Le prompt est requis."}, 400)
                return
            if route == "/api/clarify":
                self._json({"questions": clarify(prompt), "llm": has_llm()})
                return
            if route == "/api/revise":
                slug = (payload.get("slug") or "").strip()
                if not slug or any(s in ("..", "/", "\\") for s in slug):
                    self._json({"error": "slug invalide."}, 400)
                    return
                spec_path = SPECS / f"{slug}.json"
                if not spec_path.is_file():
                    self._json({"error": "Jeu introuvable : " + slug}, 404)
                    return
                spec = json.loads(spec_path.read_text(encoding="utf-8"))
                result = revise_with_message(spec, prompt)
                if result is None:
                    self._json({"error": "Modification impossible : IA en ligne requise "
                                         "(le mode local ne sait pas modifier un jeu existant)."}, 400)
                    return
                new_spec, message = result
                spec_path.write_text(json.dumps(new_spec, ensure_ascii=False, indent=2), encoding="utf-8")
                build_mod.build(spec_path, zip_output=True)
                summary = spec_summary(new_spec, slug)
                summary["message"] = message
                self._json(summary)
                return
            name = (payload.get("name") or "").strip() or None
            answers = payload.get("answers")
            answers = {str(k): str(v) for k, v in answers.items()} \
                if isinstance(answers, dict) else None
            spec, message = generate_with_message(prompt, name, answers)
            slug = slugify(name or spec["title"])
            SPECS.mkdir(exist_ok=True)
            spec_path = SPECS / f"{slug}.json"
            spec_path.write_text(json.dumps(spec, ensure_ascii=False, indent=2), encoding="utf-8")
            build_mod.build(spec_path, zip_output=True)
            summary = spec_summary(spec, slug)
            summary["message"] = message
            self._json(summary)
        except Exception as exc:  # noqa: BLE001
            self._json({"error": str(exc)}, 500)

    def log_message(self, fmt, *args):
        pass


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"ArkForge Studio : http://{HOST}:{PORT}")
    print("IA :", "Mistral activee" if has_llm() else "mode local (MISTRAL_API_KEY non definie)")
    print("Ctrl+C pour arreter.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStudio arrete.")


if __name__ == "__main__":
    main()
