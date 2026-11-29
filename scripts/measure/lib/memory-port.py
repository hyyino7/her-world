"""Run the installed synthetic profile's Memory entry on the parent's chosen port."""
import json
import os
from pathlib import Path
import runpy
import sys

home = Path(os.environ["DSH_HOME"])
port = json.loads((home.parent / "input.json").read_text())["ports"]["memory"]
index = sys.argv.index("--port") + 1
if type(port) is not int or not 1 <= port <= 65535 or sys.argv[index] != "0":
    raise ValueError("invalid measurement memory port")
sys.argv[index] = str(port)
entry = home / "profiles/desktop/node_modules/her-world/src/memory/main.py"
sys.path.insert(0, str(entry.parent))
runpy.run_path(str(entry), run_name="__main__")
