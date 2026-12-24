"""Download the selected Pexels photos and write optimised WebP dish tiles."""
from __future__ import annotations

import io
import json
from pathlib import Path

import httpx
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
SELECTION = ROOT / "scripts" / "dish-selection.json"
OUT_DIR = ROOT / "public" / "dishes"


def main() -> None:
    items = json.loads(SELECTION.read_text(encoding="utf-8"))
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    }
    with httpx.Client(timeout=60, follow_redirects=True, headers=headers) as client:
        for item in items:
            out_path = OUT_DIR / f"{item['slug']}.webp"
            if out_path.exists() and out_path.stat().st_size > 5_000:
                print(f"skip {item['slug']}")
                continue
            image_url = item["originalImage"].split("?")[0] + "?auto=compress&cs=tinysrgb&w=900"
            response = client.get(image_url)
            response.raise_for_status()
            image = Image.open(io.BytesIO(response.content))
            image = ImageOps.exif_transpose(image).convert("RGB")
            image.thumbnail((600, 600), Image.Resampling.LANCZOS)
            image.save(out_path, "WEBP", quality=82, method=6)
            print(f"{item['slug']}.webp  {out_path.stat().st_size // 1024} KB  {image.size[0]}x{image.size[1]}")


if __name__ == "__main__":
    main()
