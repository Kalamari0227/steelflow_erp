"""Read-only file identities and independent GLB owner metadata checks."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import struct
from typing import Final

from pydantic import BaseModel, ConfigDict

PRODUCTS: Final = ('sts-hr', 'sts-cr', 'sts-plate', 'ti-hr', 'ti-cr', 'ti-sheet', 'ti-plate')
ARCHIVE: Final = 'tests/fixtures/miniature-preview/alloy-candidate/native-v2'


class Record(BaseModel):
    model_config = ConfigDict(frozen=True, extra='ignore')


class Ref(Record):
    path: str
    sha256: str


class Lod(Ref):
    level: int


class Asset(Record):
    owner: str
    variant: str
    family: str
    input_form: str
    output_form: str
    source: Ref
    lods: tuple[Lod, ...]


class Delivery(Record):
    authority: str
    operational_acceptance: bool
    assets: tuple[Asset, ...]


class AssetChecks(Record):
    assets: tuple[Asset, ...]
    glb_owner_checks: int
    form_extras_missing: tuple[str, ...]


class Extras(Record):
    semantic_id: str | None = None
    asset_kind: str | None = None
    input_form: str | None = None
    output_form: str | None = None


class Node(Record):
    extras: Extras = Extras()


class Glb(Record):
    nodes: tuple[Node, ...]


class IdentityError(RuntimeError):
    def __init__(self, path: str) -> None:
        self.path = path
        super().__init__(f'source identity mismatch: {path}')


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def identities(root: Path) -> dict[str, str]:
    """Only implementation/input provenance; never configuration or secrets."""
    paths = [*sorted((root / 'backend/app').rglob('*.py')),
             *sorted((root / 'backend/app/data').glob('*.json')),
             root / 'shared/factory-layout.json', root / 'shared/factory-world-v2.json',
             root / 'public/assets/steelworks/task10-alloy/delivery.json',
             root / ARCHIVE / 'probe.py',
             *[root / ARCHIVE / name for name in ('v2-seven-routes.json', 'v2-custody-transitions.jsonl',
                                                  'v2-initial.json', 'source-hashes-before.json')]]
    delivery = Delivery.model_validate_json((root / 'public/assets/steelworks/task10-alloy/delivery.json').read_bytes())
    paths += [root / ref.path for a in delivery.assets for ref in (a.source, *a.lods)]
    paths += [p for pattern in ('*.py', '*.ts', '*.mjs') for p in sorted(Path(__file__).parent.glob(pattern))]
    return {str(path.relative_to(root)): digest(path) for path in paths}


def verified_assets(root: Path) -> AssetChecks:
    """Compare delivery digests plus actual GLB JSON root owner and form extras."""
    delivery = Delivery.model_validate_json((root / 'public/assets/steelworks/task10-alloy/delivery.json').read_bytes())
    if delivery.authority != 'candidate_source_only' or delivery.operational_acceptance:
        raise IdentityError('delivery authority')
    missing_forms: list[str] = []
    for asset in delivery.assets:
        for ref in (asset.source, *asset.lods):
            path = (root / ref.path).resolve()
            if not path.is_relative_to(root) or digest(path) != ref.sha256:
                raise IdentityError(ref.path)
        for lod in asset.lods:
            data = (root / lod.path).read_bytes()
            if len(data) < 20 or struct.unpack_from('<III', data) != (0x46546C67, 2, len(data)):
                raise IdentityError(lod.path)
            size, kind = struct.unpack_from('<II', data, 12)
            if kind != 0x4E4F534A or 20 + size > len(data):
                raise IdentityError(lod.path)
            document = Glb.model_validate_json(data[20:20 + size])
            roots = [n.extras for n in document.nodes if n.extras.semantic_id == 'root']
            if len(roots) != 1 or roots[0].asset_kind != asset.owner:
                raise IdentityError(lod.path)
            # Four preserved legacy assets declare owner but omit form extras.
            # Their forms remain delivery metadata, not independently GLB-proven.
            if ((roots[0].input_form is not None and roots[0].input_form != asset.input_form)
                    or (roots[0].output_form is not None and roots[0].output_form != asset.output_form)):
                raise IdentityError(lod.path)
            if roots[0].input_form is None or roots[0].output_form is None:
                missing_forms.append(lod.path)
    return AssetChecks(assets=delivery.assets, glb_owner_checks=sum(len(a.lods) for a in delivery.assets),
                       form_extras_missing=tuple(missing_forms))


def historical_pins(root: Path, current: dict[str, str]) -> None:
    """Original probe pins are independently checked, rather than replayed as success."""
    old: dict[str, str] = json.loads((root / ARCHIVE / 'source-hashes-before.json').read_text())
    original_probe = next(value for key, value in old.items() if key.endswith('/batch-probe/probe.py'))
    if digest(root / ARCHIVE / 'probe.py') != original_probe:
        raise IdentityError('archived probe source')
    for path, expected in old.items():
        if path in current and current[path] != expected:
            raise IdentityError(path)
