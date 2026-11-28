import argparse
import json
import sys
import os
import stat
from tempfile import NamedTemporaryFile
from hashlib import sha256
from pathlib import Path
from typing import Literal

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'backend')]


def guarded_route_output(path: Path) -> Path:
    from pydantic import ValidationError
    from app.operations.world_types import Record, WorldContractError, require

    output = path.absolute()
    for ancestor in (output, *output.parents):
        require(not ancestor.is_symlink(), 'route_output_symlink', str(ancestor))
    output = output.resolve()
    if output == ROOT / 'shared/miniature-route-topology.json':
        return output
    require(output.is_relative_to(ROOT / '.artifacts/runs'), 'protected_output', str(output))
    require(output.name != 'storage-run.json', 'route_output_ownership', str(output))

    class Witness(Record):
        version: Literal[1]
        allocatedRoot: str
        runId: str
        ownerPid: int

    require(os.environ.get('STEELFLOW_STORAGE_WITNESS_FD') == '3', 'route_output_ownership', str(output))
    try:
        identity = os.fstat(3)
        require(stat.S_ISREG(identity.st_mode) and identity.st_nlink == 0 and identity.st_size <= 4096,
                'route_output_ownership', str(output))
        witness = Witness.model_validate_json(os.pread(3, 4096, 0))
    except (OSError, ValidationError) as error:
        raise WorldContractError('route_output_ownership', str(output)) from error
    run = Path(witness.allocatedRoot)
    require(run == ROOT / '.artifacts/runs' / witness.runId and witness.ownerPid == os.getppid()
            and Path(os.environ.get('TMPDIR', '')).resolve() == run / 'runtime'
            and output.is_relative_to(run / 'evidence') and not output.exists(),
            'route_output_ownership', str(output))
    return output


def main() -> int:
    from app.operations.world_types import require
    from tools.factory_world.miniature_routes import build_route_topology

    parser = argparse.ArgumentParser(description='Generate draft route inspection data without publishing a world.')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    output = guarded_route_output(args.output)
    topology = build_route_topology(ROOT)
    raw = topology.model_dump_json().encode() + b'\n'
    if args.check:
        require(output.is_file() and output.read_bytes() == raw, 'route_artifact_drift', str(output))
    else:
        output.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=output.parent, prefix='.route-topology-', delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        try:
            os.replace(temporary, output)
        finally:
            temporary.unlink(missing_ok=True)
    print(json.dumps({'output': str(output), 'sha256': sha256(raw).hexdigest(), 'bytes': len(raw),
                      'status': topology.status, 'summary': topology.summary.model_dump(),
                      'admission': topology.admission.model_dump()}))
    return 0


if __name__ == '__main__':
    from app.operations.world_types import WorldContractError

    try:
        raise SystemExit(main())
    except WorldContractError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(2) from error
