#!/usr/bin/env python3
"""Deterministically package MyDouyin plugins into dist/*.mdp and generate index.json."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import zipfile

DEFAULT_BASE_URL = "https://raw.githubusercontent.com/mcxen/mydouyin-plugins/main"
FIXED_ZIP_DT = (1980, 1, 1, 0, 0, 0)
EXCLUDED_FILES = {"market.json"}
EXCLUDED_DIRS = {"test", "tests", "bridge", "node_modules", "__pycache__"}
IGNORED_TOP_DIRS = {"dist", "scripts", "types", "node_modules"}


def fail(msg: str) -> None:
	print(f"build-market: {msg}", file=sys.stderr)
	sys.exit(1)


def read_json(path: Path) -> dict:
	try:
		return json.loads(path.read_text(encoding="utf-8"))
	except Exception as exc:
		fail(f"invalid JSON in {path}: {exc}")


def discover_plugin_dirs(repo_root: Path) -> list[Path]:
	found: list[Path] = []
	for p in sorted(repo_root.iterdir()):
		if not p.is_dir() or p.name.startswith(".") or p.name in IGNORED_TOP_DIRS:
			continue
		if (p / "manifest.json").is_file():
			found.append(p)
	plugins_sub = repo_root / "plugins"
	if plugins_sub.is_dir():
		for p in sorted(plugins_sub.iterdir()):
			if p.is_dir() and not p.name.startswith(".") and (p / "manifest.json").is_file():
				found.append(p)
	return found


def collect_plugin_files(pdir: Path) -> list[Path]:
	files: list[Path] = []
	for root, dirnames, filenames in os.walk(pdir):
		dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and d not in EXCLUDED_DIRS)
		for name in sorted(filenames):
			if name.startswith(".") or name in EXCLUDED_FILES or name.endswith(".tmp"):
				continue
			files.append(Path(root) / name)
	files.sort(key=lambda p: p.relative_to(pdir).as_posix())
	return files


def build_mdp_bytes(plugin_id: str, pdir: Path) -> bytes:
	buf = io.BytesIO()
	with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
		for fpath in collect_plugin_files(pdir):
			rel = fpath.relative_to(pdir).as_posix()
			arcname = f"{plugin_id}/{rel}"
			info = zipfile.ZipInfo(filename=arcname, date_time=FIXED_ZIP_DT)
			info.compress_type = zipfile.ZIP_DEFLATED
			info.create_system = 3
			info.external_attr = 0o644 << 16
			zf.writestr(info, fpath.read_bytes())
	return buf.getvalue()


def write_atomic(path: Path, data: bytes) -> None:
	path.parent.mkdir(parents=True, exist_ok=True)
	tmp = path.with_name(f".{path.name}.tmp")
	tmp.write_bytes(data)
	tmp.replace(path)


def build_all(repo_root: Path, base_url: str, out_dir: Path, index_path: Path, check_only: bool) -> None:
	base = base_url.rstrip("/")
	plugin_dirs = discover_plugin_dirs(repo_root)
	if not plugin_dirs:
		fail("no plugins with manifest.json found")

	expected_archives: dict[str, bytes] = {}
	market_items: list[dict] = []

	for pdir in plugin_dirs:
		rel_dir = pdir.relative_to(repo_root).as_posix()
		manifest_path = pdir / "manifest.json"
		manifest = read_json(manifest_path)

		pid = str(manifest.get("id", "")).strip()
		if not pid or pid != pdir.name:
			fail(f"{manifest_path}: id {pid!r} must match directory name {pdir.name!r}")
		version = str(manifest.get("version", "")).strip()
		if not version:
			fail(f"{manifest_path}: version is required")
		name = str(manifest.get("name", "")).strip()
		label = str(manifest.get("label", "")).strip()
		if not name or not label:
			fail(f"{manifest_path}: name and label are required")

		entry = str(manifest.get("entry", "plugin.ts")).strip() or "plugin.ts"
		if not (pdir / entry).is_file():
			fail(f"{pdir}: missing entry script {entry}")
		for asset_key in ("icon", "iconPng"):
			asset_rel = str(manifest.get(asset_key, "")).strip()
			if asset_rel and not (pdir / asset_rel).is_file():
				fail(f"{pdir}: missing {asset_key} file {asset_rel}")

		meta: dict = {}
		meta_path = pdir / "market.json"
		if meta_path.is_file():
			meta = read_json(meta_path)

		mdp_name = f"{pid}-{version}.mdp"
		mdp_bytes = build_mdp_bytes(pid, pdir)
		sha256_hex = hashlib.sha256(mdp_bytes).hexdigest()
		expected_archives[mdp_name] = mdp_bytes

		item: dict = {
			"id": pid,
			"name": name,
			"label": label,
		}
		if meta.get("labelEn"):
			item["labelEn"] = str(meta["labelEn"]).strip()
		item["version"] = version
		if meta.get("author"):
			item["author"] = str(meta["author"]).strip()
		desc = str(meta.get("description", "")).strip()
		if not desc:
			fail(f"{pdir}: market.json description is required")
		item["description"] = desc
		if meta.get("descriptionEn"):
			item["descriptionEn"] = str(meta["descriptionEn"]).strip()
		item["group"] = str(manifest.get("group", "vod_drama")).strip() or "vod_drama"
		item["accentColor"] = str(manifest.get("accentColor", "#6366F1")).strip() or "#6366F1"
		caps = manifest.get("capabilities")
		if isinstance(caps, list) and caps:
			item["capabilities"] = [str(c).strip() for c in caps if str(c).strip()]
		if isinstance(meta.get("tags"), list) and meta["tags"]:
			item["tags"] = [str(t).strip() for t in meta["tags"] if str(t).strip()]
		if isinstance(meta.get("tagsEn"), list) and meta["tagsEn"]:
			item["tagsEn"] = [str(t).strip() for t in meta["tagsEn"] if str(t).strip()]
		icon_png = str(manifest.get("iconPng", "")).strip()
		if icon_png:
			item["iconUrl"] = f"{base}/{rel_dir}/{icon_png}"
		item["downloadUrl"] = f"{base}/dist/{mdp_name}"
		item["sha256"] = sha256_hex
		if bool(meta.get("official", False)):
			item["official"] = True

		market_items.append(item)

	index_obj = {"plugins": market_items}
	index_bytes = (json.dumps(index_obj, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

	if check_only:
		errors: list[str] = []
		if not index_path.is_file():
			errors.append(f"missing {index_path}")
		elif index_path.read_bytes() != index_bytes:
			errors.append(f"{index_path} is out of date; run: python3 scripts/build-market.py")

		actual_mdps = {
			p.name for p in out_dir.glob("*.mdp")
		} if out_dir.is_dir() else set()
		for name, data in expected_archives.items():
			target = out_dir / name
			if not target.is_file():
				errors.append(f"missing {target}; run: python3 scripts/build-market.py")
			elif target.read_bytes() != data:
				errors.append(f"{target} does not match source; run: python3 scripts/build-market.py")
		stale = sorted(actual_mdps - set(expected_archives.keys()))
		for name in stale:
			errors.append(f"stale archive {out_dir / name}; run: python3 scripts/build-market.py")

		if errors:
			for err in errors:
				print(f"build-market --check: {err}", file=sys.stderr)
			sys.exit(1)
		print(f"OK: verified {len(market_items)} plugin(s) and {index_path.name}")
		return

	out_dir.mkdir(parents=True, exist_ok=True)
	for existing in out_dir.glob("*.mdp"):
		if existing.name not in expected_archives:
			existing.unlink()
	for name, data in expected_archives.items():
		write_atomic(out_dir / name, data)
	write_atomic(index_path, index_bytes)

	for item in market_items:
		print(f"PACKAGED {item['id']} v{item['version']} -> dist/{item['id']}-{item['version']}.mdp (sha256={item['sha256'][:12]}...)")
	print(f"WROTE {index_path} ({len(market_items)} plugin(s))")


def main() -> None:
	repo_root = Path(__file__).resolve().parent.parent
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument(
		"--base-url",
		default=DEFAULT_BASE_URL,
		help=f"Base URL for downloadUrl and iconUrl (default: {DEFAULT_BASE_URL})",
	)
	parser.add_argument(
		"--dist-dir",
		default=str(repo_root / "dist"),
		help="Output directory for .mdp archives (default: ./dist)",
	)
	parser.add_argument(
		"--index",
		default=str(repo_root / "index.json"),
		help="Output path for MarketIndex JSON (default: ./index.json)",
	)
	parser.add_argument(
		"--check",
		action="store_true",
		help="Verify dist/*.mdp and index.json are up-to-date without writing files",
	)
	args = parser.parse_args()
	build_all(
		repo_root=repo_root,
		base_url=args.base_url,
		out_dir=Path(args.dist_dir),
		index_path=Path(args.index),
		check_only=args.check,
	)


if __name__ == "__main__":
	main()
