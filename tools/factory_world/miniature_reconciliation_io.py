from pathlib import Path, PurePosixPath
from typing import Literal, assert_never

from pydantic import Field

from app.operations.world_types import Record, require
from .miniature_receiver_models import Digest, PinnedDocument, ReceiverAlignment, ReceiverDocuments
from .miniature_reconciliation import reconcile_hardware_requests
from .miniature_reconciliation_models import HardwareReconciliation


class DocumentReference(Record):
    origin: Literal['current', 'history']
    path: str = Field(min_length=1)
    sha256: Digest


class ReconciliationInputFiles(Record):
    schema_version: Literal[1]
    draft: DocumentReference
    registry: DocumentReference
    report: DocumentReference
    manifest: DocumentReference
    approval: DocumentReference
    legacy: DocumentReference
    legacy_world: DocumentReference
    alignments: tuple[ReceiverAlignment, ...]


def reconcile_from_files(raw: bytes, current_root: Path, history_root: Path) -> HardwareReconciliation:
    require(current_root.is_absolute() and history_root.is_absolute(),
        'reconciliation_input_root', 'current and history roots must be absolute')
    inputs = ReconciliationInputFiles.model_validate_json(raw)
    def pinned(reference: DocumentReference) -> PinnedDocument:
        match reference.origin:
            case 'current':
                root = current_root
            case 'history':
                root = history_root
            case unreachable:
                assert_never(unreachable)
        relative = PurePosixPath(reference.path)
        require(not relative.is_absolute() and '..' not in relative.parts and bool(relative.parts),
            'reconciliation_input_path', reference.path)
        path = root
        for part in relative.parts:
            path = path / part
            require(not path.is_symlink(), 'reconciliation_input_path', reference.path)
        require(path.is_file() and not path.is_symlink(), 'reconciliation_input_file', reference.path)
        return PinnedDocument(raw=path.read_bytes(), expected_sha256=reference.sha256)
    documents = ReceiverDocuments(draft=pinned(inputs.draft), registry=pinned(inputs.registry),
        report=pinned(inputs.report), manifest=pinned(inputs.manifest),
        approval=pinned(inputs.approval), legacy=pinned(inputs.legacy))
    return reconcile_hardware_requests(documents, inputs.alignments, pinned(inputs.legacy_world))
