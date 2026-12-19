"""Demo-data examples: Whisper, Qwen, classification eval JSON via local gate."""
from pathlib import Path
from release_gate import evaluate_local, load_evaluation

root = Path(__file__).resolve().parents[3]
for name in ["eval-pass.json", "eval-conditional.json", "eval-blocked.json"]:
    payload = load_evaluation(root / "examples" / name)
    print(payload["title"], evaluate_local(payload)["verdict"])
