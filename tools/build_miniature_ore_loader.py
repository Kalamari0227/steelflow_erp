import argparse
from hashlib import sha256
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'backend')]


def guarded_output(path: Path) -> Path:
    from app.operations.world_types import require
    from tools.build_miniature_route_topology import guarded_route_output
    output = path.absolute()
    require(not any(p.is_symlink() for p in (output, *output.parents)), 'ore_output_symlink', str(output))
    output = output.resolve()
    if output == ROOT / 'shared/miniature-ore-loader.json':
        return output
    require(output not in (ROOT / 'shared/miniature-route-topology.json', ROOT / 'shared/miniature-charge-bypass.json'),
        'ore_immutable_output', str(output))
    return guarded_route_output(output)


def main() -> int:
    from app.operations.world_types import require
    from tools.factory_world.miniature_ore_loader import build_ore_loader, validate_ore_loader
    parser = argparse.ArgumentParser(description='Build the additive finite ORE loading design with source and physical proof.')
    parser.add_argument('--output', type=Path, default=ROOT / 'shared/miniature-ore-loader.json')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    output = guarded_output(args.output)
    encoded = (build_ore_loader(ROOT).model_dump_json() + '\n').encode()
    if args.check:
        actual = output.read_bytes()
        validate_ore_loader(actual, ROOT)
        require(actual == encoded, 'ore_stale_payload', str(output))
    else:
        validate_ore_loader(encoded, ROOT)
        require(output.parent.is_dir(), 'ore_output_parent', str(output))
        with TemporaryDirectory(dir=output.parent, prefix='.ore-loader-') as temporary:
            candidate = Path(temporary) / 'descriptor.json'
            candidate.write_bytes(encoded)
            candidate.replace(output)
    print(f'GREEN {output} sha256={sha256(encoded).hexdigest()} bytes={len(encoded)}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
