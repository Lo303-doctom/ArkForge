"""Client LLM multi-fournisseurs avec fallback deterministe hors-ligne.

Configuration via variables d'environnement ou fichier .env a la racine :
- MISTRAL_API_KEY / GROQ_API_KEY / GOOGLE_API_KEY : la cle du fournisseur
- ARKFORGE_API_URL : URL de l'endpoint chat (format OpenAI-compatible)
- ARKFORGE_MODEL : nom du modele
Par defaut (sans URL) : Mistral (https://api.mistral.ai/v1/chat/completions,
mistral-large-latest). Groq et Google AI Studio exposent le meme format.
Sans cle, un generateur local base de regles produit une spec jouable.
"""
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_API_URL = "https://api.mistral.ai/v1/chat/completions"
DEFAULT_MODEL = "mistral-large-latest"
PROJECT_ROOT = Path(__file__).resolve().parent.parent

PROVIDERS = [
    ("MISTRAL_API_KEY", DEFAULT_API_URL, DEFAULT_MODEL),
    ("GROQ_API_KEY", "https://api.groq.com/openai/v1/chat/completions", "openai/gpt-oss-120b"),
    ("GOOGLE_API_KEY", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "gemini-2.5-flash"),
]

OLLAMA_SENTINEL = "ollama"
DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434/v1/chat/completions"
DEFAULT_OLLAMA_MODEL = "llama3.2"


def load_dotenv(path: Path | None = None) -> None:
    """Charge un fichier .env (cle=valeur) sans ecraser l'environnement existant."""
    env_file = path or (PROJECT_ROOT / ".env")
    if not env_file.is_file():
        return
    try:
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key, value = key.strip(), value.strip().strip("'\"")
            if key and key not in os.environ:
                os.environ[key] = value
    except OSError:
        pass


def ollama_available() -> bool:
    """True si un serveur Ollama local repond (port 11434 par defaut)."""
    host_port = os.environ.get("OLLAMA_HOST", "127.0.0.1:11434")
    host, _, port = host_port.partition(":")
    try:
        import socket
        with socket.create_connection((host or "127.0.0.1", int(port or 11434)), timeout=0.3):
            return True
    except (OSError, ValueError):
        return False


def api_key() -> str:
    load_dotenv()
    for key_name, _url, _model in PROVIDERS:
        if os.environ.get(key_name):
            return os.environ[key_name]
    if ollama_available():
        return OLLAMA_SENTINEL
    return ""


def model_name() -> str:
    load_dotenv()
    return os.environ.get("ARKFORGE_MODEL") or default_model()


def api_url() -> str:
    load_dotenv()
    return os.environ.get("ARKFORGE_API_URL") or default_api_url()


def default_api_url() -> str:
    for key_name, url, _model in PROVIDERS:
        if os.environ.get(key_name):
            return url
    if ollama_available():
        return DEFAULT_OLLAMA_URL
    return DEFAULT_API_URL


def default_model() -> str:
    load_dotenv()
    for key_name, _url, model in PROVIDERS:
        if os.environ.get(key_name):
            return model
    if ollama_available():
        return os.environ.get("OLLAMA_MODEL", DEFAULT_OLLAMA_MODEL)
    return DEFAULT_MODEL


def has_llm() -> bool:
    return bool(api_key())


def call_llm(system: str, user: str, temperature: float = 0.8) -> dict | None:
    key = api_key()
    if not key:
        return None
    payload = {
        "model": model_name(),
        "temperature": temperature,
        "max_tokens": 8192,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    }
    headers = {"Content-Type": "application/json", "User-Agent": "ArkForge/1.0"}
    if key != OLLAMA_SENTINEL:
        headers["Authorization"] = f"Bearer {key}"
    last_exc: Exception | None = None
    for attempt in range(5):
        req = urllib.request.Request(api_url(), data=json.dumps(payload).encode(), headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = json.loads(resp.read())
            return json.loads(data["choices"][0]["message"]["content"])
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code == 429 and attempt < 4:
                try:
                    wait = float(exc.headers.get("retry-after") or 0)
                except (TypeError, ValueError):
                    wait = 5.0
                time.sleep(min(max(wait, 5.0), 45.0))
                continue
            break
        except Exception as exc:  # noqa: BLE001 - retry puis fallback volontaire
            last_exc = exc
            break
    print(f"[llm] appel IA en ligne echoue ({last_exc}), fallback local.")
    return None
