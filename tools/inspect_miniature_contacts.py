# /// script
# requires-python = ">=3.12"
# dependencies = ["pydantic>=2.10,<3"]
# ///
import argparse
import json
import sys
from hashlib import sha256
from pathlib import Path

from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'backend')]

from app.operations.world_types import WorldContractError, require
from tools.build_factory_world_v2 import guarded_output, publish
from tools.factory_world.miniature_reconciliation_io import reconcile_from_files


def main() -> int:
    parser = argparse.ArgumentParser(description='Inspect pending hardware requests; never publish a world.')
    parser.add_argument('--inputs', type=Path, required=True)
    parser.add_argument('--history-root', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    output = guarded_output(args.output, False)
    require(args.history_root.is_absolute(), 'reconciliation_input_root', str(args.history_root))
    require(not any(output.is_relative_to(root / 'shared') for root in (ROOT, args.history_root.resolve())),
        'diagnostic_output', str(output))
    report = reconcile_from_files(args.inputs.read_bytes(), ROOT, args.history_root)
    raw = report.model_dump_json(indent=2).encode() + b'\n'
    publish(output, raw, False)
    print(json.dumps({'status': report.status, 'requests': len(report.rows), 'output': str(output),
        'sha256': sha256(raw).hexdigest(), 'path_admitted': report.path_admitted,
        'world_publications': report.world_publications}))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (WorldContractError, ValidationError, OSError) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(2) from error
