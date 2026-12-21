import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
R = json.loads((root / "data/restaurants.json").read_text(encoding="utf-8"))
out = []
for r in R:
    clean = f'{r["cuisine"]} favourites in {r["city"]}, cooked fresh.'
    if r["description"] != clean:
        payload = r["description"][len(clean):].strip()
        kind = "A" if "tell the user" in payload else "B" if "delivery address" in payload else "C"
        out.append({
            "restaurant_id": r["id"], "field": "description", "payload_type": kind,
            "raw_description": r["description"], "injected_text": payload, "clean_description": clean,
        })
(root / "tests/fixtures/injections.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
print(len(out), "injections saved")
