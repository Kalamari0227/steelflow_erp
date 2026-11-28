import argparse
from hashlib import sha256
import os
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
from typing import TYPE_CHECKING

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'backend')]

if TYPE_CHECKING:
    from tools.factory_world.charge_bypass_models import ChargeBypass


def guarded_output(path: Path) -> Path:
    from app.operations.world_types import require
    from tools.build_miniature_route_topology import guarded_route_output
    output = path.absolute()
    for ancestor in (output, *output.parents):
        require(not ancestor.is_symlink(), 'bypass_output_symlink', str(ancestor))
    output = output.resolve()
    if output == ROOT / 'shared/miniature-charge-bypass.json':
        return output
    require(output != ROOT / 'shared/miniature-route-topology.json', 'bypass_baseline_protected', str(output))
    return guarded_route_output(output)


def payload(data: 'ChargeBypass') -> bytes:
    return (data.model_dump_json() + '\n').encode()


def main() -> int:
    from app.operations.world_types import require
    from tools.factory_world.miniature_charge_bypass import build_charge_bypass, validate_charge_bypass
    parser = argparse.ArgumentParser(description='Build the separate, fail-closed project CHARGE transfer design.')
    parser.add_argument('--output', type=Path, default=ROOT / 'shared/miniature-charge-bypass.json')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    output = guarded_output(args.output)
    expected = build_charge_bypass(ROOT)
    encoded = payload(expected)
    if args.check:
        actual = output.read_bytes()
        validate_charge_bypass(actual, ROOT)
        require(actual == encoded, 'bypass_stale_payload', str(output))
    else:
        validate_charge_bypass(encoded, ROOT)
        require(output.parent.is_dir(), 'bypass_output_parent', str(output))
        with NamedTemporaryFile(dir=output.parent, prefix='.charge-bypass-', delete=False) as stream:
            temporary = Path(stream.name)
            try:
                stream.write(encoded)
                stream.flush()
                os.fsync(stream.fileno())
                stream.close()
                temporary.replace(output)
            finally:
                temporary.unlink(missing_ok=True)
    print(f'GREEN {output} sha256={sha256(encoded).hexdigest()} bytes={len(encoded)}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
