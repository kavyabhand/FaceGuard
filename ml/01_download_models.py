"""
01_download_models.py
---------------------
Downloads all pre-trained model weights required by FaceGuard.

Models downloaded:
  1. BlazeFace short-range (TFLite)  — MediaPipe assets bucket
  2. MiniFASNetV1SE (PyTorch .pth)   — Silent-Face-Anti-Spoofing GitHub release
  3. MobileFaceNet (PyTorch .pth)    — InsightFace model hub / instructions

Run:
    python ml/01_download_models.py

Outputs land in ml/weights/.
"""

import hashlib
import os
import sys
from pathlib import Path

import requests
from tqdm import tqdm

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

WEIGHTS_DIR = Path(__file__).parent / "weights"

# Known-good SHA-256 checksums.  Leave None when checksum is not published
# by upstream and cannot be independently verified.
MODEL_URLS: dict[str, dict] = {
    "blazeface_short_range.tflite": {
        "url": "https://storage.googleapis.com/mediapipe-assets/face_detection_short_range.tflite",
        "sha256": None,  # GCS bucket may serve different revisions; skip check
        "description": "BlazeFace short-range — face detection (MediaPipe)",
    },
    "2.7_80x80_MiniFASNetV1SE.pth": {
        "url": (
            "https://github.com/minivision-ai/Silent-Face-Anti-Spoofing/raw/master/"
            "resources/anti_spoof_models/2.7_80x80_MiniFASNetV1SE.pth"
        ),
        "sha256": None,  # upstream does not publish checksum
        "description": "MiniFASNetV1SE — passive liveness detection",
        "fallback": (
            "Manual download:\n"
            "  1. Visit https://github.com/minivision-ai/Silent-Face-Anti-Spoofing\n"
            "  2. Download resources/anti_spoof_models/2.7_80x80_MiniFASNetV1SE.pth\n"
            "  3. Place it in ml/weights/"
        ),
    },
    # MobileFaceNet weights are not freely redistributable via a stable direct URL.
    # The InsightFace hub requires an account; we provide manual instructions.
    "mobilefacenet_pretrain.pth": {
        "url": None,
        "sha256": None,
        "description": "MobileFaceNet — face recognition backbone",
        "fallback": (
            "Manual download (InsightFace model zoo):\n"
            "  Option A — InsightFace model zoo:\n"
            "    pip install insightface\n"
            "    python -c \"import insightface; insightface.app.FaceAnalysis(name='buffalo_sc')\"\n"
            "    # weights land in ~/.insightface/models/\n"
            "  Option B — convert from ONNX:\n"
            "    wget https://github.com/deepinsight/insightface/releases/download/v0.7/"
            "buffalo_sc.zip\n"
            "    unzip buffalo_sc.zip -d ml/weights/\n"
            "  Then run script 02_finetune_mobilefacenet.py which will pick up the\n"
            "  pre-trained backbone automatically."
        ),
    },
}

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download_file(url: str, dest: Path, description: str) -> bool:
    """Stream-download *url* to *dest*, showing a tqdm progress bar.

    Returns True on success, False on any network/HTTP error.
    """
    print(f"\n  Downloading: {description}")
    print(f"  URL        : {url}")
    print(f"  Destination: {dest}")

    try:
        response = requests.get(url, stream=True, timeout=60)
        response.raise_for_status()
    except requests.exceptions.HTTPError as exc:
        print(f"  [ERROR] HTTP {exc.response.status_code}: {exc}")
        return False
    except requests.exceptions.ConnectionError as exc:
        print(f"  [ERROR] Connection failed: {exc}")
        return False
    except requests.exceptions.Timeout:
        print("  [ERROR] Request timed out.")
        return False

    total = int(response.headers.get("content-length", 0))
    dest.parent.mkdir(parents=True, exist_ok=True)

    with open(dest, "wb") as f, tqdm(
        desc=dest.name,
        total=total,
        unit="B",
        unit_scale=True,
        unit_divisor=1024,
        leave=False,
    ) as bar:
        for chunk in response.iter_content(chunk_size=1 << 14):
            f.write(chunk)
            bar.update(len(chunk))

    return True


def verify_file(dest: Path, expected_sha256: str | None) -> bool:
    """Return True if file exists, is non-empty, and (optionally) matches checksum."""
    if not dest.exists():
        print(f"  [FAIL] File not found: {dest}")
        return False

    size = dest.stat().st_size
    if size == 0:
        print(f"  [FAIL] File is empty: {dest}")
        return False

    print(f"  File size  : {size / 1024:.1f} KB")

    if expected_sha256:
        actual = _sha256_file(dest)
        if actual.lower() == expected_sha256.lower():
            print(f"  SHA-256    : OK  ({actual[:16]}…)")
        else:
            print(f"  [WARN] SHA-256 mismatch!")
            print(f"         Expected: {expected_sha256}")
            print(f"         Got     : {actual}")
            return False

    return True


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> None:
    WEIGHTS_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Weights directory: {WEIGHTS_DIR.resolve()}")
    print("=" * 60)

    results: dict[str, str] = {}

    for filename, meta in MODEL_URLS.items():
        dest = WEIGHTS_DIR / filename
        url = meta.get("url")
        sha256 = meta.get("sha256")
        description = meta["description"]
        fallback = meta.get("fallback")

        print(f"\n[{filename}]")
        print(f"  Purpose: {description}")

        # Already present — just verify
        if dest.exists() and dest.stat().st_size > 0:
            print("  Already downloaded — verifying …")
            ok = verify_file(dest, sha256)
            results[filename] = "OK (cached)" if ok else "WARN (checksum mismatch)"
            continue

        # No URL provided — manual step required
        if url is None:
            print("  [SKIP] No automatic download available.")
            if fallback:
                print("\n  --- MANUAL STEPS ---")
                for line in fallback.strip().splitlines():
                    print(f"  {line}")
                print("  --------------------")
            results[filename] = "SKIP (manual download required)"
            continue

        # Attempt download
        success = download_file(url, dest, description)
        if not success:
            print(f"  [FAIL] Download failed.")
            if fallback:
                print("\n  --- FALLBACK INSTRUCTIONS ---")
                for line in fallback.strip().splitlines():
                    print(f"  {line}")
                print("  -----------------------------")
            results[filename] = "FAIL"
            # Remove partial file
            if dest.exists():
                dest.unlink()
            continue

        ok = verify_file(dest, sha256)
        results[filename] = "OK" if ok else "WARN (checksum mismatch)"

    # Summary
    print("\n" + "=" * 60)
    print("DOWNLOAD SUMMARY")
    print("=" * 60)
    max_len = max(len(k) for k in results)
    all_ok = True
    for fname, status in results.items():
        icon = "✓" if status.startswith("OK") else ("~" if status.startswith("SKIP") else "✗")
        print(f"  {icon}  {fname:<{max_len}}  {status}")
        if status == "FAIL":
            all_ok = False

    print("=" * 60)
    if not all_ok:
        print(
            "\nSome models failed to download.  Follow the manual instructions "
            "above, place the files in ml/weights/, then re-run this script.\n"
        )
        sys.exit(1)
    else:
        print("\nAll available models downloaded successfully.\n")
        print("Next step:  python ml/02_finetune_mobilefacenet.py")


if __name__ == "__main__":
    main()
