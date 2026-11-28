"""Print genuine isolated legacy V2 observations; no output or database files."""
from pathlib import Path
import runpy
import sys

sys.dont_write_bytecode = True
root = Path(__file__).resolve().parents[2]
generator = root / 'tests/fixtures/miniature-preview/alloy-candidate/generate.py'
sys.path.insert(0, str(generator.parent))
sys.argv = [str(generator), str(root)]
runpy.run_path(str(generator), run_name='__main__')
