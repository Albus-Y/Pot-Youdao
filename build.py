"""在仓库根目录生成 Pot 插件安装包。"""
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parent
src = root / "src"
info = json.loads((src / "info.json").read_text(encoding="utf-8"))
package = root / (info["id"] + ".potext")
files = ("info.json", info["icon"], "main.js")
contents = {name: (src / name).read_bytes() for name in files}

with ZipFile(package, "w", ZIP_DEFLATED) as archive:
    for name, data in contents.items():
        archive.writestr(name, data)

print(package.name)
