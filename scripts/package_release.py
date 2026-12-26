"""Package the built dist/extension/ directory into a clean browser-ready release ZIP + SHA256SUMS."""
from pathlib import Path
import hashlib
import json
import zipfile

root = Path(__file__).resolve().parents[1]
dist_ext = root / "dist" / "extension"
if not (dist_ext / "manifest.json").exists():
    raise RuntimeError("Run `npm run build` first so dist/extension/manifest.json exists.")

manifest = json.loads((dist_ext / "manifest.json").read_text(encoding="utf-8"))
version = manifest["version"]
archive = root / "dist" / f"mediaflow-pro-v{version}.zip"

files = sorted(p for p in dist_ext.rglob("*") if p.is_file() and not p.name.endswith(".map"))
with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
    for path in files:
        if path.is_symlink():
            raise RuntimeError(f"Refusing symlink: {path}")
        bundle.write(path, path.relative_to(dist_ext).as_posix())

with zipfile.ZipFile(archive) as bundle:
    assert bundle.testzip() is None
    assert json.loads(bundle.read("manifest.json"))["version"] == version

digest = hashlib.sha256(archive.read_bytes()).hexdigest()
(root / "dist" / "SHA256SUMS.txt").write_text(f"{digest}  {archive.name}\n", encoding="utf-8")
print(f"Created {archive.name}: {len(files)} files, {archive.stat().st_size:,} bytes")
print(f"SHA-256: {digest}")
