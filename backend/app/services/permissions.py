"""Authorisation policy, kept in one place so it is testable and auditable.

Rules:
* viewer  - read everything, request access, build personal dashboards and saved searches.
* steward - everything a viewer can, plus create datasets, and edit / certify / manage
            quality checks, lineage and access requests for datasets *owned by their team*.
* admin   - everything, on every dataset; manage users, run reindex and ingestion.
"""

from app.core.errors import PermissionDeniedError
from app.models import Dataset, User
from app.models.enums import Role


def is_admin(user: User) -> bool:
    return user.role == Role.ADMIN


def can_create_dataset(user: User) -> bool:
    return user.role in (Role.STEWARD, Role.ADMIN)


def can_manage_dataset(user: User, dataset: Dataset) -> bool:
    if user.role == Role.ADMIN:
        return True
    return user.role == Role.STEWARD and user.team_id == dataset.owner_team_id


def ensure_can_manage(user: User, dataset: Dataset) -> None:
    if not can_manage_dataset(user, dataset):
        raise PermissionDeniedError(
            "Only stewards of the owning team (or admins) can modify this dataset"
        )


def can_run_ingestion(user: User) -> bool:
    return user.role in (Role.STEWARD, Role.ADMIN)
